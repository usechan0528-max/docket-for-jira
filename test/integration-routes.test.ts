import { studioCall } from "../src/forge/studio-host";
import { DatabaseSync } from "node:sqlite";
import { test,expect,vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { interactive, authorizeBackground, automaticGrant } from "../src/forge/interactive";
import { executionControl } from "../src/forge/execution";

const fake=vi.hoisted(()=>({admin:true,read:true,users:[] as string[]}));
vi.mock("@forge/api",()=>({
  default:{asUser:(id?:string)=>{
    if(id) fake.users.push(id);
    return {requestJira:async (path:string)=>({ok:fake.read,status:fake.read?200:403,json:async()=>
      path.includes("createmeta")?{fields:[{fieldId:"summary",name:"Summary",required:true}]}:
      path.endsWith("/project/22")?{id:"22"}:
      path.includes("mypermissions")?{permissions:{BROWSE_PROJECTS:{havePermission:fake.read},
        ADMINISTER:{havePermission:fake.admin},ADMINISTER_PROJECTS:{havePermission:fake.admin}}}:{id:"45",key:"PAY-42",fields:{project:{id:"22"},updated:"2026-12-19T00:00:00Z"}}})};
  }},
  route:(parts:TemplateStringsArray,...values:unknown[])=>String.raw(parts,...values)
}));
const queue=vi.hoisted(()=>({pushed:[] as unknown[]}));
vi.mock("@forge/events",()=>({Queue:class{async push(message:{body:unknown}){queue.pushed.push(message.body);}}}));
const context={cloudId:"local",accountId:"me",installContext:"ari:cloud:jira::site/local",
  installation:{ari:{installationId:"site"}},extension:{project:{id:"22"},issue:{id:"45"}}};
function fixture(beforeWrite?:()=>Promise<void>) {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>{await beforeWrite?.();return Number(db.prepare(sql).run(...args).changes);}});
  fake.admin=true;fake.read=true;
  return {store,call:(module:string,route:string,input:unknown,ctx:unknown=context)=>
    interactive(store,"docket-"+module,ctx,route,input)};
}
test("inbox rejects unknown filters, unconfirmed decisions and client scopes",async()=>{
  const {call}=fixture();
  for(const page of ["global","project"]){
    for(const filter of ["awaiting_me","requested_by_me","all"]){
      expect(await call(page,"approval.call",{action:"list",filter})).toMatchObject({ok:true,data:{total:0}});
    }
    for(const input of [{action:"list",filter:"other"},{action:"get",scope:{kind:"personal"},requestId:"a"},
      {action:"decide",decision:"approve",requestId:"a",expectedVersion:1,idempotencyKey:"fake-key-1"},
      {action:"cancel",requestId:"a",expectedVersion:1,idempotencyKey:"fake-key-2"}]){
      expect(await call(page,"approval.call",input)).toMatchObject({ok:false});
    }
  }
});

test("routes bind project and issue identity and never expose writes or guardian",async()=>{
  const {call}=fixture();
  expect(await call("global","project.call",{action:"settings.view"})).toMatchObject({ok:false});
  expect(await call("issue","project.call",{action:"settings.update",expectedVersion:1,enabled:true})).toMatchObject({ok:false});
  expect(await call("issue","project.call",{action:"completionCheck",issueId:"99"})).toMatchObject({ok:false});
  expect(await call("settings","project.call",{action:"settings.view"})).toMatchObject({ok:true,data:{enabled:false}});
  expect(await call("settings","project.call",{action:"settings.update",expectedVersion:1,enabled:true})).toMatchObject({ok:true});
  fake.admin=false;
  expect(await call("project","project.call",{action:"settings.update",expectedVersion:2,enabled:false})).toMatchObject({ok:false});
  for(const route of ["jira.write","guardian.call","approval.call"])
    expect(await call("global",route,{action:"approve"})).toMatchObject({ok:false});
  fake.read=false;
  expect(await call("project","project.call",{action:"waitingOn",tab:"me"})).toMatchObject({ok:false});
});
test("workspace routes persist personal tasks, isolate callers and bind approval scope",async()=>{
  const {call}=fixture();
  expect(await call("global","workspace.call",{action:"teams"})).toMatchObject({ok:true,data:{items:[]}});
  const add={action:"quickAdd",idempotencyKey:"test-key-101",input:{text:"Check build"}};
  expect(await call("project","workspace.call",add)).toMatchObject({ok:false});
  expect(await call("global","workspace.call",add)).toMatchObject({ok:true});
  expect(await call("global","workspace.call",add)).toMatchObject({ok:true});
  expect(await call("global","workspace.call",{action:"list"})).toMatchObject({ok:true,data:{items:[{title:"Check build"}]}});
  expect(await call("global","workspace.call",{action:"list"},{...context,accountId:"other"})).toMatchObject({ok:true,data:{items:[]}});
  expect(await call("global","approval.call",{action:"list"})).toMatchObject({ok:true,data:{items:[]}});
  expect(await call("global","approval.call",{action:"list",scopes:[{kind:"project",projectId:"22"}]})).toMatchObject({ok:false});
});
test("allowing background reads queues the first full check instead of running it in the request",async()=>{
  const {call}=fixture();
  queue.pushed.length=0;
  try{
    expect(await call("settings","project.call",{action:"background.set",enabled:true})).toMatchObject({ok:true,data:{enabled:true}});
    expect(queue.pushed).toEqual([]);
    vi.stubEnv("DOCKET_SOL_PROJECT_GRANT","{}");
    fake.users.length=0;
    expect(await call("settings","project.call",{action:"background.set",enabled:true})).toMatchObject({ok:true,data:{enabled:true}});
    expect(queue.pushed).toEqual([{type:"reconcile",projectId:"22",hop:0}]);
    expect(await call("settings","project.call",{action:"background.set",enabled:false})).toMatchObject({ok:true,data:{enabled:false}});
    expect(queue.pushed).toHaveLength(1);
  }finally{vi.unstubAllEnvs();}
});
test("background processing requires an explicit current admin grant and stops on revocation",async()=>{
  const {store}=fixture();
  const grant=()=>automaticGrant(store,"site","22");
  expect(await grant()).toBeNull();
  fake.admin=false;
  expect(await authorizeBackground(store,context,true)).toBe(false);
  fake.admin=true;
  expect(await authorizeBackground(store,context,true)).toBe(true);
  const live=await grant();
  expect(live).toBeTruthy();
  expect(fake.users).toContain("me");
  fake.admin=false;
  expect(await grant()).toBeNull();
  fake.admin=true;
  await executionControl(store,"site",async()=>true,{action:"stop",expectedEpoch:0});
  expect(await grant()).toBeNull();
  await executionControl(store,"site",async()=>true,{action:"resume",expectedEpoch:1});
  expect(await grant()).toBeNull();
  await expect(live!.jira.getIssue("45")).rejects.toThrow();
});

test("deployed teams, personal task grants and both overview routes share the same installation",async()=>{
  const {store,call}=fixture();
  const studio=(name:string,fields={})=>studioCall(store,context,"personal",{name,payload:{requestId:"r",...fields}});
  const shared=()=>studioCall(store,context,"shared",{name:"overview.get",payload:{requestId:"project"}});
  expect(await shared()).toMatchObject({ok:true});
  fake.read=false;
  expect(await shared()).toMatchObject({ok:false});
  fake.read=true;
  expect(await studio("studio.save",{idempotencyKey:"one",kind:"team",templateId:"TEAM-02",name:"Release"})).toMatchObject({ok:true});
  expect(await studio("studio.publish",{definitionId:"team-1",expectedVersion:1,idempotencyKey:"p"})).toMatchObject({ok:true});
  expect(await studio("studio.deploy",{teamDefinitionId:"team-1",projectIds:[]})).toMatchObject({ok:true});
  const teams=await call("global","workspace.call",{action:"teams"});
  expect(teams).toMatchObject({ok:true,data:{items:[{teamId:expect.any(String)}]}});
  const teamId=(teams as any).data.items[0].teamId;
  let seq=0;
  const task=async(fields:object)=>{
    const out=await call("global","workspace.call",{...fields,idempotencyKey:"integration-"+(++seq)});
    expect(out).toMatchObject({ok:true});
    return (out as {data:{id:string;version:number}}).data;
  };
  const overview=async(count:number)=>{
    const result=await studio("overview.get");
    expect(result).toMatchObject({ok:true,data:{widgets:expect.arrayContaining([expect.objectContaining({id:"my_day",count})])}});
    expect(JSON.stringify(result)).not.toContain("private note");
  };
  const created=await task({action:"create",input:{title:"Review",notes:"private note"}});
  await overview(0);
  const sharedTask=await task({action:"setAccess",expectedVersion:created.version,input:{taskId:created.id,mode:"teams",teamIds:[teamId]}});
  await overview(1);
  await task({action:"setAccess",expectedVersion:sharedTask.version,input:{taskId:created.id,mode:"none"}});
  await overview(0);
});

test("the live Jira action route permits private previews only and checks access again",async()=>{
  const {call}=fixture();
  const act=(input:unknown)=>call("global","jira.actions",input);
  const input={action:"draft",idempotencyKey:"draft-test",payload:{kind:"comment",issueId:"45",body:"Please review."}};
  expect(await call("issue","jira.actions",input)).toMatchObject({ok:false});
  const draft=await act(input);
  expect(draft).toMatchObject({ok:true});
  if(!draft.ok) throw Error("draft failed");
  const {actionId}=draft.data as {actionId:string};
  expect(await act({action:"preview",actionId})).toMatchObject({ok:true,data:{writesEnabled:false,canConfirm:false}});
  expect(await act({action:"reconcile",actionId,draftVersion:2})).toMatchObject({ok:false,code:"STALE_DRAFT"});
  expect(await act({action:"reconcile",actionId,draftVersion:1})).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
  expect(await act({action:"get",actionId})).toMatchObject({ok:true,data:{actionId,draftVersion:1}});
  expect(await call("global","jira.actions",{action:"get",actionId},{...context,accountId:"other"})).toMatchObject({ok:false});
  for(const action of ["confirm","convertConfirm","convertRequestApproval","requestApproval"])
    expect(await act({action,actionId})).toMatchObject({ok:false,code:"DISABLED"});
  fake.read=false;
  const hidden=await act({action:"get",actionId});
  expect(hidden).toMatchObject({ok:false});
  expect(JSON.stringify(hidden)).not.toContain("Please review.");
  expect(await act({action:"preview",actionId})).toMatchObject({ok:false});
});

test("the policy loader binds the current Jira window to the installation, actor and project",async()=>{
  const {store}=fixture();
  const {liveApprovals}=await import("../src/forge/action-policy");
  const {RevisionWriteVolume,JIRA_WRITE_WINDOW_MS}=await import("../src/forge/hosts/jira-actions");
  const caller={installationId:"site",accountId:"me",cloudId:"local",moduleKey:"docket-global"};
  const {load}=liveApprovals(store,caller).ports.policy;
  const actor={kind:"user" as const,userId:"me"};
  await new RevisionWriteVolume(store).reserve({installationId:"site",projectId:"22",dispatchId:"one",
    max:2,at:Date.now(),windowMs:JIRA_WRITE_WINDOW_MS});
  expect(await load("site",{projectId:"22"},actor)).toMatchObject({usage:{jiraWritesInWindow:1},policy:{limits:{maxJiraWritesPerWindow:0}}});
  try {
    vi.stubEnv("DOCKET_JIRA_WRITE_LIMIT",JSON.stringify({installationId:"site",projectId:"22",maxJiraWritesPerWindow:3}));
    const limited=await load("site",{projectId:"22"},actor);
    expect(limited.policy.limits.maxJiraWritesPerWindow).toBe(3);
    expect(limited.policy.layers[0]?.modes.post_comment).toBe("disabled");
    expect((await load("site",{projectId:"23"},actor)).policy.limits.maxJiraWritesPerWindow).toBe(0);
    vi.stubEnv("DOCKET_JIRA_WRITE_LIMIT","invalid");
    expect((await load("site",{projectId:"22"},actor)).policy.limits.maxJiraWritesPerWindow).toBe(0);
  } finally {vi.unstubAllEnvs();}
  await expect(load("other",{projectId:"22"},actor)).rejects.toThrow();
  await expect(load("site",{projectId:"22"},{...actor,userId:"other"})).rejects.toThrow();
  fake.read=false;
  await expect(load("site",{projectId:"22"},actor)).rejects.toThrow();
});

test("offline permission denial logs only the HTTP status for a scoped diagnostic",async()=>{
  const {store}=fixture();
  expect(await authorizeBackground(store,context,true)).toBe(true);
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  vi.stubEnv("DOCKET_PROJECT_GRANTS","[]");
  try {
    fake.read=false;
    expect(await automaticGrant(store,"site","22")).toBeNull();
    expect(warn).toHaveBeenCalledWith("Docket project background permission unavailable","http",403);
    fake.read=true;
    await executionControl(store,"site",async()=>true,{action:"stop",expectedEpoch:0});
    expect(await automaticGrant(store,"site","22")).toBeNull();
    expect(warn).toHaveBeenCalledWith("Docket project background permission unavailable","epoch",0);
  } finally { warn.mockRestore(); vi.unstubAllEnvs(); fake.read=true; }
});

import {ApprovalStore} from "../src/forge/approval-store";
import {approvalHandlers} from "../src/domain/approvals";
import {collectEvidence} from "../src/forge/evidence";
import {jiraEvidence} from "../src/forge/jira-evidence";
import {approvalEvidence} from "../src/forge/action-policy";

import {publishTeamChannels,type TeamAssignment} from "../src/forge/team-channels";
import {channelSnapshot} from "../src/forge/channels";
import {resource as chatResource,type Stored} from "../src/forge/chat";
import {conversationEvidence} from "../src/forge/conversation-evidence";

function conversationAssignment(assignmentId: string, shared = false): TeamAssignment {
  return {
    assignmentId,
    deployment: {
      deploymentId: "dep-1", teamDefinitionId: "def", definitionVersion: 1, deploymentVersion: 1,
      scope: shared ? { installationId: "site", scopeType: "shared", projectId: "22" }
        : { installationId: "site", scopeType: "personal", ownerAccountId: "me" },
      status: "Active", name: "Delivery", leaderMode: "ai_leader", leaderAgentId: "qa",
      leaderPreset: "Manager", aiMemberCount: 2, connectedProjectIds: ["22"],
      members: [
        { agentId: "qa", roleId: "QA Engineer", groups: [] },
        { agentId: "coach", roleId: "Work Coach", groups: [], requiresConsent: true }
      ],
      groups: [], filters: {}, agentOverrides: {}, deployedAt: "2026-01-01", updatedAt: "2026-01-01"
    },
    humans: [
      { id: "me", name: "Sam", canSend: true, canPin: true },
      ...(shared ? [{ id: "v", name: "Alex", canSend: false, canPin: false }] : [])
    ],
    agents: [
      { id: "qa", name: "Quinn", roleId: "QA Engineer", consented: true },
      { id: "coach", name: "Coach", roleId: "Work Coach", consented: false }
    ]
  };
}


async function reviewFixture(action="post_comment",links={},attachTask=false,shared=false,
  conversation?:{store:RevisionStore;ref:{sourceId:string;revision:string}}){
  const store=conversation?.store??fixture().store;
  const actor={installationId:"site",accountId:"me"};
  const inbox=new ApprovalStore(store,shared?{area:"project",installationId:"site",projectId:"22"}:{area:"personal",installationId:"site",ownerId:"me"},
    {accountId:"me",current:()=>true});
  const date="2026-12-19T00:00:00Z",author={accountId:"me"};
  const issue={id:"45",key:"PAY-42",fields:{project:{id:"22"},created:date,updated:date,creator:author,description:null}};
  const comment={id:"77",author,created:date,updated:date,body:{type:"doc",content:[
    {type:"paragraph",content:[{type:"text",text:"Please review"}]}]}};
  vi.spyOn(jiraEvidence,"issue").mockResolvedValue(issue);
  const comments=vi.spyOn(jiraEvidence,"comments").mockResolvedValue({startAt:0,total:1,comments:[comment]});
  // The approval path reads through its own 401-strict reader; route it to the same fixture.
  vi.spyOn(approvalEvidence,"issue").mockImplementation(id=>jiraEvidence.issue(id));
  vi.spyOn(approvalEvidence,"comments").mockImplementation((id,at)=>jiraEvidence.comments(id,at));
  const snapshot=await collectEvidence({projectId:"22",issueId:"45"},jiraEvidence);
  if(!snapshot.ok) throw Error("Invalid fixture");
  const {sourceId,revision}=snapshot.sources.find(s=>s.sourceId==="comment:77")!;
  const api=approvalHandlers({store:inbox,clock:{now:Date.now},ids:{next:()=>"review1"},
    targets:{currentVersion:async()=>date},permissions:{canViewTarget:async()=>"granted",
      jiraPermission:async()=>"granted",isEligibleApprover:async()=>true},
    policy:{load:async()=>({policy:{layers:[],rules:[],limits:{maxJiraWritesPerWindow:10,maxNotificationsPerWindow:0}},
      usage:{jiraWritesInWindow:0,notificationsInWindow:0,ruleRuns:{}}})}});
  const linkedRefs:{sourceId:string;revision:string}[]=conversation?[conversation.ref]:[];
  if(attachTask){
    const task=await interactive(store,"docket-global",context,"workspace.call",{action:"quickAdd",input:{text:"Personal task"},idempotencyKey:"task-link"});
    if(!task.ok) throw Error("Missing task");
    const {id,version}=task.data as {id:string;version:number};
    links={taskId:id};
    linkedRefs.push({sourceId:"task:"+id,revision:String(version)});
  }
  expect(await api.create(actor,{action,links,target:{projectId:"22",issueKey:"PAY-42"},
    before:{comment:null},after:{comment:"Private review"},reason:"Check",visibility:shared?"project":"private",
    risk:"medium",idempotencyKey:"seed",evidence:[{sourceId,revision},...linkedRefs]})).toMatchObject({ok:true});
  return {store,comments,comment,review:(input:unknown)=>interactive(store,"docket-global",context,"approval.call",input)};
}
const reject={action:"decide",requestId:"review1",decision:"reject",expectedVersion:1,
  idempotencyKey:"reject-01",confirmed:true};
test("linked evidence is revalidated for counts, details and decisions",async()=>{
  try {
    const {review,comments,comment}=await reviewFixture();
    expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:1}});
    // An edited evidence comment is a version conflict: the requester keeps the request to
    // withdraw it, but no decision can be recorded against the changed evidence.
    comments.mockResolvedValue({startAt:0,total:1,comments:[{...comment,updated:"2026-12-20T00:00:00Z",
      body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Edited"}]}]}}]});
    expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:1}});
    expect(await review(reject)).toMatchObject({ok:false});
    comments.mockResolvedValue({startAt:0,total:0,comments:[]});
    expect(await review({action:"get",requestId:"review1"})).toMatchObject({ok:false});
    expect(await review(reject)).toMatchObject({ok:false});
  } finally {vi.restoreAllMocks();}
});
test("only confirmed human feedback on the reviewed version is recorded once",async()=>{
  try {
    const {review}=await reviewFixture();
    for(const patch of [{confirmed:false},{agentId:"ai"},{decision:"approve"},{expectedVersion:2}]){
      expect(await review({...reject,...patch})).toMatchObject({ok:false});
    }
    for(let i=0;i<2;i++) expect(await review(reject)).toMatchObject({ok:true,data:{status:"rejected",version:2}});
  } finally {vi.restoreAllMocks();}
});

test("personal memory approval records consent without executing a write and allows withdrawal",async()=>{
  try {
    const {review}=await reviewFixture("save_memory");
    expect(await review({...reject,decision:"approve"})).toMatchObject({ok:true,data:{status:"approved",claimed:false}});
    expect(await review({action:"cancel",requestId:"review1",expectedVersion:2,confirmed:true,
      idempotencyKey:"cancel-01"})).toMatchObject({ok:true,data:{status:"cancelled"}});
  } finally {vi.restoreAllMocks();}
});
test("an unresolved conversation never contributes an approval count",async()=>{
  try {
    const {review}=await reviewFixture("post_comment",{conversationId:"missing"});
    expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:0}});
  } finally {vi.restoreAllMocks();}
});

test("task evidence is visible only while the owner revision matches",async()=>{
  try {
    const {review,store}=await reviewFixture("post_comment",{},true);
    const list=await review({action:"list"});
    expect(list).toMatchObject({ok:true,data:{total:1}});
    if(!list.ok) throw Error("Missing approval");
    const {taskId}=(list.data as {items:{links:{taskId:string}}[]}).items[0]!.links;
    await store.transition({area:"personal",installationId:"site",ownerId:"me"},"workspace:record:task:"+taskId,
      {},state=>({state:{...state,status:"deleted"},result:null}));
    expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:0}});
    expect(await review(reject)).toMatchObject({ok:false});
  } finally {vi.restoreAllMocks();}
});

test("emergency stop blocks new consent but leaves cancellation available",async()=>{
  try {
    const {review,store}=await reviewFixture("save_memory");
    await executionControl(store,"site",async()=>true,{action:"stop",expectedEpoch:0});
    expect(await review({...reject,decision:"approve"})).toMatchObject({ok:false});
    expect(await review({action:"cancel",requestId:"review1",expectedVersion:1,confirmed:true,
      idempotencyKey:"cancel-02"})).toMatchObject({ok:true,data:{status:"cancelled"}});
  } finally {vi.restoreAllMocks();}
});

test("conversion previews only the owner's selected fields and never opens the write gate",async()=>{
  const {call}=fixture();
  const created=await call("global","workspace.call",{action:"quickAdd",input:{text:"Review build"},idempotencyKey:"preview-1"});
  if(!created.ok) throw Error("Missing task");
  const taskId=(created.data as {id:string}).id;
  const input={action:"convertPreview",taskId,projectId:"22",issueTypeId:"101",mapping:{summary:{from:"title"}}};
  expect(await call("global","jira.actions",input)).toMatchObject({ok:true,data:{
    taskId,writesEnabled:false,fields:{summary:"Review build"},visibility:{scope:"project"}}});
  expect(await call("global","jira.actions",input,{...context,accountId:"other"})).toMatchObject({ok:false});
  expect(await call("global","jira.actions",{...input,mapping:{summary:{from:"notes"}}})).toMatchObject({ok:false});
  expect(await call("global","jira.actions",{...input,action:"convertConfirm"})).toMatchObject({ok:false,code:"DISABLED"});
  fake.read=false;
  expect(await call("global","jira.actions",input)).toMatchObject({ok:false});
  expect(await call("global","workspace.call",{action:"get",taskId})).toMatchObject({ok:true,data:{title:"Review build"}});
});

test("scope controls bind personal and admin targets, fence stale changes and never override site stop",async()=>{
  const {store,call}=fixture();
  const status={action:"status"},pause={action:"pause",expectedVersion:0},resume={action:"resume",expectedVersion:1};
  const personal=(input:unknown)=>call("global","safety.scope",input);
  expect(await personal({...pause,ownerAccountId:"other"})).toMatchObject({ok:false});
  expect(await personal(pause)).toMatchObject({ok:true,data:{paused:true,version:1,guardian:"off"}});
  expect(await personal(pause)).toMatchObject({ok:false,code:"VERSION_CONFLICT"});
  expect(await call("global","safety.scope",status,{...context,accountId:"other"})).toMatchObject({ok:true,data:{paused:false}});
  expect(await call("project","safety.scope",pause)).toMatchObject({ok:true,data:{paused:true}});
  fake.admin=false;
  expect(await call("project","safety.scope",resume)).toMatchObject({ok:false});
  expect(await call("project","safety.scope",status)).toMatchObject({ok:false});
  await executionControl(store,"site",async()=>true,{action:"stop",expectedEpoch:0});
  expect(await personal(resume)).toMatchObject({ok:false,code:"STOPPED"});
  await executionControl(store,"site",async()=>true,{action:"resume",expectedEpoch:1});
  expect(await personal(resume)).toMatchObject({ok:true,data:{paused:false,version:2}});
});

test("usage totals require a matching admission area and never expose raw job identifiers",async()=>{
  const {initialLedger}=await import("../src/domain/runs");
  const {store,call}=fixture();
  const now=Date.now();
  const actors=["me","other"];
  const data={...initialLedger(),admissions:actors.map(ownerAccountId=>({callId:"internal-"+ownerAccountId,
    enqueuedAt:now,area:{kind:"personal",ownerAccountId,installationId:"site"}})),
    jobs:actors.map(id=>({callId:"internal-"+id,kind:"guardian",rootTaskId:"secret"})),
    budget:{calls:actors.map(id=>({id:"internal-"+id,status:"unknown",at:now,maxCost:55,scopes:[]}))}};
  await store.transition({area:"execution",installationId:"site"},"ledger",data,state=>({state,result:null}));
  const result=await call("global","safety.scope",{action:"status"});
  expect(result).toMatchObject({ok:true,data:{periods:{day:{calls:{total:1,guardian:1},
    cost:{reserved:55,unmeasuredCalls:1}},week:{calls:{total:1}},month:{calls:{total:1}}}}});
  expect(JSON.stringify(result)).not.toMatch(/internal-|secret|other/);
});

test("a project inbox link cannot resolve through a different project or a personal inbox",async()=>{
  try{
    const {review}=await reviewFixture("post_comment",{},false,true);
    const get={action:"get",requestId:"review1"};
    expect(await review(get)).toMatchObject({ok:false});
    expect(await review({...get,detailProjectId:"23"})).toMatchObject({ok:false});
    expect(await review({...get,detailProjectId:"22"})).toMatchObject({ok:true,data:{id:"review1"}});
    fake.read=false;
    expect(await review({...reject,detailProjectId:"22"})).toMatchObject({ok:false});
  }finally{vi.restoreAllMocks();}
});

test("personal pauses preserve unrelated project grants while a project stop invalidates its own grant",async()=>{
  const {store,call}=fixture();
  expect(await authorizeBackground(store,context,true)).toBe(true);
  for(const module of ["global","project"]){
    expect(await call(module,"safety.scope",{action:"pause",expectedVersion:0})).toMatchObject({ok:true});
    expect(!!await automaticGrant(store,"site","22")).toBe(module==="global");
    expect(await call(module,"safety.scope",{action:"resume",expectedVersion:1})).toMatchObject({ok:true});
    expect(!!await automaticGrant(store,"site","22")).toBe(module==="global");
  }
});

async function linkedReview(){
  let race:(()=>Promise<void>)|undefined;
  const {store}=fixture(async()=>{const fn=race;race=undefined;await fn?.();});
  const scope={area:"personal",installationId:"site",ownerId:"me"} as const;
  const actor={installationId:"site",accountId:"me"};
  const publish=(version:number)=>publishTeamChannels(store,scope,actor,version,[conversationAssignment("first")]);
  await publish(0);
  const view=(await channelSnapshot(store,scope,actor,async()=>true))!;
  const id=view.rooms[0]!.id;
  const send=async(text:string,quoteId?:string)=>{
    expect(await view.apply({roomId:id,scopeKey:view.scopeKey,requestId:text,
      action:{type:"send",message:{text,quoteId}}})).toMatchObject({ok:true});
  };
  const resource=chatResource((await view.live(actor,id))!);
  const messages=async()=>(await store.read<Stored>(scope,resource))!.value.messages;
  await send("Confidential parent");
  const parent=(await messages())[0]!.id;
  await send("Please review",parent);
  const messageId=(await messages())[1]!.id;
  const ref=await conversationEvidence(store,scope,actor,id,messageId);
  if(!ref) throw Error("Expected visible message");
  const {review}=await reviewFixture("post_comment",{conversationId:id},false,false,{store,ref});
  return {review,publish,send,rotateOnWrite:()=>{race=async()=>{await publish(1);};},
    raw:async()=>(await store.read<{records:{status:string}[]}>(scope,"approvals-v1"))!.value.records[0]!.status,
    change:(index:number,patch:object)=>store.transition<Stored,null>(scope,resource,
    {messages:[],requests:[]},state=>({state:{...state,messages:state.messages.map((m,i)=>i===index?{...m,...patch}:m)},result:null}))};
}

test.each([[0,{text:"Changed quote"}],[1,{text:"Changed message"}],[0,{audience:[]}],
  [1,{sendAt:Date.now()+60000}],[1,{dependencies:[{kind:"issue",id:"secret"}]}]] as const)(
  "linked approvals recheck message and quote access at index %i (%j)",async(index,patch)=>{
    try{
      const {review,change,send}=await linkedReview();
      await send("Unrelated message");
      const list=await review({action:"list"});
      expect(list).toMatchObject({ok:true,data:{total:1}});
      expect(JSON.stringify(list)).not.toContain("Confidential parent");
      await change(index,patch);
      expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:0}});
      expect(await review({action:"get",requestId:"review1"})).toMatchObject({ok:false});
      expect(await review(reject)).toMatchObject({ok:false});
    }finally{vi.restoreAllMocks();}
  });
test("a renewed directory cannot reuse an earlier conversation approval",async()=>{
  try{
    const {review,publish}=await linkedReview();
    expect(await review({action:"get",requestId:"review1"})).toMatchObject({ok:true});
    await publish(1);
    expect(await review(reject)).toMatchObject({ok:false});
    expect(await review({action:"list"})).toMatchObject({ok:true,data:{total:0}});
  }finally{vi.restoreAllMocks();}
});

test("directory revocation during the decision commit leaves the approval untouched",async()=>{
  try{
    const {review,rotateOnWrite,raw}=await linkedReview();
    rotateOnWrite();
    expect(await review(reject)).toMatchObject({ok:false});
    expect(await raw()).toBe("pending");
  }finally{vi.restoreAllMocks();}
});
test("an unchanged conversation permits confirmed feedback exactly once",async()=>{
  try{
    const {review}=await linkedReview();
    for(let i=0;i<2;i++) expect(await review(reject)).toMatchObject({ok:true,data:{status:"rejected",version:2}});
  }finally{vi.restoreAllMocks();}
});

test("project review captures only shared messages and checks the current Jira viewer",async()=>{
  const {store}=fixture();
  const scope={area:"project",installationId:"site",projectId:"22"} as const;
  const actor={installationId:"site",accountId:"me"};
  await publishTeamChannels(store,scope,{...actor,canManageProject:true},0,[conversationAssignment("shared",true)]);
  const view=(await channelSnapshot(store,scope,actor,async()=>true))!;
  const {liveApprovals}=await import("../src/forge/action-policy");
  const capture=liveApprovals(store,{...actor,cloudId:"local",moduleKey:"docket-global"}).captureConversation!;
  expect(view.rooms.map(room=>room.kind)).toEqual(["project","dm"]);
  for(const room of view.rooms){
    fake.read=true;
    expect(await view.apply({roomId:room.id,scopeKey:view.scopeKey,requestId:room.id,
      action:{type:"send",message:{text:"Check current viewer"}}})).toMatchObject({ok:true});
    const resource=chatResource((await view.live(actor,room.id))!);
    const id=(await store.read<Stored>(scope,resource))!.value.messages[0]!.id;
    const ref=await capture("22",room.id,id);
    if(room.kind==="dm") expect(ref).toBeNull();
    else expect(ref).toMatchObject({sourceId:"message:"+id,revision:expect.any(String)});
    expect(await capture("23",room.id,id)).toBeNull();
    fake.read=false;
    expect(await capture("22",room.id,id)).toBeNull();
  }
});

test("Guardian preferences preserve installation ceilings, area isolation and the closed gate",async()=>{
  const {call}=fixture();
  const send=(input:unknown,page="global")=>call(page,"guardian.preferences",input);
  const status={action:"status"};
  const site={action:"installation",mode:"alert",project:true,personal:true,
    expectedVersion:0,idempotencyKey:"site-mode",limits:{maxCostPerReview:500,maxConcurrent:1,
      timeoutMs:5000,isolateAfterFailures:3,isolateAfterAlerts:10}};
  const local={action:"area",mode:"observe",expectedVersion:0,installationVersion:1,idempotencyKey:"local-mode"};
  fake.admin=false;
  expect(await send(site)).toMatchObject({ok:false});
  expect(await send(status)).toMatchObject({ok:true,data:{effective:"off",canManageSite:false}});
  fake.admin=true;
  expect(await send(site,"project")).toMatchObject({ok:false});
  expect(await send(site)).toMatchObject({ok:true,data:{configured:"alert",effective:"off",installationVersion:1}});
  expect(await send({...local,mode:"protect"})).toMatchObject({ok:false});
  expect(await send({...local,ownerAccountId:"someone"})).toMatchObject({ok:false});
  expect(await send(local)).toMatchObject({ok:true,data:{configured:"observe",effective:"off",version:1}});
  expect(await send(local)).toMatchObject({ok:true,data:{version:1}});
  expect(await send(status,"project")).toMatchObject({ok:true,data:{configured:"alert",version:0}});
  expect(await send({...local,mode:"off",idempotencyKey:"project-off"},"project")).toMatchObject({ok:true,data:{configured:"off"}});
  expect(await send({...site,personal:false,expectedVersion:1,idempotencyKey:"lock-mode"})).toMatchObject({ok:true});
  expect(await send({...local,expectedVersion:1,idempotencyKey:"stale-mode"})).toMatchObject({ok:false});
  expect(await send(status)).toMatchObject({ok:true,data:{configured:"alert",adjustable:false}});
  fake.admin=false;
  expect(await send(status,"project")).toMatchObject({ok:false});
  expect(await send({...local,installationVersion:2,expectedVersion:1,idempotencyKey:"forbidden"})).toMatchObject({ok:false});
});

test("usage separates held amounts, verified charges and Guardian share without forecasting incomplete costs",async()=>{
  const {initialLedger}=await import("../src/domain/runs");
  const {store,call}=fixture();
  const now=Date.now();
  const area={kind:"personal",installationId:"site",ownerAccountId:"me"};
  const data={...initialLedger(),
    admissions:["a","b","c"].map(callId=>({callId,area,enqueuedAt:now})),
    jobs:["a","b","c"].map(callId=>({callId,rootTaskId:"private",kind:callId==="a"?"guardian":"model"})),
    budget:{calls:[
      {id:"a",status:"settled",at:now,maxCost:100,actualCost:55,confirmedCost:50,evidence:{currency:"USD"}},
      {id:"b",status:"unknown",at:now,maxCost:20},
      {id:"c",status:"reserved",at:now,maxCost:10}
    ]}};
  await store.transition({area:"execution",installationId:"site"},"ledger",data,state=>({state,result:null}));
  const read=()=>call("global","safety.scope",{action:"status"});
  try{
    vi.stubEnv("DOCKET_CURRENCY","USD");
    expect(await read()).toMatchObject({ok:true,data:{currency:"USD",monthEnd:null,periods:{day:{
      held:20,unresolved:1,guardian:{estimated:55,calls:1},cost:{reserved:30,estimated:55,confirmed:50}}}}});
    vi.stubEnv("DOCKET_CURRENCY","EUR");
    expect(await read()).toMatchObject({ok:true,data:{currency:"unknown",monthEnd:null}});
  }finally{vi.unstubAllEnvs();}
});

test("overview waiting details fail closed for forged scopes and revoked access", async()=>{
  const {call}=fixture();
  const request={action:"waitingOn.detail",detailProjectId:"22",requestId:"45/C1#0"};
  for(const input of [{...request,viewer:"other"},{...request,detailProjectId:"bad"},{...request,action:"correct"}]){
    expect(await call("global","workspace.call",input)).toMatchObject({ok:false});
  }
  fake.read=false;
  expect(await call("global","workspace.call",request)).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
});

test("global approval pages include authorized indexed projects only while accessible",async()=>{
  try {
    const {store,review}=await reviewFixture("post_comment",{},false,true);
    const projects={rev:1,data:["22","22"]};
    await store.transition({area:"execution",installationId:"site"},"project-automation-index-v1",projects,()=>({state:projects,result:null}));
    const query={action:"list",offset:0,limit:1};
    expect(await review(query)).toMatchObject({ok:true,data:{total:1,items:[{id:"review1",target:{projectId:"22"}}]}});
    fake.read=false;
    expect(await review(query)).toMatchObject({ok:true,data:{total:0,items:[]}});
  }finally{vi.restoreAllMocks();}
});
