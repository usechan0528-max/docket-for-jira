import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {afterEach,expect,test,vi} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {projectInterpreter} from "../src/forge/project-model";
import {analyzeIssue} from "../src/domain/requests/engine";
import type {IssueFacts} from "../src/domain/requests/types";
import {initialLedger,type Ledger} from "../src/domain/runs";

const sdk=vi.hoisted(()=>({list:vi.fn(),chat:vi.fn()}));
vi.mock("../src/forge/anthropic",()=>sdk);
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const model="claude-opus-5-5";
const text="Please review the test release.";
const policy={version:"1"};
const facts:IssueFacts={installationId:"site",projectId:"10",issueId:"11",issueKey:"EX-2",complete:true,sourceVersion:1,
  status:{name:"Open",category:"new"},sources:["public","restricted"].map((visibility,i)=>({
    kind:"comment",visibility:visibility as "public"|"restricted",issueId:"11",id:"private-id-"+i,
    authorId:"private-user",revision:"private-rev",createdAt:"2026-01-01T00:00:00Z",
    mentions:[],references:[],blocks:[{kind:"text",text:i?"restricted":text}]
  }))};
const base={model,installationId:"site",projectKey:"EX",issueKey:"EX-2",accountHash:hash("private-user"),
  externalTransfer:"anthropic",currency:"USD",inputRate:4,outputRate:20,maxInputTokens:10000,maxOutputTokens:3000,
  calls:6,cost:600000,expiresAt:Date.now()+3600000,sourceHashes:[hash(text)]};
const enable=(patch={})=>vi.stubEnv("DOCKET_PROJECT_GRANTS",JSON.stringify([{...base,...patch}]));
function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const scope={area:"execution" as const,installationId:"site"};
  const current=vi.fn(async()=>true);
  const run=async(f=facts)=>{
    const ports=projectInterpreter(store,"private-user",f,policy,current);
    return ports && analyzeIssue(f,policy,{...ports,rootTaskId:"project:10:11"});
  };
  const result={candidates:[{sourceId:"s0",revision:"r0",unit:0,quote:text,kind:"review",assignment:"unknown",
    responderIds:[],deliverable:"Review"}],claims:[]};
  const reply=()=>({usage:{input_tokens:300,output_tokens:50},choices:[{finish_reason:"end_turn",
    message:{role:"assistant",content:JSON.stringify(result)}}]});
  sdk.list.mockResolvedValue({models:[{model,status:"active"}]});
  sdk.chat.mockImplementation(async()=>reply());
  enable();
  return {store,scope,run,current,result,reply,ledger:async()=>(await store.read<Ledger>(scope,"ledger"))?.value};
}
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks()});

test("only an exact priced project grant can send the approved sanitized corpus",async()=>{
  const {run,ledger}=fixture();
  for(const patch of [{installationId:"other"},{projectKey:"OTHER"},{inputRate:1},{issueKey:"EX-1"},{accountHash:hash("other")},
    {expiresAt:1},{externalTransfer:undefined},{inputRate:0},{cost:1},{sourceHashes:[hash("other")]}]){
    enable(patch);
    expect(await run()).toBeFalsy();
  }
  expect(sdk.list).not.toHaveBeenCalled();
  enable();
  const a=await run();
  expect(a?.assessment.requests[0]).toMatchObject({state:"needs_review",sourceId:"private-id-0"});
  const body=JSON.stringify(sdk.chat.mock.calls[0]);
  expect(body).toContain(text);
  expect(body).not.toMatch(/private-|restricted|EX-2/);
  expect((await ledger())?.budget.calls).toMatchObject([{status:"settled",actualCost:2200,maxCost:100000}]);
  expect(JSON.stringify(await ledger())).not.toContain(text);
});
test("duplicate intake and concurrent runs cannot double charge a revision",async()=>{
  const {run,ledger}=fixture();
  await Promise.all([run(),run()]);
  await run();
  expect(sdk.chat).toHaveBeenCalledTimes(1);
  expect((await ledger())?.budget.calls).toHaveLength(1);
});
test("revoked evidence after dispatch drops the answer while settling the meter",async()=>{
  const {run,current,reply,ledger}=fixture();
  sdk.chat.mockImplementationOnce(async()=>{current.mockResolvedValue(false);return reply()});
  expect((await run())?.assessment.status).toBe("held");
  expect((await ledger())?.budget.calls[0]?.actualCost).toBe(2200);
});
test("a stopped project or a stale input cannot dispatch",async()=>{
  const {run,current,store,scope}=fixture();
  current.mockResolvedValue(false);
  await run();
  current.mockResolvedValue(true);
  await store.transition(scope,"ledger",initialLedger(),s=>({state:{...s,safety:{...s.safety,stopped:true}},result:true}));
  await run();
  expect(sdk.chat).not.toHaveBeenCalled();
});
test("transport loss retains the reservation and blocks automatic retries",async()=>{
  const {run,ledger}=fixture();
  sdk.chat.mockRejectedValueOnce(Error("unavailable"));
  expect((await run())?.assessment.status).toBe("held");
  await run();
  expect(sdk.chat).toHaveBeenCalledTimes(1);
  expect((await ledger())?.budget.calls[0]?.status).toBe("unknown");
});

test.each(["manual","event"])("%s project path binds the real adapter and reuses the committed assessment",async mode=>{
  const {projectHost}=await import("../src/forge/hosts/project");
  const {projectEventHandler}=await import("../src/forge/hosts/project-events");
  const {store,ledger}=fixture();
  const jira={getIssue:async()=>({kind:"facts" as const,facts,labels:[]}),
    listIssues:async()=>({issues:[],next:null})};
  const caller={accountId:"private-user",installationId:"site",projectId:"10",cloudId:"c",moduleKey:"docket-settings"};
  const deps={revisions:store,clock:()=>new Date().toISOString(),defaultPolicy:policy,
    budget:{reserve:()=>({ok:false as const,reason:"BUDGET_HELD"}),settle:vi.fn(),release:vi.fn()},
    interpreter:{role:"reviewer",modelVersion:"disabled",interpret:vi.fn()},
    permissions:{project:async()=>({browse:true,admin:true}),issue:async()=>({browse:true,projectId:"10",issueKey:"EX-2"})},
    jira:()=>jira,useProjectModel:true};
  const call=(input:unknown)=>projectHost(deps,caller,input);
  expect(await call({action:"settings.update",enabled:true,expectedVersion:1})).toMatchObject({ok:true});
  const analyze=()=>mode==="manual"?call({action:"analysis.analyzeNow",issueId:"11"}):
    projectEventHandler({...deps,installationId:"site",backgroundGrant:async()=>({jira,accountId:caller.accountId})},
      {eventType:"avi:jira:commented:issue",issue:{id:"11",fields:{project:{id:"10"}}},timestamp:1});
  await analyze();
  await analyze();
  expect(await call({action:"completionCheck",issueId:"11"})).toMatchObject({ok:true,data:{tally:{total:1,review:1}}});
  expect(sdk.chat).toHaveBeenCalledTimes(1);
  expect((await ledger())?.budget.calls).toHaveLength(1);
});
test("single-source extraction forbids same-document response links",async()=>{
  await fixture().run();
  expect(sdk.chat.mock.calls[0]?.[0].messages[0].content).toContain("For a single source return claims: []");
});
test("progress depends on validated evidence, not revision churn or a constant success label",async()=>{
  const {run,result,ledger}=fixture();
  const revise=(revision:string)=>run({...facts,sources:facts.sources.map(source=>({...source,revision}))});
  await revise("1");
  await revise("2");
  expect((await revise("3"))?.assessment.status).toBe("held");
  result.candidates[0]!.kind="approval";
  expect((await revise("4"))?.assessment.status).toBe("current");
  const state=await ledger();
  expect(state?.safety.calls[0]?.userId).toBe("private-user");
  expect(JSON.stringify(state)).not.toContain(text);
});
test.each([true,false])("legacy project admission requires the same settled budget owner (%s)",async matches=>{
  const {run,store,scope,ledger}=fixture();
  await run();
  await store.transition<Ledger,void>(scope,"ledger",initialLedger(),state=>{
    delete state.safety.calls[0]!.userId;
    if(!matches) state.budget.calls[0]!.scopes.push("user:other");
    return {state,result:undefined};
  });
  await run({...facts,sources:facts.sources.map(s=>({...s,revision:"changed"}))});
  expect(sdk.chat).toHaveBeenCalledTimes(matches?2:1);
  const state=await ledger();
  expect(state?.safety.calls[0]?.userId).toBe(matches?"private-user":undefined);
  expect(state?.budget.calls[0]?.actualCost).toBe(2200);
});
test("embedded Jira mentions are pseudonymized and evidence is restored locally",async()=>{
  const {run,result}=fixture();
  const body="@[private-peer] "+text;
  enable({sourceHashes:[hash(body)]});
  const input=structuredClone(facts);
  input.sources[0]!.mentions=["private-peer"];
  input.sources[0]!.blocks=[{kind:"text",text:body}];
  Object.assign(result.candidates[0]!,{assignment:"single",responderIds:["u1"],quote:"@[u1] "+text});
  const a=await run(input);
  expect(JSON.stringify(sdk.chat.mock.calls)).not.toContain("private-peer");
  expect(a?.assessment.status).toBe("current");
  expect(JSON.stringify(a?.assessment)).toContain(body);
});
test("a fresh operator task retains the issue-level deduplication fence",async()=>{
  const {run,ledger}=fixture();
  enable({taskId:"paired-20261219"});
  await run();
  expect((await ledger())?.jobs[0]?.rootTaskId).toBe("project:10:11:paired-20261219");
  enable({taskId:"another-task"});
  await run();
  expect(sdk.chat).toHaveBeenCalledTimes(1);
});
test("a new grant cannot extend an active task",async()=>{
  const {run}=fixture();
  await run();
  enable({taskId:"paired-20261219"});
  await run({...facts,sources:facts.sources.map(s=>({...s,revision:"new"}))});
  expect(sdk.chat).toHaveBeenCalledTimes(1);
});
test("separate versions remain identifiable in project output",async()=>{
  await fixture().run();
  expect(sdk.chat.mock.calls[0]?.[0].messages[0].content).toContain("Include the explicit version in each deliverable label");
});
