import {expect,test,vi} from "vitest";
import {advanceRun,admitted,initialLedger,type Gate,type Job,type Ledger} from "../src/domain/runs";
import {admit} from "../src/domain/safety-center/controls";
import {scopeControls} from "../src/forge/hosts/scope-controls";
import type {RevisionStore} from "../src/forge/storage";
vi.mock("@forge/api",()=>({default:{}}));
const caller={installationId:"i",accountId:"u",moduleKey:"docket-global",cloudId:"c"};
const area={kind:"personal" as const,installationId:"i",ownerAccountId:"u"};
const job:Job={callId:"one",runId:"r",taskId:"private-task",rootTaskId:"private-task",agentRunId:"a",skillRunId:"s",
  teamId:"my-team",target:"worker",path:["worker"],sourceRefs:["ref"],action:"review",kind:"model",
  inputVersion:"v",deadline:10000,stopEpoch:0};
const gate:Gate={area,authorized:true,approvalValid:true,now:1,inputVersion:"v",maxCost:10,
  limits:[{scope:"installation",period:"month",calls:5},{scope:"root:private-task",period:"lifetime",calls:5}]};
function setup(){
  let ledger=advanceRun(initialLedger(),{type:"enqueue",job},gate);
  const store={read:async()=>({value:ledger}),transition:async(_s:unknown,_k:string,_init:unknown,
    fn:(s:Ledger)=>{state:Ledger;result:unknown})=>{const next=fn(ledger);ledger=next.state;return next.result;}} as unknown as RevisionStore;
  return {read:()=>ledger,call:(input:unknown,user=caller)=>scopeControls(store,user,input)};
}
test.each(["team","agent","task"])("local %s stop fences old work without crossing owners",async kind=>{
  const env=setup();
  const status=await env.call({action:"status"}) as any;
  const ref=status.data.targets.find((t:any)=>t.kind===kind).ref;
  const pause={action:"pause",ref,expectedVersion:0};
  await expect(env.call(pause,{...caller,accountId:"other"})).rejects.toThrow("NOT_AVAILABLE");
  expect(await env.call(pause)).toMatchObject({ok:true});
  expect(admitted(env.read(),job)).toBe(false);
  expect(admit(env.read().controls!,{area,taskId:job.taskId,teamId:job.teamId,agentId:job.target,enqueuedAt:1}).ok).toBe(false);
  expect(admitted(env.read(),{...job,callId:"two"},2,{...area,ownerAccountId:"other"})).toBe(true);
  expect(await env.call({action:"resume",ref,expectedVersion:1})).toMatchObject({ok:true});
  expect(admitted(env.read(),job)).toBe(false);
  expect(admit(env.read().controls!,{area,taskId:job.taskId,teamId:job.teamId,agentId:job.target,enqueuedAt:1}).ok).toBe(false);
  expect(admitted(env.read(),{...job,callId:"two"},Date.now()+10,area)).toBe(true);
  expect(await env.call({action:"terminate",ref,expectedVersion:2})).toMatchObject({ok:true});
  expect(admitted(env.read(),{...job,callId:"two"},Date.now()+10,area)).toBe(false);
});
test.each(["area","team","agent","root"])("a %s cap applies before reservation",async kind=>{
  const env=setup();
  const status=await env.call({action:"status"}) as any;
  const ref=status.data.targets.find((t:any)=>t.kind===kind).ref;
  expect(await env.call({action:"limit",period:"month",cost:9,ref,expectedVersion:0})).toMatchObject({ok:true});
  expect(()=>advanceRun(env.read(),{type:"start",callId:"one"},{...gate,now:2})).toThrow("BUDGET_EXHAUSTED");
});
