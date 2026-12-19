import {DatabaseSync} from "node:sqlite";
import {expect,test,vi} from "vitest";
import {liveApprovals} from "../src/forge/action-policy";
import {ApprovalStore} from "../src/forge/approval-store";
import {collectEvidence} from "../src/forge/evidence";
import {forgeTargetVersion} from "../src/forge/hosts/jira-write-forge";
import {approvalsHost} from "../src/forge/hosts/approvals";
import {RevisionStore} from "../src/forge/storage";

const request=vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:()=>({requestJira:request})},
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args)
}));

const scope={installationId:"site",projectId:"22"};
const date="2026-11-20T12:00:00Z";
const author={accountId:"owner"};
const issue={id:"31",key:"TEST-1",fields:{project:{id:"22"},created:date,updated:date,creator:author,
  status:{name:"Open",statusCategory:{key:"new"}},labels:[],description:null}};
const body=(text:string)=>({type:"doc",version:1,content:[{type:"paragraph",content:[{type:"text",text}]}]});
const comment={id:"41",author,created:date,updated:date,body:body("Approved for release.")};
const page=(rows:unknown[])=>({startAt:0,total:rows.length,comments:rows});
const ok=(value:unknown)=>({ok:true,status:200,json:async()=>value});
const status=(code:number)=>({ok:false,status:code,json:async()=>({})});
const caller={...scope,cloudId:"cloud",accountId:"owner",moduleKey:"docket-project"};

async function evidence() {
  const snapshot=await collectEvidence({projectId:"22",issueId:"31"},
    {issue:async()=>issue,comments:async()=>page([comment])});
  if(!snapshot.ok) throw Error("Invalid fixture");
  return snapshot.sources;
}
/** Serves the issue and one comment page; `comments` decides what the comment read returns. */
function jira(comments:()=>unknown) {
  request.mockReset().mockImplementation(async(path:string)=>
    path.includes("/comment?") ? comments() : ok(issue));
}
function check() {
  return liveApprovals({} as RevisionStore,caller).access(caller,{...scope,area:"project"}).revalidate!;
}

test("an interactive 401 on approval evidence is unknown, never a confirmed denial",async()=>{
  const input={links:{},target:{issueKey:"TEST-1",projectId:"22"},evidence:await evidence()} as never;
  jira(()=>status(401));
  await expect(check()(input,"read")).rejects.toThrow("RESULT_UNKNOWN");
  for(const code of [403,404]) {
    jira(()=>status(code));
    expect(await check()(input,"read")).toBe(false);
  }
  // A 401 on the issue read itself is just as indeterminate.
  request.mockReset().mockResolvedValue(status(401));
  await expect(check()(input,"read")).rejects.toThrow("RESULT_UNKNOWN");
});

test("restricting evidence hides the approval; editing it keeps it readable but blocks decisions",async()=>{
  const sources=await evidence();
  const base={links:{},requesterId:"owner",target:{issueKey:"TEST-1",projectId:"22",sourceVersion:date},evidence:sources,
    history:[{kind:"created"}],executor:{kind:"user",userId:"owner"},visibility:"project",status:"pending"};
  // Same author, same comment revision: only the visibility changes.
  jira(()=>ok(page([{...comment,visibility:{type:"role",value:"Administrators"}}])));
  expect(await check()(base as never,"read")).toBe(false);
  // Same comment id, new content: a version conflict, kept apart from a restriction.
  jira(()=>ok(page([{...comment,updated:"2026-11-21T09:00:00Z",body:body("Not approved yet.")}])));
  expect(await check()(base as never,"read")).toBe(true);
  expect(await check()(base as never,"write")).toBe(false);
  // An approver cannot decide it, so it leaves their view and their awaiting count.
  expect(await check()({...base,requesterId:"mina"} as never,"read")).toBe(false);
  // The requester can still withdraw a request whose evidence was edited.
  expect(await check()({...base,status:"cancelled"} as never,"write")).toBe(true);
  // A deleted comment is gone, not edited.
  jira(()=>ok(page([])));
  expect(await check()(base as never,"read")).toBe(false);
});

test("forgeTargetVersion separates 401 and outages from confirmed denial",async()=>{
  for(const code of [401,429,500]) {
    request.mockReset().mockResolvedValue(status(code));
    await expect(forgeTargetVersion({projectId:"22",issueKey:"TEST-1"})).rejects.toThrow("RESULT_UNKNOWN");
  }
  for(const code of [403,404]) {
    request.mockReset().mockResolvedValue(status(code));
    expect(await forgeTargetVersion({projectId:"22",issueKey:"TEST-1"})).toBeNull();
  }
});

function sqlStore() {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  return new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
}

test("an unknown evidence check fails the whole list instead of shrinking the count",async()=>{
  const revisions=sqlStore();
  let mode:"ok"|"unknown"|"denied"="ok";
  const access={accountId:"mina",current:()=>true,revalidate:async(record:{id:string})=>{
    if(record.id==="a2" && mode==="unknown") throw Error("RESULT_UNKNOWN");
    return !(record.id==="a2" && mode==="denied");
  }};
  const store=new ApprovalStore(revisions,{area:"project",...scope},access as never);
  const {approvalHandlers}=await import("../src/domain/approvals");
  let id=0;
  const ports={store,clock:{now:()=>123},ids:{next:()=>"a"+(++id)},targets:{currentVersion:async()=>"1"},
    permissions:{canViewTarget:async()=>"granted",jiraPermission:async()=>"granted",isEligibleApprover:async()=>true},
    policy:{load:async()=>({policy:{layers:[],rules:[],limits:{maxJiraWritesPerWindow:20,maxNotificationsPerWindow:30}},
      usage:{jiraWritesInWindow:0,notificationsInWindow:0,ruleRuns:{}}})}} as never;
  const api=approvalHandlers(ports);
  for(const key of ["one","two"]) expect((await api.create({installationId:"site",accountId:"mina",agentId:"pm"},{
    action:"post_comment",target:{projectId:"22",issueKey:"TEST-1"},before:{comment:null},
    after:{comment:"Please confirm "+key},reason:"Clarify",visibility:"project",risk:"medium",idempotencyKey:key
  } as never)).ok).toBe(true);
  expect(await store.list("site")).toHaveLength(2);
  mode="denied";
  expect((await store.list("site")).map(r=>r.id)).toEqual(["a1"]);
  mode="unknown";
  await expect(store.list("site")).rejects.toThrow("RESULT_UNKNOWN");
  await expect(store.read("site","a1")).resolves.toMatchObject({id:"a1"});
  await expect(store.read("site","a2")).rejects.toThrow("RESULT_UNKNOWN");
  const host=await approvalsHost({revisions,ports,access:()=>access} as never,{...caller,accountId:"mina"},{action:"list"});
  expect(host).toMatchObject({ok:false,code:"RESULT_UNKNOWN"});
});

test("recovery distinguishes a temporary outage from lost access",async()=>{
  const {forgeJiraGateway}=await import("../src/forge/hosts/jira-write-forge");
  const actor={installationId:"site",accountId:"owner"};
  const client=forgeJiraGateway(actor).asUser(actor)!;
  const target={type:"issue" as const,issueId:"31"};
  for(const code of [401,429,503]){
    request.mockResolvedValueOnce(status(code));
    await expect(client.readTarget(target)).rejects.toThrow("RESULT_UNKNOWN");
  }
  request.mockResolvedValueOnce(status(403));
  expect(await client.readTarget(target)).toBeNull();
});

test("create metadata excludes protected fields and encodes typed values",async()=>{
  const {forgeCreateMeta,createFields}=await import("../src/forge/hosts/jira-write-forge");
  request.mockResolvedValueOnce(ok({fields:["reporter","security","customfield_1","customfield_2","labels"]
    .map((key,i)=>({key,name:key,schema:{type:["user","security","user","option","array"][i],items:"string"}}))}));
  const meta=await forgeCreateMeta.fields({installationId:"site",accountId:"owner",actor:"user"},"22","10100");
  expect(meta?.map(f=>f.id)).toEqual(["customfield_1","customfield_2","labels"]);
  expect(createFields("22","10100",{customfield_1:"actor",customfield_2:"42",labels:"one, two"},meta!))
    .toMatchObject({customfield_1:{accountId:"actor"},customfield_2:{id:"42"},labels:["one","two"]});
});

test("an approval without separate references still needs the live versioned target",async()=>{
  const record={links:{},requesterId:"other",target:{projectId:"22",issueKey:"TEST-1",sourceVersion:date},evidence:[]};
  request.mockReset().mockResolvedValueOnce(status(403)).mockResolvedValueOnce(status(503))
    .mockResolvedValueOnce(ok({...issue,fields:{...issue.fields,updated:"later"}})).mockResolvedValueOnce(ok(issue));
  expect(await check()(record as never,"read")).toBe(false);
  await expect(check()(record as never,"read")).rejects.toThrow("RESULT_UNKNOWN");
  expect(await check()(record as never,"read")).toBe(false);
  expect(await check()(record as never,"read")).toBe(true);
});
