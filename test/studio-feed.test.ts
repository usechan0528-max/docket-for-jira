import { initialReports, routeReport, type ReportPolicy } from "../src/domain/reports.js";
import { liveOperation } from "../src/forge/studio-live.js";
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

test("live evidence is namespaced, includes approvals and fails closed on revocation", async()=>{
  let valid=true;
  const overview={
    waitingOn:[{requestId:"W",issueKey:"issue:10",route:"/waiting"}],
    approvals:[{approvalId:"A",issueKey:"approval:1",route:"/approvals"}],
    risks:[{riskId:"R",issueKey:"issue:99",severity:"high"}]
  };
  const host=new TrackCPersistentHost(createSqliteRevisions(),{ports:{
    taskSnapshot:async()=>({tasks:[],samples:[],fingerprint:"task"}),
    evidenceSnapshot:async()=>({complete:valid,fingerprint:"fp",resourceIds:["issue:10","approval:1"],overview})
  }});
  const {scope,actor}=(await host.resolveCaller(minaCtx,"personal"))!;
  if(scope.scopeType!=="personal") throw Error("Expected personal scope");
  expect((await host.getInsightsAndCoach(actor,scope)).evidenceSummary).toBeUndefined();
  await host.workspaceData.setConsent(scope,true);
  const view=await host.getLiveOverview(actor,scope);
  expect(view.widgets.find(w=>w.id==="waiting_on")?.count).toBe(1);
  expect(view.widgets.find(w=>w.id==="approval_inbox")?.count).toBe(1);
  expect(JSON.stringify(view)).not.toContain("issue:99");
  expect((await host.getInsightsAndCoach(actor,scope)).evidenceSummary).toEqual({waiting:1,approvals:1,risks:0});
  valid=false;
  expect((await host.getInsightsAndCoach(actor,scope)).evidenceSummary).toBeNull();
  const revoked=await host.getLiveOverview(actor,scope);
  expect(JSON.stringify(revoked)).not.toContain("issue:10");
  for(const id of ["waiting_on","approval_inbox","top_risks","work_status"])
    expect(revoked.widgets.find(w=>w.id===id)).toMatchObject({unavailable:true,items:[]});
});

test("C-002 recheck both projects before daily drafts, cross-project search and model preparation", async () => {
  const revisions = createSqliteRevisions();
  const day = 86_400_000;
  let now = day - 1;
  let complete = true;
  const visible = new Set(["PAY-1", "DOC-2", "OTHER-3"]);
  const rows = [["10","PAY-1","ALPHA"],["20","DOC-2","BETA"],["30","OTHER-3","GAMMA"]]
    .map(([projectId, issueId, requestId]) => ({
      projectId, issueId, requestId, bucket:"none" as const, kind:"answer" as const,
      risks:[], dueDate:null, route:"/project/" + projectId + "/waiting/" + requestId
    }));
  const host = new TrackCPersistentHost(revisions, { nowMs:()=>now, ports:{
    evidenceSnapshot: async () => ({
      complete, fingerprint:"live", resourceIds:Array.from(visible, id=>"issue:"+id),
      overview:{waitingOn:[],approvals:[],risks:[]}, waitingOnMe:[], waitingOnOthers:rows
    })
  }});
  const {scope,actor} = (await host.resolveCaller(minaCtx,"personal"))!;
  const draft = await host.saveDefinition(scope,{kind:"team",roleOrTemplateId:"release-review-preset",name:"Release",goal:"Check readiness"});
  const team = await host.publishDefinition(scope,draft.definitionId,draft.version);
  const record = await host.deployments.deploy(actor,scope,team as TeamDefinition,{
    overrides:{projectIds:["10","20"]},activeSchedules:["daily"]
  });
  const {deploymentId} = record.deployment;
  const context = {teamId:record.assignmentId,rootTaskId:"report",deadline:day*2};
  const policy: ReportPolicy = {...context,actor:actor.accountId,owner:actor.accountId,now,
    enabled:true,allowDraft:true,budgetAvailable:true,permitted:()=>true,offsetMinutes:0};
  const search = (query:string) => host.searchTeamRequests(actor,deploymentId,query);
  const first = await search("");
  expect(first.count).toBe(2);
  let state = initialReports();
  for (const item of first.items) {
    state = routeReport(state,{...context,taskId:"report",incidentId:item.requestId,version:1,
      path:[],severity:"Low",sourceRefs:[item.requestId]},policy).state;
  }
  expect(state.pending).toHaveLength(2);
  now = day;
  visible.delete("PAY-1");
  const result = await host.flushTeamReport(actor,deploymentId,"daily",state,policy);
  expect(result.plans).toHaveLength(1);
  expect(result.plans[0].sourceRefs).toEqual(["BETA"]);
  const input = () => host.teamReportInput(actor,deploymentId,"daily",result.plans[0],policy);
  expect(await input()).toEqual([{requestId:"BETA",issueId:"DOC-2",kind:"answer",bucket:"none"}]);
  expect(await search("alpha")).toEqual({items:[],count:0});
  const all = await liveOperation(host,scope,actor,"studio.requests.search",{deploymentId,query:""},async()=>true);
  expect(all).toMatchObject({items:[{requestId:"BETA"}],count:1});
  expect(JSON.stringify([all,result.plans])).not.toMatch(/ALPHA|PAY-1|GAMMA/);
  await expect(host.flushTeamReport(actor,deploymentId,"unknown",state,policy)).rejects.toThrow();
  await expect(host.flushTeamReport(actor,deploymentId,"daily",state,{...policy,enabled:false})).rejects.toThrow();
  expect((await host.flushTeamReport(actor,deploymentId,"daily",state,{...policy,budgetAvailable:false})).plans).toHaveLength(0);
  visible.clear();
  await expect(input()).rejects.toThrow();
  complete=false;
  await expect(search("")).rejects.toThrow();
});
