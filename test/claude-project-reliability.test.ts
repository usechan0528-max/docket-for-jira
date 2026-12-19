import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { ProjectResultStore } from "../src/forge/project-results";
import { MemoryResultStore, ProjectReviewService, ProjectRuntime } from "../src/forge/project";
import { projectHost, type ProjectHostDeps } from "../src/forge/hosts/project";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
import type { Caller } from "../src/forge/hosts/common";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import { at, comment, C1, C2, C3, C4, C5, C6, ALEX, JIN, MINA, SCRIPT, scriptedModel, fakeBudget, POLICY } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";
const ROLL = "151";
const Q3 = `${PAY}/C1#2`;

function world(options: { pageSize?: number } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeProjectJira(PROJECT, { pageSize: options.pageSize ?? 10 });
  const model = scriptedModel(SCRIPT);
  const budget = fakeBudget();
  const clock = fakeClock(at("10:00"));
  const revoked = new Set<string>();
  const port = { listIssues: (p: string, c: string | null) => jira.listIssues(p, c), getIssue: (id: string) => jira.getIssue(id) };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget, clock: clock.now,
    backgroundGrant: async projectId => (projectId === PROJECT ? { jira: port as any } : null)
  };
  const host: ProjectHostDeps = {
    revisions, interpreter: model, budget, clock: clock.now, jira: () => port as any,
    permissions: {
      project: async account => ({ browse: true, admin: account === MINA }),
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || issue.state !== "present" || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: "PAY-" + id, browse: true };
      }
    }
  };
  const caller = (accountId: string): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud", projectId: PROJECT, moduleKey: "docket-project"
  });
  const call = async (accountId: string, payload: unknown): Promise<any> => projectHost(host, caller(accountId), payload);
  const reconcile = () => projectEventHandler(events, { type: "reconcile" });
  const results = () => new ProjectResultStore(revisions, { installationId: INSTALL, area: "project", projectId: PROJECT }).list();
  const enable = async (extra: Record<string, unknown> = {}) => {
    const view = await call(MINA, { action: "settings.view" });
    expect((await call(MINA, { action: "settings.update", expectedVersion: view.data.version, enabled: true, ...extra })).ok).toBe(true);
  };
  const status = async () => (await call(MINA, { action: "analysis.status" })).data;
  return { jira, model, clock, revoked, events, call, reconcile, results, enable, status };
}

const note = (id: string, text = "Build " + id) => comment("N" + id, id, "09:00", JIN, text);

test("P19: an expired listing cursor restarts the pass instead of blocking every later check", async () => {
  const w = world({ pageSize: 2 });
  const ids = ["201", "202", "203", "204", "205"];
  for (const id of ids) w.jira.add(id, { sources: [note(id)] });
  await w.enable();
  w.events.limits = { maxPages: 1 };
  await w.reconcile();
  // Jira no longer accepts the saved page token.
  const list = w.jira.listIssues;
  w.jira.listIssues = async (p: string, c: string | null) => {
    if (c === "2") throw Error("SOURCE_INCOMPLETE");
    return list(p, c);
  };
  w.events.limits = { maxPages: 1 };
  expect(await w.reconcile()).toEqual([{ projectId: PROJECT, outcome: "processed" }]);
  // One failure keeps the checkpoint and reports the check as unverified.
  expect((await w.status()).reasons).toContain("check_failed");
  expect((await w.status()).complete).toBe(false);
  w.jira.listIssues = list;
  w.events.limits = { maxPages: 20 };
  await w.reconcile();
  const recovered = await w.status();
  expect(recovered.reasons).not.toContain("check_failed");

  // A token that keeps failing is abandoned and the pass starts again from the first page.
  const w2 = world({ pageSize: 2 });
  for (const id of ids) w2.jira.add(id, { sources: [note(id)] });
  await w2.enable();
  w2.events.limits = { maxPages: 1 };
  await w2.reconcile();
  const list2 = w2.jira.listIssues;
  w2.jira.listIssues = async (p: string, c: string | null) => {
    if (c === "2") throw Error("SOURCE_INCOMPLETE");
    if (c === null) return { ...(await list2(p, null)), next: "fresh" };
    return list2(p, c === "fresh" ? "2" : c);
  };
  w2.events.limits = { maxPages: 20 };
  for (let i = 0; i < 3; i++) await w2.reconcile();
  const done = await w2.status();
  expect(done.complete).toBe(true);
  expect(done.counts.current).toBe(5);
  expect((await w2.results()).map(r => r.assessment.issueId).sort()).toEqual(ids);
});

test("P14: a listing outage is shown as unverified and does not starve queued analysis", async () => {
  const w = world();
  for (const id of ["201", "202"]) w.jira.add(id, { sources: [note(id)] });
  await w.enable();
  w.jira.listIssues = async () => { throw Error("SOURCE_INCOMPLETE"); };
  w.events.limits = { maxAnalyses: 0 };
  await projectEventHandler(w.events, { eventType: "avi:jira:created:issue", issue: { id: "201", fields: { project: { id: PROJECT } } }, timestamp: 1 });
  expect(await w.results()).toHaveLength(0);
  w.events.limits = {};
  expect(await w.reconcile()).toEqual([{ projectId: PROJECT, outcome: "processed" }]);
  expect((await w.results()).map(r => r.assessment.issueId)).toEqual(["201"]);
  const status = await w.status();
  expect(status.reasons).toContain("check_failed");
  expect(status.complete).toBe(false);
  expect(status.lastCheckedAt).toBeNull();
});

test("P14: one issue that cannot be read fails alone and the rest of the queue is analysed", async () => {
  const w = world();
  for (const id of ["201", "202", "203"]) w.jira.add(id, { sources: [note(id)] });
  const get = w.jira.getIssue;
  w.jira.getIssue = async (id: string) => {
    if (id === "201") throw Error("SOURCE_INCOMPLETE");
    return get(id);
  };
  await w.enable();
  await w.reconcile();
  await w.reconcile();
  expect((await w.results()).map(r => r.assessment.issueId).sort()).toEqual(["202", "203"]);
  const failing = await w.status();
  expect(failing.counts.failed).toBe(1);
  expect(failing.complete).toBe(false);
  // Automatic retries are bounded; a later change is picked up again and recovers.
  const calls = w.model.calls.length;
  await w.reconcile();
  await w.reconcile();
  expect(w.model.calls.length).toBe(calls);
  w.jira.getIssue = get;
  w.jira.touch("201", {});
  await w.reconcile();
  expect((await w.status()).complete).toBe(true);
});

test("P14: a move reported by the destination project removes the shared result from the origin at once", async () => {
  const w = world();
  w.jira.add(PAY, { category: "done", sources: [C1, C2, C3] });
  w.jira.add(ROLL, { sources: [{ ...C4, issueId: ROLL }] });
  await w.enable();
  await w.reconcile();
  expect(await w.results()).toHaveLength(2);
  w.jira.issues.get(PAY).projectId = "99";
  const outcomes = await projectEventHandler(w.events, {
    eventType: "avi:jira:updated:issue", issue: { id: PAY, fields: { project: { id: "99" } } }, timestamp: 7
  });
  expect(outcomes).toContainEqual({ projectId: PROJECT, outcome: "processed" });
  expect((await w.results()).map(r => r.assessment.issueId)).toEqual([ROLL]);
  expect((await w.call(MINA, { action: "activity" })).data.items.every((row: any) => row.issueId === ROLL)).toBe(true);
});

test("P19: 1,000 rule-decidable issues read by five roles are preprocessed once each with no model call; one edit reprocesses one", async () => {
  const jira = fakeProjectJira(PROJECT, { pageSize: 100 });
  for (let i = 1; i <= 1000; i++) jira.add(String(1000 + i), { category: i % 4 === 0 ? "done" : "indeterminate", updatedAt: at("09:00") });
  const model = scriptedModel(SCRIPT);
  const store = new MemoryResultStore();
  let commits = 0;
  const commit = store.commit.bind(store);
  store.commit = async input => { commits++; return commit(input); };
  const clock = fakeClock(at("10:00"));
  const runtime = new ProjectRuntime({
    installationId: INSTALL, projectId: PROJECT, jira, store, interpreter: model, budget: fakeBudget(), policy: POLICY, clock: clock.now
  });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  expect(runtime.status()).toMatchObject({ complete: true, targetTotal: 1000 });
  expect(jira.reads).toHaveLength(1000);
  expect(new Set(jira.reads).size).toBe(1000);
  expect(commits).toBe(1000);
  expect(model.calls).toHaveLength(0);

  // Five roles read the same shared results: no further collection, analysis or model work.
  const roles = ["pm", "qa", "release-manager", "risk-analyst", "reporter"];
  for (const role of roles) {
    const service = new ProjectReviewService({
      runtime, clock: clock.now, access: { canReadIssue: async () => true, isProjectAdmin: async () => false }
    });
    expect(await service.waitingOn(role, "team")).toEqual([]);
    expect((await service.completionCheck(role, "1001") as any).label).toBe("No explicit requests");
  }
  expect(jira.reads).toHaveLength(1000);
  expect(commits).toBe(1000);
  expect(model.calls).toHaveLength(0);

  // One issue changes: exactly that issue is collected and committed again.
  jira.touch("1501", { category: "done" });
  await runtime.reconcile();
  expect(runtime.pendingIssueIds()).toEqual(["1501"]);
  await runtime.runPending();
  expect(jira.reads).toHaveLength(1001);
  expect(jira.reads.at(-1)).toBe("1501");
  expect(commits).toBe(1001);
  expect(model.calls).toHaveLength(0);
  expect(runtime.status().complete).toBe(true);
});

async function common(w: ReturnType<typeof world>) {
  w.jira.add(PAY, { category: "done", sources: [C1, C2, C3] });
  w.jira.add(ROLL, { sources: [{ ...C4, issueId: ROLL }] });
  await w.enable({ reviewers: [ALEX] });
  await w.reconcile();
}

test("P14: Waiting On detail is permission-checked and keeps reply, fulfilment and Jira status apart", async () => {
  const w = world();
  await common(w);
  const detail = (await w.call(MINA, { action: "waitingOn.detail", requestId: Q3 })).data;
  expect(detail.request).toMatchObject({ id: Q3, kind: "approval", state: "waiting", issueKey: PAY });
  // Jira says Done, a reply (a promise) is linked, and the request is still not fulfilled.
  expect(detail.jiraStatus).toEqual({ name: "Done", category: "done" });
  expect(detail.reply).toEqual({ linked: true, acknowledgedOnly: true });
  expect(detail.fulfilment).toEqual({ state: "waiting", fulfilledBy: null });
  expect(detail.request.evidence.map((e: any) => e.sourceId)).toEqual(["C1", "C3"]);
  expect(detail.viewer).toEqual({ hidden: false, canHide: true, canCorrect: false, canFollowUp: true });
  expect(detail.decisionVersion).toBe(0);
  expect(detail.activity.map((row: any) => row.change)).toEqual(["requested"]);
  expect(detail.basedOn).toBe("Based on shared issue content");
  expect((await w.call(ALEX, { action: "waitingOn.detail", requestId: Q3 })).data.viewer)
    .toEqual({ hidden: false, canHide: false, canCorrect: true, canFollowUp: false });

  // The same request and evidence back Completion Check.
  const check = (await w.call(MINA, { action: "completionCheck", issueId: PAY })).data;
  const same = check.sections.waiting.find((r: any) => r.id === Q3);
  expect(same.evidence).toEqual(detail.request.evidence);
  expect(same.state).toBe(detail.request.state);

  // Hidden for the viewer only; a reviewer exclusion is shared and versioned.
  await w.call(MINA, { action: "hide", requestId: Q3 });
  expect((await w.call(MINA, { action: "waitingOn.detail", requestId: Q3 })).data.viewer.hidden).toBe(true);
  expect((await w.call(JIN, { action: "waitingOn.detail", requestId: Q3 })).data.viewer.hidden).toBe(false);
  expect((await w.call(ALEX, { action: "correct", requestId: Q3, decision: "exclude", reason: "Tracked elsewhere", expectedVersion: 0 })).ok).toBe(true);
  const excluded = (await w.call(JIN, { action: "waitingOn.detail", requestId: Q3 })).data;
  expect(excluded.request.state).toBe("excluded");
  expect(excluded.decisionVersion).toBe(1);
  expect(excluded.decisions).toMatchObject([{ version: 1, action: "exclude", reason: "Tracked elsewhere" }]);

  // Unknown ids, another project's ids and revoked issues are indistinguishable and carry nothing.
  for (const requestId of ["999/C1#0", PAY + "/C9#0", "not-a-request"]) {
    expect(await w.call(MINA, { action: "waitingOn.detail", requestId })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  }
  w.revoked.add(JIN + ":" + PAY);
  const denied = await w.call(JIN, { action: "waitingOn.detail", requestId: Q3 });
  expect(denied).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(JSON.stringify(denied)).not.toMatch(/PAY-142|Release approval|C1/);
});

test("P14: approval withdrawal invalidates the earlier evidence in the detail and the activity detail shows then and now", async () => {
  const w = world();
  await common(w);
  w.clock.set(C5.createdAt);
  w.jira.addSource(PAY, { ...C5, issueId: PAY });
  await w.reconcile();
  expect((await w.call(MINA, { action: "waitingOn.detail", requestId: Q3 })).data.fulfilment).toEqual({ state: "fulfilled", fulfilledBy: JIN });
  w.clock.set(C6.createdAt);
  w.jira.addSource(PAY, { ...C6, issueId: PAY });
  await w.reconcile();
  const detail = (await w.call(MINA, { action: "waitingOn.detail", requestId: Q3 })).data;
  expect(detail.request.state).toBe("needs_review");
  expect(detail.request.reasons).toContain("approval_withdrawn");
  expect(detail.fulfilment).toEqual({ state: "needs_review", fulfilledBy: null });
  expect(detail.viewer.canFollowUp).toBe(false);
  expect(detail.activity.map((row: any) => row.change)).toEqual(["approval_withdrawn", "fulfilled", "requested"]);

  const approved = detail.activity.find((row: any) => row.change === "fulfilled");
  const then = (await w.call(MINA, { action: "activity.detail", rowId: approved.id })).data;
  expect(then.row).toMatchObject({ change: "fulfilled", to: "fulfilled", policyVersion: "policy-1" });
  expect(then.current).toMatchObject({ id: Q3, state: "needs_review" });
  w.revoked.add(MINA + ":" + PAY);
  expect(await w.call(MINA, { action: "activity.detail", rowId: approved.id })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
});
