import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {afterEach,expect,test,vi} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {projectInterpreter} from "../src/forge/project-model";
import {analyzeIssue} from "../src/domain/requests/engine";
import type {IssueAssessment,IssueFacts} from "../src/domain/requests/types";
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
  const run=async(f=facts,previous?:IssueAssessment)=>{
    const ports=projectInterpreter(store,"private-user",f,policy,current,false,previous);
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
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.restoreAllMocks();vi.resetAllMocks()});

async function persistentFixture(){
  vi.useFakeTimers();
  const fx=fixture();
  const {store,current}=fx;
  const api=await import("@forge/api");
  vi.spyOn(api,"getAppContext").mockReturnValue({environmentType:"DEVELOPMENT"} as never);
  vi.stubEnv("DOCKET_ACTIVATION",JSON.stringify([{installationId:"site",projectId:"10",key:"DVD",
    persistentReviews:true,writes:0,guardian:true}]));
  const f={...structuredClone(facts),issueKey:"DVD-65"};
  const grant={...base,projectKey:"DVD",issueKey:f.issueKey,calls:3,expiresAt:null};
  const run=async(rev:string,expiresAt:number|null=null,calls=3)=>{
    f.sources[0]!.revision=rev;
    const ports=projectInterpreter(store,"private-user",f,policy,current,false,undefined,JSON.stringify([{...grant,expiresAt,calls}]));
    return ports && analyzeIssue(f,policy,{...ports,rootTaskId:"project:10:11"});
  };
  return {...fx,run};
}

test("development snapshots meter money without a per-issue call quota",async()=>{
  const {run,ledger}=await persistentFixture();
  await run("1",null,1);
  await run("2",null,1);
  expect(sdk.chat).toHaveBeenCalledTimes(2);
  expect((await ledger())!.budget.calls[0]!.initialLimits?.every(l=>l.calls===undefined && !!l.cost)).toBe(true);
});

test("persistent snapshots preserve deadlines, deduplication and lifetime spend across expired roots",async()=>{
  const {run,ledger,store,current}=await persistentFixture();
  const first=Date.now()+60000;
  await run("1",first);
  await run("2");
  expect((await ledger())?.jobs.map(j=>j.deadline)).toEqual([first,first]);
  vi.setSystemTime(first+1);
  await run("2");
  await run("3");
  await run("4",null,60);
  expect(sdk.chat).toHaveBeenCalledTimes(3);
  const jobs=(await ledger())!.jobs;
  expect(jobs[2]!.deadline).toBe(Date.now()+86400000);
  expect(jobs[2]!.rootTaskId).not.toBe(jobs[0]!.rootTaskId);
  vi.stubEnv("DOCKET_ACTIVATION","");
  expect(await run("5")).toBeNull();
  enable({expiresAt:null});
  expect(projectInterpreter(store,"private-user",facts,policy,current)).toBeNull();
});

test("a persistent snapshot cannot dispatch after its job deadline",async()=>{
  const {run,current}=await persistentFixture();
  current.mockResolvedValueOnce(true).mockImplementationOnce(async()=>{
    vi.setSystemTime(Date.now()+86400000);
    return true;
  });
  expect((await run("1"))?.assessment.status).toBe("held");
  expect(sdk.chat).not.toHaveBeenCalled();
});

test("revocation during a persistent review discards the answer but retains the charge",async()=>{
  const {run,reply,ledger}=await persistentFixture();
  sdk.chat.mockImplementationOnce(async()=>{vi.stubEnv("DOCKET_ACTIVATION","");return reply()});
  expect((await run("1"))?.assessment.status).toBe("held");
  expect((await ledger())?.budget.calls[0]?.actualCost).toBe(2200);
});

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
  const {store,ledger,result}=fixture();
  const live=structuredClone({...facts,sources:[...facts.sources]});
  const jira={getIssue:async()=>({kind:"facts" as const,facts:live,labels:[]}),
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
      {eventType:"avi:jira:commented:issue",issue:{id:"11",fields:{project:{id:"10"}}},timestamp:live.sourceVersion});
  await analyze();
  await analyze();
  expect(await call({action:"completionCheck",issueId:"11"})).toMatchObject({ok:true,data:{tally:{total:1,review:1}}});
  expect(sdk.chat).toHaveBeenCalledTimes(1);
  expect((await ledger())?.budget.calls).toHaveLength(1);

  // A new public comment must still link to the exact definitions from the committed SQL row.
  live.sourceVersion=2;
  live.sources.push({...live.sources[0]!,id:"follow-up",createdAt:"2026-01-02T00:00:00Z",
    blocks:[{kind:"text",text:"No change."}]});
  enable({sourceHashes:[hash(text+" No change.")]});
  result.candidates=[];
  await analyze();
  await analyze();
  expect(sdk.chat).toHaveBeenCalledTimes(2);
  expect(JSON.parse(sdk.chat.mock.calls[1]![0].messages[1].content).sources[0].fixedRequests)
    .toEqual([{unit:0,quote:text,kind:"review"}]);
  expect(await call({action:"completionCheck",issueId:"11"})).toMatchObject({ok:true,data:{tally:{total:1,review:1}}});
  expect((await ledger())?.budget.calls).toHaveLength(2);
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

test("a later reply cannot merge committed request units or redirect a claim to another unit",async()=>{
  const {run,result,store,current}=fixture();
  const c=result.candidates[0]!;
  c.deliverable="First check";
  result.candidates.push({...c,unit:1,deliverable:"Second check"});
  const prior=(await run())!.assessment;
  const later=structuredClone({...facts,sources:[...facts.sources]});
  later.sources.push({...later.sources[0]!,id:"later",createdAt:"2026-01-02T00:00:00Z",
    blocks:[{kind:"text",text:"Reported."}]});
  enable({sourceHashes:[hash(text+" Reported.")]});
  result.candidates.splice(1);
  c.deliverable="Combined";
  const next=(await run(later,prior))!.assessment;
  expect(next.requests.map(r=>[r.id,r.deliverable])).toEqual(prior.requests.map(r=>[r.id,r.deliverable]));
  const payload=JSON.parse(sdk.chat.mock.calls[1]![0].messages[1].content);
  expect(payload.sources[0].fixedRequests.map((r:{unit:number})=>r.unit)).toEqual([0,1]);
  expect(JSON.stringify(payload)).not.toMatch(/private-|First check|Second check/);
  expect(payload.sources[1].fixedRequests).toBeUndefined();
  const adapter=projectInterpreter(store,"private-user",later,policy,current,false,prior)!.interpreter;
  const unit={sourceId:"private-id-0",revision:"private-rev",kind:"review" as const,assignment:"unknown" as const,
    unit:0,quote:text,responderIds:[],deliverable:"First check"};
  expect(adapter.acceptsCached?.({candidates:[unit],claims:[]})).toBe(false);
  expect(adapter.acceptsCached?.({candidates:[unit,{...unit,unit:1,deliverable:"Second check"}],claims:[]})).toBe(true);
});
test.each(["revision","policy","scope","restricted"])("a different %s cannot inherit old units",async change=>{
  const {run,result}=fixture();
  const prior=(await run())!.assessment;
  const next=structuredClone({...facts,sources:[...facts.sources]});
  next.sources[0]!.createdAt="2026-01-03T00:00:00Z";
  if(change==="revision") next.sources[0]!.revision="new";
  if(change==="policy") prior.policyVersion="old";
  if(change==="scope") prior.installationId="other";
  if(change==="restricted"){
    next.sources[0]!.visibility="restricted";
    next.sources.push({...next.sources[0]!,id:"other",visibility:"public"});
  }
  result.candidates[0]!.deliverable="Updated";
  expect((await run(next,prior))?.assessment.requests[0]?.deliverable).toBe("Updated");
  expect(sdk.chat.mock.calls[1]![0].messages[1].content).not.toContain("fixedRequests");
});
test("locked units accept fresh claims and withdrawals but reject ambiguous renumbering",async()=>{
  const {run,result,reply}=fixture();
  const f=structuredClone({...facts,sources:[...facts.sources]});
  f.sources[0]!.mentions=["peer"];
  Object.assign(result.candidates[0]!,{kind:"approval",assignment:"single",responderIds:["u1"]});
  const first=(await run(f))!.assessment;
  const add=(id:string,quote:string,day:number)=>f.sources.push({...f.sources[0]!,id,authorId:"peer",mentions:[],
    createdAt:new Date(Date.UTC(2026,0,day)).toISOString(),blocks:[{kind:"text",text:quote}]});
  const claim={sourceId:"s1",revision:"r1",quote:"I approve.",request:{sourceId:"s0",unit:0},
    relation:"fulfillment",outcome:"approved"};
  const respond=(claims:unknown[],candidates:unknown[]=[])=>{
    const answer=reply();
    answer.choices[0]!.message.content=JSON.stringify({candidates,claims});
    sdk.chat.mockResolvedValueOnce(answer);
  };
  add("reply",claim.quote,2);
  enable({sourceHashes:[hash(text+" I approve.")]});
  respond([claim]);
  const second=(await run(f,first))!.assessment;
  expect(second.requests[0]).toMatchObject({id:first.requests[0]!.id,state:"fulfilled",replyLinked:true});
  add("withdrawal","I withdraw.",3);
  enable({sourceHashes:[hash(text+" I approve. I withdraw.")]});
  const withdrawal={sourceId:"s2",revision:"r2",quote:"I withdraw.",request:claim.request,relation:"withdrawal"};
  respond([claim,withdrawal]);
  const third=(await run(f,second))!.assessment;
  expect(third.requests[0]).toMatchObject({id:first.requests[0]!.id,state:"needs_review",replyLinked:true});
  f.sources.at(-1)!.revision="edit";
  respond([claim],[{...result.candidates[0]!,unit:1}]);
  expect((await run(f,third))?.assessment.status).toBe("held");
});

test("snapshot prompts distinguish response and request revisions and forbid invented dates",async()=>{
  const {store,current,result}=fixture();
  Object.assign(result.candidates[0]!,{dueDate:"2030-01-02"});
  const ports=projectInterpreter(store,"private-user",facts,policy,current,false,undefined,JSON.stringify([base]))!;
  const out=await analyzeIssue(facts,policy,{...ports,rootTaskId:"project:10:11"});
  expect(out.assessment.status).toBe("held");
  const prompt=sdk.chat.mock.calls[0]![0].messages[0].content;
  expect(prompt).toContain("reply revision");
  expect(prompt).toContain('"relation":"third_party_claim"');
});

test("Guardian joins the project principal and reserves each distinct incident version once",async()=>{
  const {ledgerGuardianBudget}=await import("../src/forge/guardian-events");
  const {store,run,ledger}=fixture();
  await run();
  const rootTaskId="project:10:11";
  const area={kind:"project" as const,installationId:"site",projectId:"10"};
  for(const version of [1,2]){
    const budget=ledgerGuardianBudget(store,"site",{now:Date.now,userId:"private-user",version:String(version),
      limits:async()=>["installation","guardian","root:"+rootTaskId].map(scope=>({scope,period:"lifetime",calls:6}))});
    const request={area,rootTaskId,guardian:true as const,callId:"observe-"+version,maxCost:50,now:Date.now()};
    expect(await budget.reserve(request)).toMatchObject({ok:true});
    await budget.settle(request.callId,10);
  }
  expect((await ledger())?.safety.calls.map(c=>c.userId)).toEqual(Array(3).fill("private-user"));
});

test("a second revision inside a live persistent window is analysed under the same window",async()=>{
  const {run,ledger}=await persistentFixture();
  const first=Date.now()+60000;
  await run("1",first,60);
  vi.setSystemTime(first+1);
  await run("2",null,60);
  vi.setSystemTime(Date.now()+120000);
  let error:unknown;
  const second=await run("3",null,60).catch(e=>{error=e;return null;});
  expect([error instanceof Error?error.message:error,second?.assessment.status]).toEqual([undefined,"current"]);
  expect(sdk.chat).toHaveBeenCalledTimes(3);
  const jobs=(await ledger())!.jobs;
  expect(jobs[2]!.rootTaskId).toBe(jobs[1]!.rootTaskId);
  expect(jobs[2]!.deadline).toBe(jobs[1]!.deadline);
});
