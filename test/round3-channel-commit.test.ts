import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi, onTestFinished } from "vitest";
import {channelSnapshot} from "../src/forge/channels";
import { RevisionStore, scopeKey } from "../src/forge/storage";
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

const save = { name:"studio.save", payload:{
  requestId:"create", idempotencyKey:"one", kind:"team", templateId:"TEAM-02", name:"Release"
}};
function setup() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(()=>db.close());
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql,args)=>db.prepare(sql).get(...args) as any,
    write: async (sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  return { db, revisions };
}

const scope={area:"personal",ownerId:"owner",installationId:"install"} as const;
async function fixture() {
  const {db,revisions}=setup();
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"personal",{name,payload:{requestId:"r",...fields}});
  await studioCall(revisions,ctx,"personal",save);
  await call("studio.publish",{definitionId:"team-1",expectedVersion:1,idempotencyKey:"p"});
  const deploy=(projectIds:string[]=[])=>call("studio.deploy",{teamDefinitionId:"team-1",projectIds});
  const rooms=()=>channelSnapshot(revisions,scope,{installationId:"install",accountId:"owner"},async()=>true);
  const interrupt=()=>db.exec(`CREATE TRIGGER outage BEFORE UPDATE ON docket_state
    WHEN OLD.record_key='${scopeKey(scope,"studio:deployments:v1")}'
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  return {call, deploy, rooms, interrupt, db, revisions};
}

test("an interrupted first activation grants no channel; a fresh server request repairs it",async()=>{
  const {deploy,rooms,interrupt,db,revisions}=await fixture();
  interrupt();
  expect(await deploy()).toMatchObject({ok:false});
  expect((await revisions.read(scope,"messenger:deployments"))?.version).toBe(1);
  expect(await rooms()).toBeNull();
  db.exec("DROP TRIGGER outage");
  expect(await deploy()).toMatchObject({ok:true});
  expect((await rooms())?.rooms.length).toBeGreaterThan(0);
  expect((await revisions.read(scope,"messenger:deployments"))?.version).toBe(2);
});

test("interrupted revocation fences previous snapshots and supports a retry",async()=>{
  const {deploy,rooms,interrupt,db,call}=await fixture();
  const result=await deploy();
  if(!result.ok) throw Error();
  const {deploymentId,deploymentVersion}=result.data as any;
  const revoke=()=>call("studio.revoke",{deploymentId,expectedVersion:deploymentVersion});
  const snapshot=(await rooms())!;
  interrupt();
  expect(await revoke()).toMatchObject({ok:false});
  expect(await rooms()).toBeNull();
  expect((await snapshot.apply({roomId:snapshot.rooms[0]!.id,scopeKey:snapshot.scopeKey,
    requestId:"late",action:{type:"send",message:{text:"Not authorized"}}})).ok).toBe(false);
  db.exec("DROP TRIGGER outage");
  expect(await revoke()).toMatchObject({ok:true});
  expect((await rooms())?.rooms).toEqual([]);
});

test("a revoked project grant cannot finalize a pending personal deployment",async()=>{
  const {deploy,rooms,revisions}=await fixture();
  request.mockImplementation(async()=>{
    const published=await revisions.read(scope,"messenger:deployments");
    return {ok:true,json:async()=>({permissions:{BROWSE_PROJECTS:{havePermission:!published}}})};
  });
  expect(await deploy(["10"])).toMatchObject({ok:false});
  expect(await rooms()).toBeNull();
  request.mockResolvedValue({ok:true,json:async()=>({permissions:{BROWSE_PROJECTS:{havePermission:true}}})});
  expect(await deploy(["10"])).toMatchObject({ok:true});
  expect((await rooms())?.rooms.length).toBeGreaterThan(0);
});

test("simultaneous updates cannot grant the abandoned writer's channels",async()=>{
  const {deploy,rooms,revisions}=await fixture();
  const result=await Promise.all([deploy(),deploy()]);
  expect(result.filter(r=>r.ok)).toHaveLength(1);
  const state=await revisions.read<{channelDirectoryVersion:number}>(scope,"studio:deployments:v1");
  expect(state?.value.channelDirectoryVersion).toBe((await revisions.read(scope,"messenger:deployments"))?.version);
  expect((await rooms())?.rooms.length).toBeGreaterThan(0);
});

test("a legacy directory orphaned before the first Studio insert stays inaccessible until replaced",async()=>{
  const {deploy,rooms,db}=await fixture();
  expect(await deploy()).toMatchObject({ok:true});
  db.prepare("DELETE FROM docket_state WHERE record_key=?").run(scopeKey(scope,"studio:deployments:v1"));
  expect(await rooms()).toBeNull();
  expect(await deploy()).toMatchObject({ok:true});
  expect((await rooms())?.rooms.length).toBeGreaterThan(0);
});

test("explicit recovery advances the abandoned SQL version exactly once and never restores a revoked deployment",async()=>{
  const {call,deploy,db,interrupt,rooms}=await fixture();
  const first=await deploy();
  if(!first.ok) throw Error();
  const {deploymentId,deploymentVersion}=first.data as any;
  expect(await call("studio.revoke",{deploymentId,expectedVersion:deploymentVersion})).toMatchObject({ok:true});
  interrupt();
  expect(await deploy()).toMatchObject({ok:false});
  db.exec("DROP TRIGGER outage");
  expect(await call("studio.channels.status")).toMatchObject({ok:true,data:{inSync:false,actualChannelDirectoryVersion:3}});
  for(let i=0;i<2;i++) expect(await call("studio.channels.reconcile")).toMatchObject({
    ok:true,data:{inSync:true,actualChannelDirectoryVersion:4,expectedChannelDirectoryVersion:4}
  });
  expect((await rooms())?.rooms).toEqual([]);
});

test("only project admins can set explicit participant grants for the current deployment",async()=>{
  const {revisions}=setup();
  const admin=(allow:boolean)=>request.mockResolvedValue({ok:true,json:async()=>({permissions:{
    BROWSE_PROJECTS:{havePermission:true},ADMINISTER_PROJECTS:{havePermission:allow}}})});
  admin(true);
  const call=(name:string,fields={})=>studioCall(revisions,ctx,"shared",{name,payload:{requestId:"r",...fields}});
  await studioCall(revisions,ctx,"shared",save);
  await call("studio.publish",{definitionId:"team-1",expectedVersion:1,idempotencyKey:"p"});
  const deployed=await call("studio.deploy",{teamDefinitionId:"team-1",projectIds:["10"]});
  if(!deployed.ok) throw Error("deploy failed");
  const {deploymentId,deploymentVersion}=deployed.data as any;
  const args={deploymentId,expectedVersion:deploymentVersion,humans:[{id:"owner",name:"Owner",canSend:true,canPin:false}]};
  const list=()=>call("studio.participants.list",{deploymentId,expectedVersion:deploymentVersion});
  expect(await list()).toMatchObject({ok:true,data:[{id:"owner"}]});
  admin(false);
  expect(await list()).toMatchObject({ok:false});
  expect(await call("studio.participants",args)).toMatchObject({ok:false});
  admin(true);
  expect(await call("studio.participants",args)).toMatchObject({ok:true});
  expect(await call("studio.participants",args)).toMatchObject({ok:false});
});

test("citation checks ignore client authority and return no quotes for revoked documents",async()=>{
  const {call}=await fixture();
  const doc=await call("knowledge.connect",{title:"Q",content:"test quote",sourceType:"txt",referenceMode:"Live"});
  if(!doc.ok) throw Error("document failed");
  const {sourceId}=doc.data as any;
  const citations=[{sourceId,citedRevision:"previous"}];
  expect(await call("knowledge.verifyCitations",{citations})).toMatchObject({ok:true,data:{staleCount:1}});
  await call("knowledge.disconnect",{sourceId,revoke:true});
  expect(await call("knowledge.verifyCitations",{citations})).toMatchObject({ok:true,data:{items:[{quote:null}]}});
  expect(await call("knowledge.verifyCitations",{citations,hasSourceAccess:true})).toMatchObject({ok:false});
});

test("channel recovery cannot republish a personal deployment after linked project access is lost",async()=>{
  const {deploy,call,interrupt,db,rooms}=await fixture();
  const allow=(granted:boolean)=>request.mockResolvedValue({ok:true,json:async()=>({
    permissions:{BROWSE_PROJECTS:{havePermission:granted}}})});
  allow(true);
  expect(await deploy(["10"])).toMatchObject({ok:true});
  interrupt();
  expect(await deploy(["10"])).toMatchObject({ok:false});
  db.exec("DROP TRIGGER outage");
  allow(false);
  expect(await call("studio.channels.reconcile")).toMatchObject({ok:false});
  expect(await rooms()).toBeNull();
});
