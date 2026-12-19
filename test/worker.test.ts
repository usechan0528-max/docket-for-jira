import {test, expect, vi} from "vitest";
import { DatabaseSync } from "node:sqlite";
import { RevisionStore } from "../src/forge/storage";
import { RunService, type Authorization } from "../src/forge/worker";
import type {Job} from "../src/domain/runs";

const job:Job={rootTaskId:"root",taskId:"root",runId:"run",agentRunId:"agent",skillRunId:"skill",
  target:"QA",teamId:"team",inputVersion:"1",deadline:10000,path:["QA"],callId:"one",
  kind:"model",sourceRefs:["r1"],action:"review",stopEpoch:0};
function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store=new RevisionStore({
    read:async(q,args)=>db.prepare(q).get(...args) as any,
    write:async(q,args)=>Number(db.prepare(q).run(...args).changes)
  });
  const publish=vi.fn(async (_key:string)=>{});
  const auth: Authorization={
    authorized:true,approvalValid:true,inputVersion:"1",maxCost:2,
    limits:[{scope:"root:root",calls:12,period:"lifetime"},{scope:"installation",cost:2,period:"day"}],
    current:()=>true,execute:vi.fn(async()=>({cost:2,result:{
      conclusion:"Check",sourceIds:["r1"],uncertainty:"Pending",nextAction:"Ask"
    }}))
  };
  const refresh=vi.fn(async (_:Job)=>auth);
  const runs=new RunService(store,"site",publish,refresh,()=>1);
  return {store,runs,publish,auth,refresh};
}
test("only a queue reference is published, duplicate deliveries compete for one dispatch",async()=>{
  const {runs,publish,auth}=fixture();
  await runs.enqueue(job);
  expect(publish.mock.calls).toEqual([["one"]]);
  await Promise.allSettled([runs.consume("one"),runs.consume("one")]);
  expect(auth.execute).toHaveBeenCalledTimes(1);
  expect(await runs.read("one")).toMatchObject({phase:"completed",result:{sourceIds:["r1"]}});
  auth.authorized=false;
  expect(await runs.read("one")).toBeNull();
});
test("a revoked result cannot leak, and already incurred charges remain settled",async()=>{
  const {runs,auth}=fixture();
  await runs.enqueue(job);
  const execute=auth.execute;
  auth.execute=async()=>{auth.authorized=false;return execute()};
  await runs.consume("one");
  auth.authorized=true;
  expect(await runs.read("one")).toMatchObject({phase:"failed"});
  await runs.enqueue({...job,callId:"two",action:"next"});
  await expect(runs.consume("two")).rejects.toThrow("BUDGET_EXHAUSTED");
});
test("missing execution authority holds work without calling the model",async()=>{
  const {runs,store,publish,auth}=fixture();
  await runs.enqueue(job);
  const consumer=new RunService(store,"site",publish,undefined,()=>2);
  await consumer.consume("one");
  expect(auth.execute).not.toHaveBeenCalled();
  expect(await runs.read("one")).toMatchObject({phase:"waiting-input"});
});
test("cancelled publication never produces a duplicate external operation",async()=>{
  const {runs,publish,auth}=fixture();
  publish.mockRejectedValueOnce(Error("timeout"));
  await expect(runs.enqueue(job)).rejects.toThrow();
  await expect(runs.enqueue(job)).rejects.toThrow("DUPLICATE");
  expect(auth.execute).not.toHaveBeenCalled();
});

test("an enqueue decision never transfers permission to a new invocation",async()=>{
  const {runs,auth}=fixture();
  await runs.enqueue(job);
  auth.current=()=>false;
  await expect(runs.consume(job.callId)).rejects.toThrow("NOT_AVAILABLE");
  expect(auth.execute).not.toHaveBeenCalled();
});
test("control payloads cannot select the installation, replay a stale epoch or bypass Jira admin",async()=>{
  const {store}=fixture();
  const {executionControl}=await import("../src/forge/execution");
  const invoke=(payload:unknown,admin=true)=>executionControl(store,"site",async()=>admin,payload);
  const stop={action:"stop",expectedEpoch:0};
  expect(await invoke(stop,false)).toBeNull();
  expect(await invoke({...stop,installationId:"other"})).toBeNull();
  expect(await invoke(stop)).toEqual({stopped:true,stopEpoch:1});
  expect(await invoke(stop)).toBeNull();
  expect(await invoke({action:"status"})).toEqual({stopped:true,stopEpoch:1});
  expect(await invoke({action:"resume",expectedEpoch:1})).toEqual({stopped:false,stopEpoch:2});
});

test("a remote stop during final authority refresh prevents dispatch and refunds the reservation",async()=>{
  const {store,runs,auth,publish,refresh}=fixture();
  const remote=new RunService(store,"site",publish,refresh,()=>2,async()=>({current:()=>true}));
  await runs.enqueue(job);
  refresh.mockResolvedValueOnce(auth).mockImplementationOnce(async()=>{
    await remote.emergencyStop(0);
    return auth;
  });
  await runs.consume(job.callId);
  expect(auth.execute).not.toHaveBeenCalled();
  const row=await store.read<any>({installationId:"site",area:"execution"},"ledger");
  expect(row?.value.budget.calls[0]).toMatchObject({actualCost:0,status:"settled"});
});

test("trusted receipts reconcile lost responses once without reviving a failed proposal",async()=>{
  const {store,runs,auth}=fixture();
  auth.execute=async()=>{throw Error("timeout")};
  await runs.enqueue(job);
  await runs.consume(job.callId);
  const {confirmBilling}=await import("../src/forge/execution");
  const confirm=(cost:number)=>confirmBilling(store,"site","one",async()=>cost);
  await confirm(1);
  const before=await store.read({installationId:"site",area:"execution"},"ledger");
  await Promise.all([confirm(1),confirm(1)]);
  expect((await store.read({installationId:"site",area:"execution"},"ledger"))?.version).toBe(before?.version);
  await expect(confirm(2)).rejects.toThrow("ALREADY_CONFIRMED");
  const row=await store.read<any>({installationId:"site",area:"execution"},"ledger");
  expect(row?.value.budget.calls).toMatchObject([{actualCost:1,confirmedCost:1,status:"settled"}]);
  expect(await runs.read("one")).toMatchObject({phase:"failed"});
});
test("remote emergency stop aborts cooperative running tools and preserves unknown charges",async()=>{
  vi.useFakeTimers();
  try {
    const {store,runs,auth,publish,refresh}=fixture();
    const remote=new RunService(store,"site",publish,refresh,()=>2,async()=>({current:()=>true}));
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>entered=resolve);
    let aborted=false;
    auth.execute=signal=>new Promise((_,reject)=>{
      signal!.addEventListener("abort",()=>{aborted=true;reject(Error("interrupted"))});
      entered();
    });
    await runs.enqueue({...job,kind:"tool"});
    const processing=runs.consume("one");
    await ready;
    await remote.emergencyStop(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(aborted).toBe(true);
    await processing;
    const row=await store.read<any>({installationId:"site",area:"execution"},"ledger");
    expect(row?.value.budget.calls[0].status).toBe("unknown");
    expect(vi.getTimerCount()).toBe(0);
  } finally {vi.useRealTimers()}
});

test("an interrupted worker releases concurrency only after expiry and retains its full reservation",async()=>{
  const {store,runs,publish,refresh}=fixture();
  const awaitedAuth=await refresh(job);
  const {advanceRun}=await import("../src/domain/runs");
  await runs.enqueue(job);
  await store.transition({installationId:"site",area:"execution"},"ledger",{} as any,state=>({
    state:advanceRun(state,{type:"start",callId:"one"},{...awaitedAuth,now:2}),result:undefined
  }));
  const recovered=new RunService(store,"site",publish,refresh,()=>job.deadline);
  await recovered.consume("one");
  const row=await store.read<any>({installationId:"site",area:"execution"},"ledger");
  expect(row?.value.jobs[0].phase).toBe("failed");
  expect(row?.value.budget.calls[0]).toMatchObject({status:"unknown",maxCost:2});
  expect(row?.value.safety.calls[0].status).toBe("unknown");
});
test("a persisted team pause fences its own late reply and survives another worker's resume",async()=>{
  const {store,runs,auth}=fixture();
  const {ExecutionControlStore}=await import("../src/forge/execution");
  const controls=new ExecutionControlStore(store,"site");
  const second=new ExecutionControlStore(store,"site");
  const original=auth.execute;
  const target={kind:"team" as const,teamId:job.teamId};
  const key=JSON.stringify(["team",job.teamId]);
  const paused={target,state:"paused" as const,version:1,stoppedAt:2,changedAt:2,changedBy:"owner"};
  auth.execute=async()=>{
    const current=await controls.get("site");
    const next={...current,revision:1,stopEpoch:1,scopes:{[key]:paused}};
    expect(await controls.put(next,0)).toBe(true);
    expect(await second.put(next,0)).toBe(false);
    expect(await second.put({...next,revision:2,stopEpoch:2,
      scopes:{[key]:{...paused,state:"active",version:2,changedAt:3}}},1)).toBe(true);
    return original();
  };
  await runs.enqueue(job);
  await runs.consume("one");
  const row=await store.read<any>({installationId:"site",area:"execution"},"ledger");
  expect(row?.value.jobs[0].phase).toBe("failed");
  expect(row?.value.budget.calls[0].actualCost).toBe(2);
  await expect(runs.enqueue({...job,callId:"two",action:"later"})).rejects.toThrow("STOPPED");
  await runs.enqueue({...job,rootTaskId:"other",taskId:"other",teamId:"other-team",callId:"other"});
  await expect(controls.get("other-site")).rejects.toThrow("NOT_AVAILABLE");
});
