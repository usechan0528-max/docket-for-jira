import { usageSnapshot } from "../src/forge/usage";
import { expect, test } from "vitest";
import { advanceRun, initialLedger, type Job, type Gate, type Ledger } from "../src/domain/runs";
const job:Job = {rootTaskId:"r", taskId:"r",runId:"run",teamId:"team",agentRunId:"a",skillRunId:"s",
  target:"QA",action:"review",path:["PM","QA"],inputVersion:"v1",deadline:20000,
  sourceRefs:["src"],callId:"call",kind:"model",stopEpoch:0};
const gate: Gate = {now:1,authorized:true,approvalValid:true,inputVersion:"v1",maxCost:7,
  limits:[{scope:"installation",cost:100,period:"day"},{scope:"root:r",calls:12,period:"lifetime"}]};
const send = (ledger:Ledger,j:Job=job,g=gate)=>advanceRun(ledger,{type:"enqueue",job:j},g);
const start = (ledger:Ledger,id="call",g=gate)=>advanceRun(ledger,{type:"start",callId:id},g);
const commit = (ledger:Ledger,g=gate)=>advanceRun(ledger,{type:"finish",callId:"call",cost:2,
  result:{conclusion:"Draft",uncertainty:"Unknown",nextAction:"Review",sourceIds:["src"]}},g);

test("usage reconciles only mapped jobs and aggregates personal areas without inventing billing data",()=>{
  const ledger=commit(start(send(initialLedger())),{...gate,now:5});
  const config={currency:"USD",limits:[],prices:[],now:10};
  const area={kind:"personal",installationId:"site",ownerAccountId:"private-owner"} as const;
  const read=()=>usageSnapshot("site",ledger,config,()=>area,()=>true);
  expect(read().periods.day).toMatchObject({calls:{total:1},durationMs:4,
    cost:{estimated:2,unconfirmedCalls:1},tokens:{unmeasuredCalls:1}});
  expect(JSON.stringify(read())).not.toMatch(/private-owner|Draft|sourceIds/);
  expect(()=>usageSnapshot("site",ledger,config,()=>null,()=>true)).toThrow("NOT_AVAILABLE");
  expect(()=>usageSnapshot("site",ledger,config,()=>area,()=>false)).toThrow("NOT_AVAILABLE");
  expect(()=>usageSnapshot("other",ledger,config,()=>area,()=>true)).toThrow("NOT_AVAILABLE");
});

test("replay cannot reserve twice; a stopped run settles cost but cannot deliver",()=>{
  const queued=send(initialLedger());
  const active=start(queued);
  expect(()=>start(active)).toThrow();
  expect(()=>send(active)).toThrow();
  const complete=commit(active);
  expect(complete.jobs[0]?.phase).toBe("completed");
  expect(complete.budget.calls).toHaveLength(1);
  const stopped=advanceRun(active,{type:"stop"},gate);
  const late=commit(stopped);
  expect(late.jobs[0]?.result).toBeUndefined();
  expect(late.budget.calls[0]?.actualCost).toBe(2);
  expect(()=>start(advanceRun(late,{type:"resume"},gate))).toThrow();
});
test("revocation, forged citations, stale inputs and failure block delivery",()=>{
  const active=start(send(initialLedger()));
  expect(commit(active,{...gate,authorized:false}).jobs[0]?.result).toBeUndefined();
  expect(commit(active,{...gate,inputVersion:"changed"}).jobs[0]?.result).toBeUndefined();
  expect(advanceRun(active,{type:"finish",callId:"call",cost:null,result:{sourceIds:["fake"]}},gate)
    .jobs[0]?.phase).toBe("failed");
  expect(()=>start(send(initialLedger()),"call",{...gate,maxCost:null})).toThrow();
});
test("pause, input and approval checkpoints require an explicit and current resume",()=>{
  for(const phase of ["paused","waiting-input","waiting-approval"] as const) {
    const held=advanceRun(send(initialLedger()),{type:"hold",callId:"call",phase},gate);
    expect(()=>start(held)).toThrow();
    const event={type:"continue",callId:"call"} as const;
    expect(()=>advanceRun(held,event,{...gate,approvalValid:false})).toThrow();
    expect(start(advanceRun(held,event,gate)).jobs[0]?.phase).toBe("running");
  }
});
test("root limits survive fanout, concurrent starts and task changes",()=>{
  let state=initialLedger();
  const child=(i:number)=>({...job,callId:String(i),taskId:"child"+i,parentTaskId:"r",agentRunId:"a"+i,action:"check"+i});
  state=send(state);
  for(let i=0;i<8;i++) state=send(state,child(i));
  expect(()=>send(state,child(8))).toThrow("CHILD_LIMIT");
  state=start(start(state),"0");
  expect(()=>start(state,"1")).toThrow("CONCURRENCY");
  expect(()=>send(state,{...job,callId:"long",action:"long",deadline:30000})).toThrow();
  expect(()=>send(initialLedger(),{...job,path:["a","b","c","d","QA"]})).toThrow();
});
test("an explicit transient failure can retry after backoff but not indefinitely",()=>{
  let state=start(send(initialLedger()));
  let previous=job;
  for(let attempt=1;attempt<=3;attempt++) {
    const now=attempt*4000;
    state=advanceRun(state,{type:"fail",callId:previous.callId,cost:0,reason:"transient"},{...gate,now});
    const next={...job,callId:"retry"+attempt,retryOf:previous.callId};
    expect(()=>send(state,next,{...gate,now})).toThrow();
    if(attempt===3) {expect(()=>send(state,next,{...gate,now:now+3000})).toThrow();break;}
    const fresh={...gate,now:now+2000};
    state=start(send(state,next,fresh),next.callId,fresh);
    previous=next;
  }
});

test("agent and model ceilings apply across branches and different run IDs",()=>{
  let state=initialLedger();
  const branch=(index:number):Job=>({...job,runId:"run"+index,agentRunId:"agent"+(index%10),
    action:"step"+index,callId:"call"+index});
  for(let i=0;i<10;i++)state=send(state,branch(i));
  expect(()=>send(state,{...branch(10),agentRunId:"eleventh"})).toThrow("AGENT_LIMIT");
  state=send(send(state,branch(10)),branch(11));
  expect(()=>send(state,branch(12))).toThrow("MODEL_LIMIT");
});
test("a child cannot reset its lineage, extend a parent deadline, or switch project",()=>{
  const area={installationId:"site",kind:"project" as const,projectId:"1"};
  const policy={...gate,area};
  const child={...job,taskId:"a",parentTaskId:"r",callId:"1",action:"brief",agentRunId:"b",deadline:10000};
  let state=send(send(initialLedger(),job,policy),child,policy);
  const next={...child,taskId:"b",parentTaskId:"a",callId:"2",action:"follow",agentRunId:"c"};
  expect(()=>send(state,{...next,deadline:15000},policy)).toThrow("INVALID_PARENT");
  expect(()=>send(state,next,{...policy,area:{...area,projectId:"2"}})).toThrow("ROOT_MISMATCH");
  state=send(state,next,policy);
  const third={...next,taskId:"c",parentTaskId:"b",callId:"3",action:"check",agentRunId:"d"};
  state=send(state,third,policy);
  expect(()=>send(state,{...third,taskId:"d",parentTaskId:"c",callId:"4",agentRunId:"e",action:"last"},policy))
    .toThrow("INVALID_PARENT");
  expect(()=>start(state,"call",{...policy,area:{...area,projectId:"2"}})).toThrow("ACCESS_DENIED");
});
