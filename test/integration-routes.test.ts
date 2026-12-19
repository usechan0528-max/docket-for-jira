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
      path.includes("mypermissions")?{permissions:{BROWSE_PROJECTS:{havePermission:fake.read},
        ADMINISTER_PROJECTS:{havePermission:fake.admin}}}:{id:"45",key:"PAY-42",fields:{project:{id:"22"},updated:"2026-12-19T00:00:00Z"}}})};
  }},
  route:(parts:TemplateStringsArray,...values:unknown[])=>String.raw(parts,...values)
}));
const queue=vi.hoisted(()=>({pushed:[] as unknown[]}));
vi.mock("@forge/events",()=>({Queue:class{async push(message:{body:unknown}){queue.pushed.push(message.body);}}}));
const context={cloudId:"local",accountId:"me",installContext:"ari:cloud:jira::site/local",
  installation:{ari:{installationId:"site"}},extension:{project:{id:"22"},issue:{id:"45"}}};
function fixture() {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)});
  fake.admin=true;fake.read=true;
  return {store,call:(module:string,route:string,input:unknown,ctx:unknown=context)=>
    interactive(store,"docket-"+module,ctx,route,input)};
}
test("inbox permits only scoped read filters and detail, never decisions or client scopes",async()=>{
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
  for(const action of ["confirm","convertConfirm","requestApproval","reconcile","get"])
    expect(await act({action,actionId})).toMatchObject({ok:false,code:"DISABLED"});
  fake.read=false;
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
