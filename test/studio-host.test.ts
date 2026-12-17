import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { studioCall } from "../src/forge/studio-host";

const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default:{ asUser:()=>({requestJira:request}) },
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args)
}));
beforeEach(()=>{ request.mockReset(); });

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
