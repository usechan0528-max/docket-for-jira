import {DatabaseSync} from "node:sqlite";
import {expect,test,vi} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {RunService,type Authorization,type ManagementAuthority} from "../src/forge/worker";
import type {Job,Ledger} from "../src/domain/runs";

function work(callId:string, stopEpoch=0):Job {
  return {rootTaskId:"root", taskId:"root",runId:"run-"+stopEpoch,agentRunId:"qa",
    skillRunId:"skill",teamId:"team",callId,action:callId,target:"QA",path:["QA"],
    inputVersion:"v1",sourceRefs:["evidence"],kind:"model",deadline:10000,stopEpoch};
}

function setup() {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store=new RevisionStore({
    read:async(q,args)=>db.prepare(q).get(...args) as any,
    write:async(q,args)=>Number(db.prepare(q).run(...args).changes)
  });
  const policy={manage:true,install:"install",valid:true,current:true,now:10};
  const admin:ManagementAuthority=async(_action,installationId)=>
    policy.manage && installationId===policy.install ? {current:()=>policy.valid} : null;
  const publish=vi.fn(async(_id:string)=>{});
  const auth:Authorization={
    authorized:true,approvalValid:true,inputVersion:"v1",maxCost:4,
    limits:[{scope:"installation",period:"day",cost:4},{scope:"root:root",period:"lifetime",calls:3}],
    current:()=>policy.current,
    execute:vi.fn(async()=>({cost:4,result:{
      conclusion:"Private result",uncertainty:"Unknown",nextAction:"Review",sourceIds:["evidence"]
    }}))
  };
  const ledger=async()=>(await store.read<Ledger>({installationId:"install",area:"execution"},"ledger"))?.value;
  const authority=vi.fn(async(_job:Job)=>auth);
  const worker=new RunService(store,"install",publish,authority,()=>policy.now,admin);
  return {ledger,worker,store,publish,auth,authority,policy};
}

test("management is server-only, installation-bound and checked at each transition", async()=>{
  const {worker,store,publish,authority,policy,ledger}=setup();
  const ordinary=new RunService(store,"install",publish,authority);
  await expect(ordinary.emergencyStop(0)).rejects.toThrow("NOT_AVAILABLE");
  await expect(ordinary.safetyStatus()).rejects.toThrow("NOT_AVAILABLE");
  policy.install="other";
  await expect(worker.emergencyStop(0)).rejects.toThrow("NOT_AVAILABLE");
  expect(await ledger()).toBeUndefined();
  policy.install="install";
  expect(await worker.safetyStatus()).toEqual({stopped:false,stopEpoch:0});
  expect(await worker.emergencyStop(0)).toEqual({stopped:true,stopEpoch:1});
  policy.valid=false;
  await expect(worker.resume(1)).rejects.toThrow("NOT_AVAILABLE");
  await expect(worker.safetyStatus()).rejects.toThrow("NOT_AVAILABLE");
  policy.valid=true;
  await expect(worker.resume(0)).rejects.toThrow("VERSION_CONFLICT");
  expect(await worker.resume(1)).toEqual({stopped:false,stopEpoch:2});
  await expect(worker.emergencyStop(0)).rejects.toThrow("VERSION_CONFLICT");
});

test("emergency stop invalidates queued, paused and Guardian work without automatic replay",async()=>{
  const {worker,publish,auth}=setup();
  await worker.enqueue(work("queued"));
  await worker.enqueue(work("held"));
  await worker.control("held","paused");
  await worker.enqueue({...work("watch"),kind:"guardian"});
  await worker.emergencyStop(0);
  await expect(worker.enqueue({...work("new",1),kind:"guardian"})).rejects.toThrow("STOPPED");
  expect(await worker.status("run-0")).toBe("unavailable");
  await worker.resume(1);
  for(const id of ["queued","held","watch"]) {
    await worker.consume(id);
    expect(await worker.read(id)).toBeNull();
  }
  await expect(worker.control("held","continue")).rejects.toThrow();
  expect(auth.execute).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(3);
  await worker.enqueue(work("fresh",2));
  await worker.consume("fresh");
  expect(await worker.status("run-2")).toBe("completed");
  expect(auth.execute).toHaveBeenCalledTimes(1);
});

test("an in-flight reply after stop and resume is discarded but billed exactly once",async()=>{
  const {worker,auth,ledger}=setup();
  let finish!:()=>void, entered!:()=>void;
  const waiting=new Promise<void>(r=>finish=r);
  const started=new Promise<void>(r=>entered=r);
  const execute=auth.execute;
  let signal:AbortSignal|undefined;
  auth.execute=async abort=>{signal=abort;entered();await waiting;return execute();};
  await worker.enqueue(work("late"));
  const processing=worker.consume("late");
  await started;
  await worker.emergencyStop(0);
  expect(signal?.aborted).toBe(true);
  await worker.resume(1);
  finish();
  await processing;
  await worker.consume("late");
  const state=await ledger();
  expect(state?.budget.calls).toMatchObject([{id:"late",actualCost:4,status:"settled"}]);
  expect(JSON.stringify(state)).not.toContain("Private result");
  expect(await worker.read("late")).toBeNull();
  expect(await worker.status("run-0")).toBe("unavailable");
  expect(execute).toHaveBeenCalledTimes(1);
  await worker.enqueue(work("new",2));
  await expect(worker.consume("new")).rejects.toThrow("BUDGET_EXHAUSTED");
  expect(await worker.emergencyStop(2)).toEqual({stopped:true,stopEpoch:3});
});

test("status and read hide revoked, expired and stale jobs and never reveal a partial authorized run",async()=>{
  const {worker,auth,authority,policy}=setup();
  await worker.enqueue(work("a"));
  await worker.enqueue(work("b"));
  expect(await worker.status("run-0")).toBe("queued");
  authority.mockImplementation(async job=>({...auth,authorized:job.callId==="a"}));
  expect(await worker.status("run-0")).toBe("unavailable");
  authority.mockImplementation(async()=>auth);
  for(const patch of [{approvalValid:false},{inputVersion:"v2"},{current:()=>{throw Error("revoked");}}]){
    const saved={...auth};
    Object.assign(auth,patch);
    expect(await worker.status("run-0")).toBe("unavailable");
    expect(await worker.read("a")).toBeNull();
    Object.assign(auth,saved);
  }
  policy.now=10000;
  expect(await worker.status("run-0")).toBe("unavailable");
  expect(await worker.read("a")).toBeNull();
});

test("revoked or throwing authorities cannot prevent settlement or create a second charge",async()=>{
  for(const charged of [true,false]) {
    const {worker,auth,ledger}=setup();
    const execute=auth.execute;
    auth.execute=async()=>{
      auth.current=()=>{throw Error("revoked")};
      if (!charged) throw Error("timeout");
      return execute();
    };
    await worker.enqueue(work("a"));
    await worker.consume("a");
    await worker.consume("a");
    const record=await ledger();
    expect(record?.budget.calls).toMatchObject([{status:charged?"settled":"unknown"}]);
    expect(record?.jobs[0]?.phase).toBe("failed");
    expect(JSON.stringify(record)).not.toContain("Private result");
  }
});

test("a stale controller cannot mutate held jobs while stop races with an authority check",async()=>{
  const {worker,authority,auth,ledger}=setup();
  await worker.enqueue(work("a"));
  authority.mockImplementationOnce(async()=>{
    await worker.emergencyStop(0);
    return auth;
  });
  await expect(worker.control("a","paused")).rejects.toThrow();
  expect((await ledger())?.jobs[0]?.phase).toBe("queued");
});

test("revoked input and approval cannot change the state of a queued job",async()=>{
  const {worker,auth}=setup();
  await worker.enqueue(work("a"));
  auth.inputVersion="superseded";
  await expect(worker.control("a","cancel")).rejects.toThrow();
  auth.inputVersion="v1";
  auth.approvalValid=false;
  await expect(worker.control("a","paused")).rejects.toThrow();
});
