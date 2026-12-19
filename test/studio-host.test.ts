import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { studioCall } from "../src/forge/studio-host";

const appContext = vi.hoisted(() => vi.fn());
const confluence = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  getAppContext:appContext,
  default:{ asUser:()=>({requestJira:request,requestConfluence:confluence}) },
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args)
}));
beforeEach(()=>{ request.mockReset(); confluence.mockReset(); appContext.mockReset(); });

test("knowledge references read current Jira evidence as the caller on each request",async()=>{
  const {revisions}=setup();
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"personal",{name,payload:{requestId:"q",...fields}});
  request.mockResolvedValue({ok:true,json:async()=>({id:"12",body:{content:[{text:"Published requirements"}]}})});
  expect(await call("knowledge.connect",{sourceType:"jira_comment",reference:"PAY-1:12",referenceMode:"Live"}))
    .toMatchObject({ok:true,data:{sourceType:"jira_comment"}});
  expect(request).toHaveBeenCalledWith("/rest/api/3/issue/PAY-1/comment/12");
  expect(await call("knowledge.search",{keywords:["Published"]})).toMatchObject({data:{totalAccessibleCount:1}});
  request.mockResolvedValue({ok:false});
  expect(await call("knowledge.search",{keywords:["Published"]})).toMatchObject({data:{totalAccessibleCount:0}});
  expect(await call("knowledge.list")).toMatchObject({data:[]});
});

const ctx = {
  accountId:"owner", cloudId:"site", installContext:"ari:cloud:jira::site/site",
  installation:{ari:{installationId:"install"}}, extension:{project:{id:"10"}}
};
const list = { name:"studio.list", payload:{ requestId:"list" } };
const save = { name:"studio.save", payload:{
  requestId:"create", idempotencyKey:"one", kind:"team", templateId:"TEAM-02", name:"Release"
}};
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql,args)=>db.prepare(sql).get(...args) as any,
    write: async (sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  return { db, revisions };
}

test("each invocation restores deterministic definitions and preserves original replay results", async()=>{
  const {revisions} = setup();
  const call = (input:unknown)=>studioCall(revisions,ctx,"personal",input);
  const created = await call(save);
  expect(created).toMatchObject({ok:true,data:{definitionId:"team-1",name:"Release",version:1}});
  expect(await call({name:"studio.save",payload:{...save.payload,kind:"agent",roleId:"PM",
    templateId:undefined,idempotencyKey:"two",name:"Manager"}})).toMatchObject({ok:true,data:{definitionId:"agent-2"}});
  const publish = {name:"studio.publish",payload:{
    requestId:"pub",idempotencyKey:"pub-1",definitionId:"team-1",expectedVersion:1
  }};
  const published = await call(publish);
  expect(published).toMatchObject({ok:true,data:{status:"Active"}});
  expect(await call(save)).toEqual(created);
  expect(await call(publish)).toEqual(published);
  expect(await call({...save,payload:{...save.payload,name:"Other"}})).toMatchObject({code:"IDEMPOTENCY_CONFLICT"});
  expect(await call(list)).toMatchObject({ok:true,data:{items:expect.arrayContaining([
    expect.objectContaining({definitionId:"team-1",status:"Active"}),
    expect.objectContaining({definitionId:"agent-2",status:"Draft"})
  ])}});
  expect(await call({name:"studio.preview",payload:{requestId:"p",definitionId:"team-1",prompt:"Check"}}))
    .toMatchObject({ok:true});
  for (const patch of [{ accountId:"other" },{installation:{ari:{installationId:"other"}}}]) {
    expect(await studioCall(revisions,{...ctx,...patch},"personal",list)).toMatchObject({data:{items:[]}});
  }
  expect(request).not.toHaveBeenCalled();
});

test("server scope, project identity and current asUser privileges govern all shared operations",async()=>{
  const {revisions} = setup();
  let admin = false, browse = true;
  request.mockImplementation(async (path:string)=>{
    expect(path).toContain("projectId=10");
    return {ok:true,json:async()=>({permissions:{
      BROWSE_PROJECTS:{havePermission:browse},ADMINISTER_PROJECTS:{havePermission:admin}
    }})};
  });
  const call = (input:unknown)=>studioCall(revisions,ctx,"shared",input);
  expect(await call(save)).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
  admin = true;
  expect(await call(save)).toMatchObject({ok:true});
  admin = false;
  expect(await call(save)).toMatchObject({ok:false});
  expect(await call(list)).toMatchObject({ok:true,data:{items:[{definitionId:"team-1"}]}});
  expect(await studioCall(revisions,ctx,"personal",list)).toMatchObject({data:{items:[]}});
  browse = false;
  expect(await call(list)).toMatchObject({ok:false});
  expect(await studioCall(revisions,{...ctx,extension:{}},"shared",list)).toMatchObject({ok:false});
});

test("deny unknown and memory-only mutations and reject credential and ownership fields", async()=>{
  const {db,revisions} = setup();
  const call = (input:unknown)=>studioCall(revisions,ctx,"personal",input);
  for (const name of ["studio.deploy","knowledge.connect","memory.propose","insights.consent","overview.get"]) {
    expect(await call({...save,name})).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
  }
  for (const patch of [{projectId:"10"},{ownerAccountId:"other"},{scopeType:"shared"},
    {goal:"Authorization: Bearer sample-secret"},{name:"api_key=not-a-real-secret"}, {token:"forbidden"}]) {
    expect(await call({...save,payload:{...save.payload,...patch}})).toMatchObject({ok:false});
  }
  expect(await studioCall(revisions,{...ctx,accountId:""},"personal",list)).toMatchObject({ok:false});
  expect(db.prepare("SELECT * FROM docket_state").all()).toEqual([]);
});

test("concurrent creates cannot allocate the same definition ID",async()=>{
  const {revisions} = setup();
  const inputs = [save, {...save,payload:{...save.payload,idempotencyKey:"two",name:"Other"}}];
  const result = await Promise.all(inputs.map(input=>studioCall(revisions,ctx,"personal",input)));
  expect(result.filter(r=>r.ok)).toHaveLength(1);
  expect(result.find(r=>!r.ok)).toMatchObject({code:"VERSION_CONFLICT"});
});

test("migrate scoped v1 events once, preserve replay receipts and allocate the next id",async()=>{
  const {revisions}=setup();
  const {createHash}=await import("node:crypto");
  const hash=(input:unknown)=>createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const {StudioResolverService}=await import("../src/forge/studio-resolvers");
  const prior=await new StudioResolverService({nowMs:()=>100}).invoke(save.name,ctx,save.payload);
  if(!prior.ok) throw Error();
  const scope={area:"personal",installationId:"install",ownerId:"owner"} as const;
  const event={name:save.name,payload:{kind:"team",templateId:"TEAM-02",name:"Release"}};
  const log=[{at:100,event,nonce:hash(["owner","one"]),digest:hash(prior.data)}];
  await revisions.transition(scope,"studio:library-events:v1",log,state=>({state,result:null}));
  const call=(input:unknown)=>studioCall(revisions,ctx,"personal",input);
  expect(await call(list)).toMatchObject({data:{items:[prior.data]}});
  expect(await revisions.read(scope,"studio:definitions-v2")).toMatchObject({value:{items:[prior.data],seq:1}});
  expect(await call(save)).toEqual(prior);
  expect(await call({...save,payload:{...save.payload,name:"Second",idempotencyKey:"next"}}))
    .toMatchObject({data:{definitionId:"team-2"}});
  expect((await revisions.read(scope,"studio:library-events:v1"))?.value).toEqual(log);
  // A late v1 writer must not silently replace a v2 library.
  await revisions.transition(scope,"studio:library-events:v1",log,state=>({state:[...state,...log],result:null}));
  expect(await call(list)).toMatchObject({ok:false});
  expect(await revisions.read(scope,"studio:definitions-v2")).toMatchObject({value:{seq:2}});
});

test("live deployments issue and revoke the owner's channels and reject forged participant grants",async()=>{
  const {revisions}=setup();
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"personal",{name,payload:{requestId:"r",...fields}});
  await studioCall(revisions,ctx,"personal",save);
  await call("studio.publish",{definitionId:"team-1",expectedVersion:1,idempotencyKey:"p"});
  const args={teamDefinitionId:"team-1",projectIds:[]};
  expect(await call("studio.deploy",{...args,humans:[]})).toMatchObject({ok:false});
  const deployed=await call("studio.deploy",args);
  expect(deployed).toMatchObject({ok:true,data:{status:"Active"}});
  if(!deployed.ok) throw Error();
  const {deploymentId,deploymentVersion}=deployed.data as any;
  const {channelSnapshot}=await import("../src/forge/channels");
  const rooms=()=>channelSnapshot(revisions,{area:"personal",ownerId:"owner",installationId:"install"},
    {installationId:"install",accountId:"owner"},async()=>true);
  expect((await rooms())!.rooms.length).toBeGreaterThan(0);
  expect(await call("studio.revoke",{deploymentId,expectedVersion:deploymentVersion})).toMatchObject({ok:true});
  expect((await rooms())!.rooms).toEqual([]);
});

test("live personal document, skill, insights and overview calls cannot supply access policy",async()=>{
  const {revisions}=setup();
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"personal",{name,payload:{requestId:"r",...fields}});
  const doc={title:"Notes",sourceType:"markdown",referenceMode:"Pinned",content:"Deployment notes"};
  expect(await call("knowledge.connect",doc)).toMatchObject({ok:true});
  expect(await call("knowledge.search",{keywords:["Deployment"]})).toMatchObject({data:{totalAccessibleCount:1}});
  expect(await call("knowledge.connect",{...doc,sourceType:"jira_issue"})).toMatchObject({ok:false});
  expect(await call("skills.preview",{skillId:"skill",inputs:{},authorized:true})).toMatchObject({ok:false});
  const skill=await call("skills.create",{name:"Read",kind:"Workflow",steps:[{id:"a",label:"Summary",type:"Output"}]});
  expect(skill).toMatchObject({ok:true});
  if (!skill.ok) throw Error();
  const skillId=(skill.data as any).skillId;
  expect(await call("skills.publish",{skillId,expectedVersion:1})).toMatchObject({ok:true});
  const result=await call("skills.preview",{skillId,inputs:{}});
  expect(result).toMatchObject({ok:true,data:{status:"completed"}});
  expect(result).not.toHaveProperty("data.ledger");
  expect(await call("overview.get")).toMatchObject({ok:true});
  expect(await call("insights.get")).toMatchObject({data:{consentActive:false}});
});

test("personal overview derives project candidates from the user and rejects incomplete listings", async()=>{
  const {revisions}=setup();
  const get=()=>studioCall(revisions,ctx,"personal",{name:"overview.get",payload:{requestId:"get"}});
  request.mockResolvedValue({ok:true,json:async()=>({isLast:false,values:[{id:"10"}]})});
  expect(await get()).toMatchObject({ok:true,data:{widgets:expect.arrayContaining([
    expect.objectContaining({id:"waiting_on",unavailable:true})])}});
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/rest/api/3/project/search"));
  request.mockImplementation(async(path:string)=>({ok:true,json:async()=>path.includes("project/search")
    ? {isLast:true,values:[{id:"20"}]} : {permissions:{BROWSE_PROJECTS:{havePermission:true}}}}));
  const result=await get();
  expect(result).toMatchObject({ok:true,data:{widgets:expect.arrayContaining([
    expect.objectContaining({id:"waiting_on",count:0})])}});
  expect(JSON.stringify(result)).not.toContain("unavailable");
  expect(request.mock.calls.some(([p])=>p.includes("projectId=20"))).toBe(true);
});

test("inconsistent final project pages never turn missing evidence into empty totals",async()=>{
  const {revisions}=setup();
  for(const page of [{total:2,values:[]},{startAt:1,values:[]},{values:[{id:"20"},{id:"20"}]},
    {values:Array.from({length:51},(_,i)=>({id:String(i+1)}))}]){
    request.mockImplementation(async(path:string)=>({ok:true,json:async()=>path.includes("project/search")
      ? {isLast:true,...page} : {permissions:{BROWSE_PROJECTS:{havePermission:true}}}}));
    const result=await studioCall(revisions,ctx,"personal",{name:"overview.get",payload:{requestId:"get"}});
    expect(result).toMatchObject({ok:true,data:{widgets:expect.arrayContaining([
      expect.objectContaining({id:"waiting_on",items:[],unavailable:true})])}});
  }
});

test("channel recovery exposes only server advice without assignments or directory contents",async()=>{
  const {liveOperation}=await import("../src/forge/studio-live");
  const safe={inSync:false,stateVersion:2,expectedChannelDirectoryVersion:2,actualChannelDirectoryVersion:3,
    revocationEpoch:1,recoveryAction:"republish_authoritative_channels",recommendedAction:"retry_interrupted_revocation",
    pendingRevocationDetected:true};
  const host={deployments:{getChannelRecoveryStatus:async()=>({...safe,missingAssignmentIds:["private"],
    authoritativeAssignments:[{id:"private"}]})}};
  expect(await liveOperation(host as never,{} as never,{} as never,"studio.channels.status",{},async()=>true))
    .toEqual(safe);
});

test("the Jira-only installation rejects Confluence before any remote read",async()=>{
  const {revisions}=setup();
  const result=await studioCall(revisions,ctx,"personal",{name:"knowledge.connect",
    payload:{requestId:"page",sourceType:"confluence",reference:"123",referenceMode:"Live"}});
  expect(result.ok).toBe(false);
  expect(confluence).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

test("Confluence references use current same-site page permissions, revision and heading evidence",async()=>{
  const {revisions}=setup();
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"personal",{name,payload:{requestId:"q",...fields}});
  const connect=(reference="123")=>call("knowledge.connect",{sourceType:"confluence",reference,referenceMode:"Live"});
  const install=(cloudId:string)=>appContext.mockReturnValue({installationAri:{installationId:"install"},
    installation:{contexts:[{cloudId,toString:()=>"ari:cloud:confluence::site/"+cloudId}]}});
  install("other");
  expect((await connect()).ok).toBe(false);
  install("site");
  expect((await connect("PAY-1")).ok).toBe(false);
  expect(confluence).not.toHaveBeenCalled();
  const page={id:"123",status:"current",title:"Release gate",version:{number:2},
    body:{storage:{representation:"storage",value:"<h2>Checks</h2><p>QA 승인</p><ac:structured-macro>Hidden</ac:structured-macro>"}}};
  const response=(data:unknown)=>({ok:true,json:async()=>data});
  confluence.mockResolvedValueOnce(response({...page,id:"999"})).mockResolvedValueOnce(response({...page,status:"draft"}))
    .mockResolvedValue(response(page));
  expect((await connect()).ok).toBe(false);
  expect((await connect()).ok).toBe(false);
  const result=await connect();
  expect(result).toMatchObject({ok:true,data:{sourceType:"confluence",title:"Release gate"}});
  expect(confluence).toHaveBeenCalledWith("/wiki/api/v2/pages/123?body-format=storage");
  const search=await call("knowledge.search",{keywords:["QA"]});
  expect(search).toMatchObject({data:{totalAccessibleCount:1}});
  expect(JSON.stringify(search)).toContain("QA 승인");
  expect(JSON.stringify(search)).toContain("Checks");
  expect(JSON.stringify(search)).not.toContain("Hidden");
  expect((await call("knowledge.connect",{sourceType:"confluence",reference:"123",referenceMode:"Pinned"})).ok).toBe(true);
  confluence.mockResolvedValue(response({...page,version:{number:3},title:"Updated gate"}));
  expect(await call("knowledge.list")).toMatchObject({data:expect.arrayContaining([
    expect.objectContaining({referenceMode:"Live",title:"Updated gate"}),
    expect.objectContaining({referenceMode:"Pinned",syncStatus:"stale"})
  ])});
  expect(await call("knowledge.search",{keywords:["QA"]})).toMatchObject({data:{totalAccessibleCount:1}});
  confluence.mockResolvedValue({ok:false});
  expect(await call("knowledge.search",{keywords:["QA"]})).toMatchObject({data:{totalAccessibleCount:0}});
  expect(await call("knowledge.list")).toMatchObject({data:[]});
  expect(request).not.toHaveBeenCalled();
});
