import {afterAll,expect,test,vi} from "vitest";
import {global as personal,project} from "../src/index";
import {reportsDue,reportRuntime} from "../src/workflow";
import {revisions} from "../src/forge/database";
import {liveApprovals} from "../src/forge/action-policy";
import {approvalPortsFor} from "../src/forge/hosts/approvals";
import {approvalHandlers} from "../src/domain/approvals";

vi.mock("../src/forge/database",async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {RevisionStore,schema}=await import("../src/forge/storage");
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  return {revisions:new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as never,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  })};
});
const access=vi.hoisted(()=>{
  const state={allowed:true,now:Date.parse("2026-12-19T12:03:00Z")};
  vi.spyOn(Date,"now").mockImplementation(()=>state.now);
  return state;
});
afterAll(()=>vi.restoreAllMocks());
vi.mock("@forge/api",()=>({
  getAppContext:()=>({installationAri:{installationId:"site"}}),
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args),
  default:{asUser:(account?:string)=>({requestJira:async(path:string)=>{
    if(account && (account!=="owner" || !access.allowed)) return {ok:false,status:403};
    if(path.includes("mypermissions")) return {ok:true,json:async()=>({permissions:{BROWSE_PROJECTS:{havePermission:true}}})};
    if(path.startsWith("/rest/api/3/issue/TEST-1?")) return {ok:true,json:async()=>({id:"31",fields:{project:{id:"22"},updated:"v1"}})};
    throw Error("Unexpected Jira request");
  }})}
}));

test.each(["project","global"])("the %s resolver delivers one withdrawal to the verified owner",async surface=>{
  access.allowed=true;
  const owner={installationId:"site",accountId:"owner"};
  const caller={...owner,cloudId:"cloud",projectId:"22",moduleKey:"docket-project"};
  const scope={kind:"project" as const,projectId:"22"};
  const api=approvalHandlers(approvalPortsFor(liveApprovals(revisions,caller),caller,scope));
  const created=await api.create(owner,{action:"save_memory",visibility:"project",risk:"medium",
    target:{projectId:"22",issueKey:"TEST-1"},before:{},after:{memory:"Private draft content"},
    reason:"Private reason",idempotencyKey:"setup-"+surface});
  expect(created.ok).toBe(true);
  if(!created.ok) throw Error(created.code);
  const {id,version}=created.value;
  const invoke=surface==="project"?project:personal;
  const runtime={installation:{ari:{installationId:"site"}},installContext:"ari:cloud:jira::site/cloud",principal:{accountId:"owner"}};
  const payload={action:"cancel",requestId:id,expectedVersion:version,confirmed:true,idempotencyKey:"cancel-"+surface,
    ...(surface==="global"?{detailProjectId:"22"}:{})};
  const emit=vi.spyOn(reportRuntime,"emit");
  const cancel=()=>invoke({call:{functionKey:"approval.call",payload},context:{cloudId:"cloud",
    extension:surface==="project"?{project:{id:"22",key:"TEST"}}:{}}},runtime);
  for(let i=0;i<2;i++) expect(await cancel()).toMatchObject({ok:true,data:{status:"cancelled"}});
  expect(emit).toHaveBeenCalledTimes(1);
  const result=await emit.mock.results[0].value;
  expect(result).toMatchObject({outcome:"held",reason:"batched"});
  emit.mockRestore();
  access.now=result.deliverAt;
  await reportsDue("site");
  await reportsDue("site");
  const mine=(await reportRuntime.inbox(owner)).filter(r=>r.incidentId==="approval:"+id);
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({eventType:"approval_withdrawn",ownerAccountId:"owner",sourceRefs:["issue:TEST-1"]});
  expect(JSON.stringify(mine)).not.toContain("Private");
  expect(await reportRuntime.inbox({...owner,accountId:"other"})).toEqual([]);
  access.allowed=false;
  expect(await reportRuntime.inbox(owner)).toEqual([]);
});
