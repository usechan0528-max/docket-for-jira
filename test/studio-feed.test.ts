import * as taskFeed from "../src/forge/hosts/task-feed.js";
import { DatabaseSync } from "node:sqlite";
import { vi, expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage.js";
import { studioFeedPorts, studioTeamDirectory } from "../src/forge/studio-feed.js";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace.js";
import { TrackCPersistentHost } from "../src/forge/track-c-host.js";
import type { TeamDefinition } from "../src/domain/library/types.js";

function createSqliteRevisions() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const minaCtx = {
  accountId: "acc-mina",
  cloudId: "site-1",
  installContext: "ari:cloud:jira::site/site-1",
  installation: { ari: { installationId: "inst-1" } }
};


test("task visibility requires a positive resource grant",async()=>{
  const host=new TrackCPersistentHost(createSqliteRevisions(),{ports:{
    loadPersonalTasks:async()=>[{id:"hidden",ownerId:"acc-mina",installationId:"inst-1",title:"Secret",status:"open"} as never]
  }});
  const {scope,actor}=(await host.resolveCaller(minaCtx,"personal"))!;
  const view=await host.getLiveOverview(actor,scope);
  expect(JSON.stringify(view)).not.toContain("Secret");
  await expect(host.getLiveOverview({...actor,installationId:"another"},scope)).rejects.toThrow();
});

test("Studio reads only currently shared tasks and drops analytics on revoke",async()=>{
  const revisions=createSqliteRevisions();
  const now=Date.parse("2026-12-19T01:00:00Z");
  const host=new TrackCPersistentHost(revisions,{ports:studioFeedPorts(revisions,minaCtx),nowMs:()=>now});
  const {scope,actor}=(await host.resolveCaller(minaCtx,"personal"))!;
  if(scope.scopeType!=="personal") throw Error("Expected personal");
  const draft=await host.saveDefinition(scope,{kind:"team",roleOrTemplateId:"release-review-preset",name:"Release",goal:"Check readiness"});
  const team=await host.publishDefinition(scope,draft.definitionId,draft.version);
  const deployed=await host.deployments.deploy(actor,scope,team as TeamDefinition,{overrides:{projectIds:[]}});
  const directory=studioTeamDirectory(revisions,actor);
  expect(await directory.personalTeams(actor.installationId,"other")).toEqual([]);
  const caller={...actor,cloudId:minaCtx.cloudId,moduleKey:"docket-global"};
  const deps:WorkspaceHostDeps={revisions,directory,clock:{now:()=>new Date(now).toISOString()},
    runs:{async stopTask(){}},jira:()=>({async workItems(){return {items:[],complete:true}},async canRead(){return false}}),
    requests:{async requestsFor(){return []}}};
  let seq=0;
  const call=async (payload:object)=>{
    const out=await workspaceHost(deps,caller,{...payload,idempotencyKey:"task-test-"+(++seq)});
    expect(out).toMatchObject({ok:true});
    return (out as {data:{id:string;version:number}}).data;
  };
  const created=await call({action:"create",input:{title:"Release data",notes:"secret"}});
  const share=async(version:number)=>call({action:"setAccess",expectedVersion:version,
    input:{taskId:created.id,mode:"teams",teamIds:[deployed.assignmentId]}});
  const shared=await share(created.version);
  const count=async()=> (await host.getLiveOverview(actor,scope)).widgets.find(w=>w.id==="my_day")?.count;
  const state=async()=>host.getInsightsAndCoach(actor,scope);
  expect(await count()).toBe(1);
  expect((await state()).insights.status).toBe("consent_required");
  await host.workspaceData.setConsent(scope,true);
  expect((await state()).insights.metrics?.currentPeriod.createdCount).toBe(1);
  expect(JSON.stringify(await state())).not.toContain("secret");
  const revoked=await call({action:"setAccess",expectedVersion:shared.version,input:{taskId:created.id,mode:"none"}});
  expect(await count()).toBe(0);
  expect((await state()).insights.metrics?.currentPeriod.createdCount).toBe(0);
  await share(revoked.version);
  await host.deployments.revokeDeployment(actor,scope,deployed.deployment.deploymentId,deployed.deployment.deploymentVersion);
  expect(await count()).toBe(0);
  await host.workspaceData.setConsent(scope,false);
  await expect(host.exportCoachReport(actor,scope,"csv")).rejects.toThrow();
});

test("the adapter follows cursors and rejects a grant change between pages",async()=>{
  const actor={accountId:"acc-mina",installationId:"inst-1"};
  const snapshot=studioFeedPorts(createSqliteRevisions(),minaCtx).taskSnapshot!;
  const fake=vi.spyOn(taskFeed,"personalTaskFeed");
  const page=(id:string,nextCursor:string|null,fingerprint="version")=>({
    ok:true as const,data:{fingerprint,asOf:"2026-12-18T00:00:00Z",nextCursor,
      counts:{tasks:2,open:2,done:0,timeEntries:0,trackedMinutes:0},
      items:[{taskId:id,title:id,status:"open" as const,createdAt:"2026-12-18T00:00:00Z",
        updatedAt:"2026-12-18T00:00:00Z",accessVersion:1,version:1,planned:false,dueDate:null,dueTime:null,
        timeEntries:[],description:"Private",notes:"Private",tags:[],checklist:[],recurrence:null,
        priority:null,startDate:null,estimateMinutes:null,trackedMinutes:0}]}
  });
  try {
    fake.mockResolvedValueOnce(page("A","next")).mockResolvedValueOnce(page("B",null));
    const result=await snapshot(actor);
    expect(result.tasks.map(t=>t.id)).toEqual(["A","B"]);
    expect(fake.mock.calls[1]?.[2]).toMatchObject({cursor:"next",requireActiveGrant:true});
    expect(JSON.stringify(result)).not.toContain("Private");
    fake.mockResolvedValueOnce(page("A","next")).mockResolvedValueOnce(page("B",null,"revoked"));
    await expect(snapshot(actor)).rejects.toThrow();
    await expect(snapshot({...actor,accountId:"other"})).rejects.toThrow();
  } finally { fake.mockRestore(); }
});

test("a revoked fingerprint cannot return a stale overview or coach report",async()=>{
  const revisions=createSqliteRevisions();
  let key=0;
  const host=new TrackCPersistentHost(revisions,{ports:{
    taskSnapshot:async()=>({fingerprint:String(key++),tasks:[],samples:[]})
  }});
  const {scope,actor}=(await host.resolveCaller(minaCtx,"personal"))!;
  if(scope.scopeType!=="personal") throw Error();
  await host.workspaceData.setConsent(scope,true);
  await expect(host.getLiveOverview(actor,scope)).rejects.toThrow();
  await expect(host.getInsightsAndCoach(actor,scope)).rejects.toThrow();
  await expect(host.exportCoachReport(actor,scope,"markdown")).rejects.toThrow();
  expect(await host.workspaceData.getCachedInsights(scope)).toBeNull();
});
