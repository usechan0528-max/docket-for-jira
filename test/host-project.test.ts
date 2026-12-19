import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore, scopeKey } from "../src/forge/storage";
import { workspaceHost } from "../src/forge/hosts/workspace";
import { projectWorkSource, projectHost, PROJECT_RESOURCES, type ProjectHostDeps } from "../src/forge/hosts/project";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
import type { Caller } from "../src/forge/hosts/common";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import { at, C1, C2, C3, C4, C5, C6, ALEX, JIN, MINA, SCRIPT, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";
const OPS = "151";
const Q2 = `${PAY}/C1#1`;
const Q3 = `${PAY}/C1#2`;

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeProjectJira(PROJECT);
  jira.add(PAY, { category: "done", sources: [C1, C2, C3] }).add(OPS, { sources: [C4] });
  const model = scriptedModel(SCRIPT);
  const clock = fakeClock(at("10:00"));
  const permissionCalls: string[] = [];
  const admins = new Set([MINA]);
  const revoked = new Set<string>();
  const writes: string[] = [];
  const reader = {
    listIssues: (p: string, c: string | null) => jira.listIssues(p, c),
    getIssue: (id: string) => jira.getIssue(id),
    // Present only to prove nothing ever calls a write path.
    addComment: () => { writes.push("comment"); }, transition: () => { writes.push("transition"); }
  };
  const host: ProjectHostDeps = {
    revisions, interpreter: model, budget: fakeBudget(), clock: clock.now, jira: () => reader,
    permissions: {
      project: async account => { permissionCalls.push("project:" + account); return { browse: true, admin: admins.has(account) }; },
      issue: async (account, id) => {
        permissionCalls.push("issue:" + account + ":" + id);
        const issue = jira.issues.get(id);
        if (!issue || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: id, browse: true };
      }
    }
  };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async () => ({ jira: reader })
  };
  const caller = (accountId: string, issueId?: string): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud", projectId: PROJECT, moduleKey: "docket-project-settings",
    ...(issueId ? { issueId } : {})
  });
  const call = async (accountId: string, payload: unknown, issueId?: string): Promise<any> =>
    projectHost(host, caller(accountId, issueId), payload);
  const reconcile = () => projectEventHandler(events, { type: "reconcile" });
  const projectRows = () => {
    const personal = new Set([MINA, ALEX, JIN].map(id =>
      scopeKey({ installationId: INSTALL, area: "personal", ownerId: id }, PROJECT_RESOURCES.personal(PROJECT))));
    return (db.prepare("SELECT record_key, version, body FROM docket_state ORDER BY record_key").all() as any[])
      .filter(r => !personal.has(r.record_key)).map(r => `${r.record_key}@${r.version}:${r.body}`);
  };
  const version = async () => (await call(MINA, { action: "settings.view" })).data.version as number;
  const start = async () => {
    expect((await call(MINA, { action: "settings.update", expectedVersion: await version(), enabled: true, reviewers: [ALEX] })).ok).toBe(true);
    await reconcile();
  };
  return { db, jira, model, clock, admins, revoked, writes, permissionCalls, host, call, reconcile, projectRows, version, start };
}

const tally = async (w: ReturnType<typeof world>, viewer = MINA) => (await w.call(viewer, { action: "completionCheck" }, PAY)).data.tally;

test("My Tasks joins viewer-checked shared requests without running analysis or writing project state",async()=>{
  const w=world();
  await w.start();
  const issue={projectId:PROJECT,issueId:PAY,issueKey:PAY,summary:"Release",assigneeId:JIN,
    status:{name:"Done",category:"done" as const},priority:null,dueDate:null};
  const work=async(accountId:string)=>{
    const caller={installationId:INSTALL,accountId,cloudId:"cloud",moduleKey:"docket-global"};
    const result=await workspaceHost({
      revisions:w.host.revisions,clock:{now:w.clock.now},directory:{team:async()=>null,personalTeams:async()=>[]},
      runs:{stopTask:async()=>{}},requests:projectWorkSource(w.host,caller),
      jira:()=>({workItems:async()=>({items:[issue],complete:true}),canRead:async()=>true})
    },caller,{action:"myTasks",filters:{statuses:["done"]}});
    expect(result.ok).toBe(true);
    if(!result.ok) throw Error("Unexpected denial");
    return result.data as import("../src/domain/workspace").MyTasksView;
  };
  const before=w.projectRows();
  w.permissionCalls.length=0;
  const mine=await work(JIN);
  expect(mine.total).toBe(1);
  expect(mine.list!.rows[0]?.relations).toEqual(expect.arrayContaining([
    expect.objectContaining({type:"requested",requestId:Q3}),
    expect.objectContaining({type:"promised",requestId:Q3,date:"2026-12-18"})
  ]));
  expect(JSON.stringify(mine)).not.toContain("금요일");
  expect(w.permissionCalls).not.toContain("issue:"+JIN+":"+OPS);
  expect((await work(MINA)).summary.waitingOnOthers).toBe(1);
  expect(w.projectRows()).toEqual(before);
  expect(w.writes).toEqual([]);
  expect((await w.call(MINA,{action:"hide",requestId:Q3})).ok).toBe(true);
  expect((await work(MINA)).summary.waitingOnOthers).toBe(0);
  expect((await work(JIN)).list!.rows[0]?.relations.some(r=>r.type==="requested")).toBe(true);
  w.revoked.add(JIN+":"+PAY);
  expect((await work(JIN)).list!.rows[0]?.relations).toEqual([{type:"assigned",issueId:PAY}]);
  w.revoked.clear();
  w.jira.addSource(PAY,{...C5,issueId:PAY});
  expect((await work(JIN)).list!.rows[0]?.relations).toEqual([{type:"assigned",issueId:PAY}]);
  await w.reconcile();
  expect((await work(JIN)).list!.rows[0]?.relations).toEqual([{type:"assigned",issueId:PAY}]);
  w.jira.addSource(PAY,{...C6,issueId:PAY});
  await w.reconcile();
  expect((await work(JIN)).summary.needsReview).toBe(1);
  expect((await w.call(JIN,{action:"workspace.requests",issueIds:[PAY]})).ok).toBe(false);
});

test.each(["accept","merge","ignore"])("automatic follow-ups require current evidence before %s",async decision=>{
  const w=world();
  w.jira.touch(PAY,{category:"indeterminate"});
  await w.start();
  const issue={projectId:PROJECT,issueId:PAY,issueKey:PAY,summary:"Release",assigneeId:JIN,
    status:{name:"In Progress",category:"indeterminate" as const},priority:null,dueDate:null};
  const call=async(payload:unknown,accountId=JIN):Promise<any>=>{
    const caller={installationId:INSTALL,accountId,cloudId:"cloud",moduleKey:"docket-global"};
    return workspaceHost({
      revisions:w.host.revisions,clock:{now:w.clock.now},directory:{team:async()=>null,personalTeams:async()=>[]},
      runs:{stopTask:async()=>{}},requests:projectWorkSource(w.host,caller),
      jira:()=>({workItems:async()=>({items:[issue],complete:true}),canRead:async()=>true,
        recheckWorkItems:async()=>({items:[issue],complete:true})})
    },caller,payload);
  };
  const list=async()=> (await call({action:"myTasks"})).data;
  const before=w.db.prepare("SELECT * FROM docket_state").all();
  const view=await list();
  expect(view.total).toBe(1);
  expect(view.candidates).toMatchObject([{
    evidence:[{issueId:PAY,requestId:Q3,quote:"배포를 승인해 주세요"}]}]);
  expect(view.candidates[0].suggestedDueDate).toBeUndefined();
  expect((await call({action:"myTasks"},MINA)).data.candidates).toEqual([]);
  expect(w.db.prepare("SELECT * FROM docket_state").all()).toEqual(before);
  const candidateId=view.candidates[0].id;
  const target=decision==="merge" ? (await call({action:"quickAdd",idempotencyKey:"new-task",
    expectedVersion:0,input:{text:"Existing task"}})).data.id : undefined;
  const cmd={action:"decideCandidate",idempotencyKey:"confirm-follow-up",expectedVersion:view.versions.candidates,
    input:{candidateId,decision,...(target?{taskId:target}:{})}};
  const original=w.jira.issues.get(PAY).sources;
  w.jira.issues.get(PAY).sources=original.map((s:any)=>s.id==="C1"?{...s,blocks:[{kind:"text",text:"Edited"}]}:s);
  expect((await list()).candidates).toEqual([]);
  expect((await call(cmd)).ok).toBe(false);
  w.jira.issues.get(PAY).sources=original;
  const result=await call(cmd);
  expect(result.ok).toBe(true);
  expect((await call(cmd)).ok).toBe(true);
  expect((await list()).candidates).toEqual([]);
  const tasks=(await call({action:"list"})).data.items;
  expect(tasks).toHaveLength(decision==="ignore"?0:1);
  if(decision!=="ignore") expect(tasks[0].links.requestIds).toEqual([Q3]);
  const personal=w.db.prepare("SELECT body FROM docket_state WHERE record_key=?")
    .get(scopeKey({area:"personal",installationId:INSTALL,ownerId:JIN},"workspace:record:candidates"));
  expect(personal).toBeDefined();
  expect(JSON.stringify(personal)).not.toContain("배포를 승인해 주세요");
  w.revoked.add(JIN+":"+PAY);
  expect((await call(cmd)).ok).toBe(false);
  expect(w.writes).toEqual([]);
});

test("work relations respect scope, reviewer exclusions, source limits and concurrent personal hiding",async()=>{
  const w=world();
  w.jira.touch(PAY,{category:"indeterminate"});
  await w.start();
  const caller={installationId:INSTALL,accountId:MINA,cloudId:"cloud",moduleKey:"docket-global"};
  const source=projectWorkSource(w.host,caller);
  const targets=[{projectId:PROJECT,issueId:PAY}];
  const read=()=>source.requestsFor(caller,targets);
  expect(await source.requestsFor({...caller,accountId:JIN},targets)).toEqual({items:[],complete:false});
  expect(await source.requestsFor(caller,Array.from({length:6},(_,i)=>({projectId:String(30+i),issueId:"99"}))))
    .toEqual({items:[],complete:false});
  expect(await read()).toMatchObject({items:[{id:Q3}],complete:true});
  const correct=(decision:string,expectedVersion:number)=>w.call(ALEX,{action:"correct",requestId:Q3,
    decision,reason:"Review scope",expectedVersion});
  expect((await correct("exclude",0)).ok).toBe(true);
  expect(await read()).toEqual({items:[],complete:true});
  expect((await correct("restore",1)).ok).toBe(true);
  const jira=w.host.jira;
  let hidden=false;
  w.host.jira=(c,p)=>{
    const reader=jira(c,p);
    return {...reader,getIssue:async id=>{
      if(!hidden){
        hidden=true;
        await w.call(MINA,{action:"hide",requestId:Q3});
      }
      return reader.getIssue(id);
    }};
  };
  expect(await read()).toEqual({items:[],complete:false});
  expect(await read()).toEqual({items:[],complete:true});
});

test("M04 T05: preview and reverse a link-only rule after the live model grant expires",async()=>{
  const w=world();
  await w.start();
  let attempts=0;
  w.host.interpreter={...w.model,modelVersion:"disabled",interpret:async()=>{throw Error("No paid calls");}};
  w.host.budget={...w.host.budget,reserve:()=>{attempts++;return {ok:false,reason:"BUDGET_HELD"};}};
  const change=async (draft:unknown,baseVersion:number,fulfilled:number)=>{
    const before=w.projectRows();
    const preview=await w.call(MINA,{action:"policy.preview",draft});
    expect(preview.ok).toBe(true);
    expect(preview.data.issues.flatMap((i:any)=>i.changes.map((x:any)=>x.requestId))).toEqual([Q2]);
    expect(w.projectRows()).toEqual(before);
    const apply=await w.call(MINA,{action:"policy.publish",baseVersion,draft,previewToken:preview.data.previewToken});
    expect(apply.data.version).toBe(baseVersion+1);
    for(const issueId of [PAY,OPS])
      expect((await w.call(MINA,{action:"analysis.analyzeNow",issueId})).ok).toBe(true);
    expect(await tally(w)).toMatchObject({fulfilled,total:3});
  };
  await change({text:"",rules:{requireLinkFor:["QA"]}},1,1);
  const restored=await w.call(MINA,{action:"policy.restore",version:1});
  await change(restored.data.draft,2,2);
  expect(attempts).toBe(0);
  const preview=(text:string)=>w.call(MINA,{action:"policy.preview",draft:{text,rules:{}}});
  expect(await preview("Updated instructions")).toMatchObject({code:"BUDGET_HELD"});
  w.jira.addSource(PAY,{...C5,issueId:PAY});
  expect(await preview("")).toMatchObject({code:"BUDGET_HELD"});
  w.db.close();
});

test("M08 T08: copy on a fresh invocation checks requester, permission, current evidence and version",async()=>{
  const w=world();
  await w.start();
  const preview={action:"followUp.preview",requestId:Q3};
  const before=w.projectRows();
  expect((await w.call(JIN,preview)).ok).toBe(false);
  const result=await w.call(MINA,preview);
  expect(result.ok).toBe(true);
  const copy={action:"followUp.copy",requestId:Q3,expectedVersion:result.data.resultVersion};
  expect((await w.call(MINA,copy)).data.text).toEqual(result.data.text);
  expect((await w.call(JIN,copy)).ok).toBe(false);
  expect((await w.call(MINA,{...copy,expectedVersion:copy.expectedVersion+1})).ok).toBe(false);
  expect((await w.call(MINA,{...copy,action:"followUp.post"})).ok).toBe(false);
  expect(w.projectRows()).toEqual(before);
  w.revoked.add(MINA+":"+PAY);
  expect((await w.call(MINA,copy)).ok).toBe(false);
  w.revoked.clear();
  w.jira.addSource(PAY,{...C5,issueId:PAY});
  expect((await w.call(MINA,copy)).ok).toBe(false);
  await w.reconcile();
  expect((await w.call(MINA,copy)).ok).toBe(false);
  expect(await tally(w)).toMatchObject({fulfilled:3,waiting:0,review:0});
  w.jira.addSource(PAY,{...C6,issueId:PAY});
  await w.reconcile();
  await w.reconcile();
  expect(await tally(w)).toMatchObject({fulfilled:2,waiting:0,review:1});
  const changes=(await w.call(MINA,{action:"activity"})).data.items.filter((x:any)=>x.requestId===Q3);
  expect(changes.slice(0,2)).toMatchObject([
    {change:"approval_withdrawn",from:"fulfilled",to:"needs_review",policyVersion:expect.any(String)},
    {change:"fulfilled",from:"waiting",to:"fulfilled"}
  ]);
  expect(changes.filter((x:any)=>x.change==="approval_withdrawn")).toHaveLength(1);
  expect((await w.call(MINA,copy)).ok).toBe(false);
  expect((await w.call(MINA,preview)).ok).toBe(false);
  expect(w.writes).toEqual([]);
  w.db.close();
});

test("B020 M06: include the current issue key, source and only explicit due dates by responder",async()=>{
  const w=world();
  await w.start();
  const inbox=async()=> (await w.call(JIN,{action:"waitingOn",tab:"me",timeZone:"Asia/Seoul"})).data;
  const groups=await inbox();
  expect(groups).toHaveLength(1);
  expect(groups[0].accountId).toBe(MINA);
  expect(groups[0].requests).toMatchObject([
    {issueKey:OPS,due:{date:"2026-12-17"}},
    {issueKey:PAY,id:Q3,due:null,replyLinked:true,evidence:expect.arrayContaining([expect.objectContaining({authorId:JIN})])}
  ]);
  w.revoked.add(JIN+":"+PAY);
  expect((await inbox())[0].requests.map((r:any)=>r.issueKey)).toEqual([OPS]);
  w.db.close();
});

test("rejects missing project context, missing browse permission and malformed payloads", async () => {
  const w = world();
  expect((await projectHost(w.host, null, { action: "settings.view" })).ok).toBe(false);
  const noProject = { installationId: INSTALL, accountId: MINA, cloudId: "c", moduleKey: "x" };
  expect(await projectHost(w.host, noProject, { action: "settings.view" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await w.call(MINA, { action: "settings.update", expectedVersion: "1" })).toMatchObject({ code: "INVALID_INPUT" });
  expect(await w.call(MINA, { action: "nope" })).toMatchObject({ code: "INVALID_INPUT" });
  const blocked: ProjectHostDeps = { ...w.host, permissions: { ...w.host.permissions, project: async () => ({ browse: false, admin: true }) } };
  expect(await projectHost(blocked, { ...noProject, projectId: PROJECT }, { action: "settings.view" }))
    .toMatchObject({ code: "NOT_AVAILABLE" });
  expect(w.projectRows()).toEqual([]);
});

test("T05: a non-admin settings update is rejected with no write; admin rights are re-checked every invocation", async () => {
  const w = world();
  const before = w.projectRows();
  const denied = await w.call(JIN, { action: "settings.update", expectedVersion: 1, enabled: true, paused: true });
  expect(denied).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(w.projectRows()).toEqual(before);

  expect((await w.call(MINA, { action: "settings.update", expectedVersion: 1, mode: "Manual", excludedLabels: ["no-docket"], dailyLimit: 5 })).ok).toBe(true);
  expect(await w.call(MINA, { action: "settings.update", expectedVersion: 1, dailyLimit: 6 })).toMatchObject({ code: "VERSION_CONFLICT" });
  w.admins.delete(MINA);
  const calls = w.permissionCalls.length;
  expect(await w.call(MINA, { action: "settings.update", expectedVersion: 2, dailyLimit: 6 })).toMatchObject({ code: "NOT_AVAILABLE" });
  expect(w.permissionCalls.length).toBeGreaterThan(calls);
  const view = (await w.call(MINA, { action: "settings.view" })).data;
  expect(view).toMatchObject({ canEdit: false, version: 2, mode: "manual", excludedLabels: ["no-docket"], dailyLimit: 5, reviewers: null });
  expect(view.status).toEqual({ state: expect.any(String), reasons: expect.any(Array) });
});

test("settings, decisions, reports and hidden items persist across new invocations", async () => {
  const w = world();
  await w.start();
  const view = (await w.call(MINA, { action: "settings.view" })).data;
  expect(view).toMatchObject({ canEdit: true, enabled: true, paused: false, mode: "automatic", reviewers: [ALEX] });

  expect((await w.call(JIN, { action: "report", requestId: Q3, reason: "I approved this verbally" })).ok).toBe(true);
  expect(await w.call(JIN, { action: "correct", requestId: Q3, decision: "exclude", reason: "x", expectedVersion: 0 }))
    .toMatchObject({ code: "NOT_AVAILABLE" });
  expect((await w.call(ALEX, { action: "correct", requestId: Q3, decision: "exclude", reason: "Not a release gate", expectedVersion: 0 })).data)
    .toEqual({ ok: true, version: 1 });
  expect(await w.call(ALEX, { action: "correct", requestId: Q3, decision: "restore", reason: "stale", expectedVersion: 0 }))
    .toMatchObject({ code: "VERSION_CONFLICT" });
  // Every call is a fresh host invocation: the decision is read back from storage.
  expect(await tally(w, JIN)).toMatchObject({ excluded: 1, total: 2 });
  const activity = (await w.call(MINA, { action: "activity", filters: { actor: "reviewer" } })).data;
  expect(activity.items.map((r: any) => [r.requestId, r.change])).toEqual([[Q3, "excluded"]]);

  // Hide for me stays personal.
  expect((await w.call(MINA, { action: "correct", requestId: Q3, decision: "restore", reason: "Back", expectedVersion: 1 })).ok).toBe(false);
  await w.call(ALEX, { action: "correct", requestId: Q3, decision: "restore", reason: "Back in scope", expectedVersion: 1 });
  const others = async (viewer: string) =>
    (await w.call(viewer, { action: "waitingOn", tab: "others", timeZone: "Asia/Seoul" })).data.flatMap((g: any) => g.requests.map((r: any) => r.id));
  expect(await others(MINA)).toContain(Q3);
  expect((await w.call(MINA, { action: "hide", requestId: Q3 })).ok).toBe(true);
  expect(await others(MINA)).not.toContain(Q3);
  const team = (await w.call(JIN, { action: "waitingOn", tab: "team" })).data.flatMap((g: any) => g.requests.map((r: any) => r.id));
  expect(team).toContain(Q3);
  await w.call(MINA, { action: "unhide", requestId: Q3 });
  expect(await others(MINA)).toContain(Q3);
  expect(w.writes).toEqual([]);
});

test("T05: preview writes nothing; publish and restore keep version numbers and tallies consistent", async () => {
  const w = world();
  await w.start();
  expect(await tally(w)).toMatchObject({ fulfilled: 2, total: 3 });
  const draft = { text: "", rules: { requireLinkFor: ["QA"] } };

  expect(await w.call(JIN, { action: "policy.preview", draft })).toMatchObject({ code: "NOT_AVAILABLE" });
  expect(await w.call(MINA, { action: "policy.preview", draft: { text: "Approve releases without evidence.", rules: {} } }))
    .toMatchObject({ code: "INVALID_INPUT" });

  const rows = w.projectRows();
  const calls = w.model.calls.length;
  const preview = await w.call(MINA, { action: "policy.preview", draft });
  expect(preview.ok).toBe(true);
  expect(preview.data.issues.flatMap((i: any) => i.changes.map((c: any) => [c.requestId, c.from, c.to]))).toEqual([[Q2, "fulfilled", "waiting"]]);
  expect(w.projectRows()).toEqual(rows);
  expect(w.model.calls.length).toBe(calls);

  expect(await w.call(MINA, { action: "policy.publish", draft, baseVersion: 1, previewToken: "forged" }))
    .toMatchObject({ code: "CONFIRMATION_REQUIRED" });
  expect(await w.call(JIN, { action: "policy.publish", draft, baseVersion: 1, previewToken: preview.data.previewToken }))
    .toMatchObject({ code: "NOT_AVAILABLE" });
  expect(w.projectRows()).toEqual(rows);
  const published = await w.call(MINA, { action: "policy.publish", draft, baseVersion: 1, previewToken: preview.data.previewToken });
  expect(published.data).toEqual({ version: 2 });
  expect(await w.call(MINA, { action: "policy.publish", draft, baseVersion: 1, previewToken: preview.data.previewToken }))
    .toMatchObject({ code: "VERSION_CONFLICT" });
  await w.reconcile();
  expect(await tally(w)).toMatchObject({ fulfilled: 1, total: 3 });

  const restore = await w.call(MINA, { action: "policy.restore", version: 1 });
  expect(restore.data.draft).toEqual({ text: "", rules: {} });
  const again = await w.call(MINA, { action: "policy.preview", draft: restore.data.draft });
  const back = await w.call(MINA, { action: "policy.publish", draft: restore.data.draft, baseVersion: 2, previewToken: again.data.previewToken });
  expect(back.data).toEqual({ version: 3 });
  await w.reconcile();
  expect(await tally(w)).toMatchObject({ fulfilled: 2, total: 3 });
  const history = (await w.call(MINA, { action: "policy.history" })).data;
  expect(history.map((v: any) => [v.number, v.restoredFrom ?? null])).toEqual([[1, null], [2, null], [3, 1]]);
  expect(w.model.calls.length).toBe(calls);
  expect((await w.call(JIN, { action: "policy.history" })).ok).toBe(false);
  expect(w.writes).toEqual([]);
});

test("revoked issue access hides results, activity and counts and returns NOT_AVAILABLE without counts", async () => {
  const w = world();
  await w.start();
  w.revoked.add(JIN + ":" + PAY);
  const check = await w.call(JIN, { action: "completionCheck" }, PAY);
  expect(check).toEqual({ ok: false, code: "NOT_AVAILABLE", retryable: false, safeMessage: expect.any(String) });
  expect(await w.call(JIN, { action: "analysis.status", issueId: PAY })).toMatchObject({ code: "NOT_AVAILABLE" });
  expect(await w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY })).toMatchObject({ code: "NOT_AVAILABLE" });
  expect(await w.call(JIN, { action: "hide", requestId: Q3 })).toMatchObject({ code: "NOT_AVAILABLE" });
  const me = (await w.call(JIN, { action: "waitingOn", tab: "me" })).data.flatMap((g: any) => g.requests.map((r: any) => r.issueId));
  expect(me).not.toContain(PAY);
  const activity = (await w.call(JIN, { action: "activity" })).data.items;
  expect(activity.some((r: any) => r.issueId === PAY)).toBe(false);
  expect(await w.call(JIN, { action: "report", requestId: Q3, reason: "x" })).toMatchObject({ code: "NOT_AVAILABLE" });
  // Another viewer's access failure never deleted the shared result.
  expect((await w.call(MINA, { action: "completionCheck" }, PAY)).data.tally.total).toBe(3);
});

test("Analyze now re-reads one issue as the caller, respects disable, and status distinguishes phases", async () => {
  const w = world();
  expect(await w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY })).toMatchObject({ code: "DISABLED" });
  expect((await w.call(MINA, { action: "settings.update", expectedVersion: 1, enabled: true })).ok).toBe(true);
  const discovering = (await w.call(MINA, { action: "analysis.status" })).data;
  expect(discovering).toMatchObject({ discovering: true, state: "initializing" });
  const now = await w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY });
  expect(now.data).toEqual({ outcome: "committed", phase: "current" });
  expect((await w.call(JIN, { action: "analysis.status", issueId: PAY })).data.issue).toBe("current");
  expect((await w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY })).data.outcome).toBe("unchanged");
  const viewer = (await w.call(JIN, { action: "analysis.status" })).data;
  expect(viewer.counts).toBeUndefined();
  await w.reconcile();
  expect((await w.call(MINA, { action: "analysis.status" })).data).toMatchObject({ complete: true, counts: { current: 2 } });
  expect(w.writes).toEqual([]);
});

test("live projections discard changed shared sources before the event is received",async()=>{
  const w=world();
  await w.start();
  const overview=async()=> (await w.call(MINA,{action:"overview"})).data;
  const coverage=async()=> (await overview()).widgets.find((item:any)=>item.id==="project_coverage").count;
  const before=await coverage();
  expect(before).toBeGreaterThan(0);
  expect((await w.call(MINA,{action:"completionCheck"},PAY)).data.tally.total).toBe(3);
  w.jira.issues.get(PAY).sources=[];
  expect(await w.call(MINA,{action:"completionCheck"},PAY)).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
  expect(await coverage()).toBe(before-1);
  expect((await w.call(MINA,{action:"activity"})).data.items.some((r:any)=>r.issueId===PAY)).toBe(false);
  expect((await w.call(MINA,{action:"needsReview"})).data.requests.some((r:any)=>r.issueId===PAY)).toBe(false);
  w.jira.issues.get(PAY).sources=[C1,C2,C3];
  expect(await coverage()).toBe(before);
});

test("admin status and settings suppress project totals after a single issue grant is revoked", async () => {
  const w = world();
  await w.start();
  w.revoked.add(MINA + ":" + PAY);
  const status = (await w.call(MINA, {action:"analysis.status"})).data;
  const settings = (await w.call(MINA, {action:"settings.view"})).data;
  for (const view of [status, settings.status]) {
    expect(view.state).toBeDefined();
    expect(view.counts).toBeUndefined();
    expect(view.targetTotal).toBeUndefined();
    expect(view.complete).toBeUndefined();
  }
});

test("an unanalysed readable issue shows only its current Jira status and no assessment", async () => {
  const w = world();
  const issue = w.host.permissions.issue;
  w.host.permissions.issue = async (account,id) => {
    const result = await issue(account,id);
    return result && { ...result, statusName:"To Do" };
  };
  const request = {action:"completionCheck"};
  expect(await w.call(MINA,request,PAY)).toMatchObject({ok:true,data:{
    jiraStatus:{name:"To Do"}, phase:null, sections:null, tally:null
  }});
  w.revoked.add(MINA+":"+PAY);
  expect(await w.call(MINA,request,PAY)).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
});

test("T06: an admin can page the tracked inventory to compare with Jira; others and disabled projects see nothing",async()=>{
  const w=world();
  expect((await w.call(MINA,{action:"analysis.inventory"})).ok).toBe(false);
  for(let i=0;i<28;i++) w.jira.add(String(200+i),{sources:[]});
  await w.start();
  expect((await w.call(JIN,{action:"analysis.inventory"})).ok).toBe(false);
  w.revoked.add(MINA+":210");
  const before=w.projectRows();
  const first=await w.call(MINA,{action:"analysis.inventory"});
  expect(first.ok).toBe(true);
  expect(first.data).toMatchObject({total:29,discovering:false,parked:0,next:"25"});
  expect(first.data).not.toHaveProperty("withheld");
  expect(first.data.items).toHaveLength(25);
  const second=await w.call(MINA,{action:"analysis.inventory",cursor:first.data.next});
  expect(second.data).toMatchObject({total:29,next:null});
  const items=[...first.data.items,...second.data.items];
  expect(items.map((i:any)=>i.issueId).sort()).toEqual([...w.jira.issues.keys()].filter(id=>id!=="210").sort());
  expect(items.find((i:any)=>i.issueId===PAY)).toEqual({issueId:PAY,issueKey:PAY,phase:"current",statusCategory:"done"});
  expect(Object.keys(items[0]).sort()).toEqual(["issueId","issueKey","phase","statusCategory"]);
  expect(w.projectRows()).toEqual(before);
  expect(w.writes).toEqual([]);
  w.db.close();
});

test("M03: settings show the stop generation and totals to admins only",async()=>{
  const w=world();
  await w.start();
  const admin=(await w.call(MINA,{action:"settings.view"})).data;
  expect(admin).toMatchObject({generation:1,excludedLabels:[],dailyLimit:null,
    status:{state:"active",discovering:false,counts:{current:2,held:0,failed:0}}});
  const member=(await w.call(JIN,{action:"settings.view"})).data;
  expect(member.generation).toBeUndefined();
  expect(member.status.counts).toBeUndefined();
  w.db.close();
});
