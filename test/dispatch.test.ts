import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { CollaborationDispatcher } from "../src/forge/dispatch";
import { RevisionStore } from "../src/forge/storage";
import type { CollaborationGrant } from "../src/forge/collaboration";
import { advanceRun, initialLedger, type Ledger } from "../src/domain/runs";

const context={taskId:"r",rootTaskId:"r",teamId:"team",path:["lead"],deadline:900,sourceRefs:["issue"]};
const command={
  type:"delegate" as const,idempotencyKey:"start",expectedVersion:0,members:["qa","pm"],
  task:{...context,origin:"messenger" as const,mode:"partial" as const,strategy:"parallel" as const,
    recurrence:"once" as const,goal:"Release check",completion:"Cite two reviews",reportTo:"team",requester:"me"}
};
function setup(perUser?:number){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const grant:CollaborationGrant={scope:{area:"personal",ownerId:"me",installationId:"site"},actor:"me",
    teamId:"team",rootTaskId:"r",taskId:"r",owner:"me",now:1,deadline:1000,enabled:true,
    approvalValid:true,approvalVersion:1,stopEpoch:0,accessVersion:1,permitted:()=>true,shareable:()=>true,
    allowDraft:true,budgetAvailable:true,offsetMinutes:0,leader:"pm"};
  const queue:string[]=[], executed:string[]=[];
  const opts={fail:"",timeout:false,lost:false,maxCalls:2,approval:true};
  const dispatch=new CollaborationDispatcher(store,()=>grant,async id=>{
    queue.push(id);
    if(opts.lost) throw Error("QUEUE_UNKNOWN");
  },async job=>({
    safetyLimits:perUser===undefined?undefined:{perUser},
    inputVersion:job.inputVersion,authorized:true,current:()=>true,approvalValid:opts.approval,maxCost:7,
    limits:[{scope:"installation",period:"day",cost:100},{scope:"root:r",period:"lifetime",calls:opts.maxCalls}],
    execute:async()=>{
      executed.push(job.callId);
      if(opts.timeout) throw Error("TIMEOUT");
      const result={sourceIds:["issue"],conclusion:"Needs review",uncertainty:"Unconfirmed",nextAction:"Review"};
      return {cost:5,result:opts.fail===job.target ? null : result};
    }
  }));
  const ledger=async()=>(await store.read<Ledger>({installationId:"site",area:"execution"},"ledger"))!.value;
  return {grant,opts,queue,executed,dispatch,ledger,store};
}

test("a claimed plan queues once, retains root and deadline and cannot bypass the root balance",async()=>{
  const {dispatch,queue,opts,ledger,executed}=setup();
  const [qa,pm]=(await dispatch.collaboration.transition(command)).pending as [string,string];
  opts.maxCalls=1;
  await dispatch.enqueue(qa);
  await expect(dispatch.enqueue(qa)).rejects.toThrow();
  expect(queue).toEqual([qa]);
  await expect(dispatch.collect(qa)).rejects.toThrow();
  expect((await dispatch.collaboration.snapshot())?.status).toBe("running");
  expect((await ledger()).jobs[0]).toMatchObject({rootTaskId:"r",deadline:900,path:["lead","qa"],phase:"queued"});
  await dispatch.consume(qa);
  await dispatch.consume(qa);
  expect((await dispatch.collect(qa)).status).toBe("running");
  await expect(dispatch.collect(qa)).rejects.toThrow();
  await dispatch.enqueue(pm);
  await expect(dispatch.consume(pm)).rejects.toThrow("BUDGET_EXHAUSTED");
  expect(executed).toEqual([qa]);
  expect((await ledger()).budget.calls).toHaveLength(1);
});

test("one validated result and one failed branch yield partial, never automatic task completion",async()=>{
  const {dispatch,opts}=setup();
  opts.fail="pm";
  const first=await dispatch.collaboration.transition(command);
  const states=[];
  for(const id of first.pending){
    await dispatch.enqueue(id);
    await dispatch.consume(id);
    states.push((await dispatch.collect(id)).status);
  }
  expect(states).toEqual(["running","partial"]);
  expect((await dispatch.collaboration.snapshot())?.workflow.value).toMatchObject({
    outputs:[{member:"qa",ref:"run:"+first.pending[0]}],failed:["pm"]
  });
});

test("paused and revoked plans cannot execute, stale approvals cannot return results",async()=>{
  for(const mode of ["pause","grant","approval","worker"]){
    const {dispatch,grant,executed,opts}=setup();
    const id=(await dispatch.collaboration.transition(command)).pending[0]!;
    await dispatch.enqueue(id);
    if(mode==="pause") await dispatch.collaboration.transition({type:"delegate-event",event:{type:"pause"},
      expectedVersion:1,idempotencyKey:"pause"});
    if(mode==="grant") grant.accessVersion++;
    await dispatch.consume(id);
    if(mode==="approval") grant.approvalVersion++;
    if(mode==="worker") opts.approval=false;
    expect(executed.length).toBe(["approval","worker"].includes(mode)?1:0);
    await expect(dispatch.collect(id)).rejects.toThrow();
  }
});

test("publish and model timeouts never trigger an automatic resend or a success",async()=>{
  const {dispatch,opts,ledger,queue}=setup();
  const [a,b]=(await dispatch.collaboration.transition(command)).pending as [string,string];
  opts.lost=true;
  await expect(dispatch.enqueue(a)).rejects.toThrow("QUEUE_UNKNOWN");
  await expect(dispatch.enqueue(a)).rejects.toThrow();
  expect(queue).toEqual([a]);
  opts.lost=false;
  opts.timeout=true;
  await dispatch.enqueue(b);
  await dispatch.consume(b);
  await expect(dispatch.collect(b)).rejects.toThrow("UNSETTLED");
  expect((await ledger()).budget.calls[0]?.status).toBe("unknown");
});

test("meeting observations require a decision, reports remain private drafts",async()=>{
  const {dispatch}=setup();
  const m=await dispatch.collaboration.transition({type:"meeting",idempotencyKey:"m",expectedVersion:0,
    meeting:{...context,agenda:"Ship?",type:"general",mode:"independent",members:["qa"],
      automatic:true,reportTo:"team",facilitator:"me"}});
  const id=m.pending[0]!;
  await dispatch.enqueue(id);
  await dispatch.consume(id);
  expect((await dispatch.collect(id)).status).toBe("closed");
  expect((await dispatch.collaboration.snapshot())?.workflow.value)
    .toMatchObject({minutes:{agreement:[],open:["run:"+id]}});
  const other=setup().dispatch;
  const [draft]=(await other.collaboration.transition({type:"report",expectedVersion:0,idempotencyKey:"e",
    event:{...context,incidentId:"event",severity:"High",version:1}})).pending as [string];
  await other.enqueue(draft);
  await other.consume(draft);
  expect(await other.collect(draft)).toMatchObject({status:"draft",ref:"run:"+draft});
});

test("child jobs require an existing parent and keep the original budget, path and deadline", async()=>{
  const {dispatch,grant,store,ledger}=setup();
  grant.taskId="sub";
  const gate={authorized:true,approvalValid:true,inputVersion:"initial",limits:[],maxCost:0,now:0};
  await store.transition({installationId:"site",area:"execution"},"ledger",initialLedger(),state=>({
    state:advanceRun(state,{type:"enqueue",job:{
      taskId:"r",rootTaskId:"r",teamId:"team",runId:"parent",agentRunId:"parent-agent",skillRunId:"parent-skill",
      deadline:1000,callId:"parent",action:"start",target:"lead",inputVersion:"initial",path:["lead"],
      stopEpoch:0,kind:"tool",sourceRefs:["issue"]
    }},gate),result:true
  }));
  const [id]=(await dispatch.collaboration.transition({...command,members:["qa"],
    task:{...command.task,taskId:"sub",parentTaskId:"r"}})).pending as [string];
  await dispatch.enqueue(id);
  await dispatch.consume(id);
  expect((await ledger()).jobs[1]).toMatchObject({
    taskId:"sub",parentTaskId:"r",rootTaskId:"r",deadline:900,phase:"completed",path:["lead","qa"]
  });
  expect((await ledger()).budget.calls[0]?.scopes).toContain("root:r");
  expect((await dispatch.collect(id)).status).toBe("review-required");
});

test("the adapter rejects a grant change while waiting for the worker authority",async()=>{
  const {dispatch,grant,opts,executed,ledger}=setup();
  const [id]=(await dispatch.collaboration.transition(command)).pending as [string];
  await dispatch.enqueue(id);
  Object.defineProperty(opts,"approval",{get(){grant.approvalVersion++;return true;}});
  await dispatch.consume(id);
  expect(executed).toEqual([]);
  expect((await ledger()).budget.calls).toEqual([]);
});

test("A020: delegation binds the room actor to the configured per-user limit",async()=>{
  const {dispatch,ledger,grant}=setup(1);
  const [id]=(await dispatch.collaboration.transition(command)).pending as [string];
  await dispatch.enqueue(id);
  await dispatch.consume(id);
  expect((await ledger()).safety.calls).toMatchObject([{userId:grant.actor,perUser:1,status:"done"}]);
});
