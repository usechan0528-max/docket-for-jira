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
