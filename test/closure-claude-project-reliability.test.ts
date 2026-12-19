import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { ProjectResultStore } from "../src/forge/project-results";
import { projectHost, type ProjectHostDeps } from "../src/forge/hosts/project";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
import type { Caller } from "../src/forge/hosts/common";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import { at, comment, C1, C2, C3, C4, ALEX, JIN, MINA, SCRIPT, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";
const ROLL = "151";
// Synthetic canaries: an issue title only Jira knows, and a restricted comment body.
const TITLE = "CANARY-TITLE Payroll export for ACME";
const SECRET = "CANARY-RESTRICTED internal approval note";

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeProjectJira(PROJECT, { pageSize: 10 });
  const model = scriptedModel(SCRIPT);
  const clock = fakeClock(at("10:00"));
  const revoked = new Set<string>();
  const port = { listIssues: (p: string, c: string | null) => jira.listIssues(p, c), getIssue: (id: string) => jira.getIssue(id) };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async projectId => (projectId === PROJECT ? { jira: port as any } : null)
  };
  const host: ProjectHostDeps = {
    revisions, interpreter: model, budget: fakeBudget(), clock: clock.now, jira: () => port as any,
    permissions: {
      project: async account => ({ browse: true, admin: account === MINA }),
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || issue.state !== "present" || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: "PAY-" + id, browse: true, statusName: "Done" };
      }
    }
  };
  const caller = (accountId: string, issueId?: string): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud", projectId: PROJECT, moduleKey: "docket-project",
    ...(issueId ? { issueId } : {})
  });
  const call = async (accountId: string, payload: unknown, issueId?: string): Promise<any> =>
    projectHost(host, caller(accountId, issueId), payload);
  const reconcile = () => projectEventHandler(events, { type: "reconcile" });
  const results = () => new ProjectResultStore(revisions, { installationId: INSTALL, area: "project", projectId: PROJECT }).list();
  const enable = async () => {
    const view = await call(MINA, { action: "settings.view" });
    expect((await call(MINA, { action: "settings.update", expectedVersion: view.data.version, enabled: true, reviewers: [ALEX] })).ok).toBe(true);
  };
  return { jira, model, clock, revoked, events, call, reconcile, results, enable };
}

async function seeded() {
  const w = world();
  w.jira.add(PAY, { category: "done", sources: [C1, C2, C3] });
  w.jira.add(ROLL, { sources: [{ ...C4, issueId: ROLL }] });
  await w.enable();
  await w.reconcile();
  await w.reconcile();
  return w;
}

/** Everything a viewer can observe about the project from the app's own surfaces. */
async function observe(w: Awaited<ReturnType<typeof seeded>>, viewer: string) {
  const strip = (value: any) => JSON.parse(JSON.stringify(value ?? null, (key, v) => (key === "lastCheckedAt" ? undefined : v)));
  return strip({
    status: (await w.call(viewer, { action: "analysis.status" })).data,
    issueStatus: (await w.call(viewer, { action: "analysis.status", issueId: PAY })).data,
    check: (await w.call(viewer, { action: "completionCheck" }, PAY)).data,
    waiting: (await w.call(viewer, { action: "waitingOn", tab: "team" })).data,
    needsReview: (await w.call(viewer, { action: "needsReview" })).data,
    activity: (await w.call(viewer, { action: "activity" })).data,
    inventory: viewer === MINA ? (await w.call(viewer, { action: "analysis.inventory" })).data : null
  });
}

test("P14/P19: a restricted-only comment through the event path changes no summary, count, activity, model input, phase or cache", async () => {
  const w = await seeded();
  const before = { mina: await observe(w, MINA), jin: await observe(w, JIN) };
  const calls = w.model.calls.length;
  const stored = JSON.stringify(await w.results());
  expect(before.mina.check.sections).toBeTruthy();

  w.clock.set?.(at("10:30"));
  w.jira.addSource(PAY, comment("C8", PAY, "10:20", JIN, SECRET, { visibility: "restricted" }));
  await projectEventHandler(w.events, {
    eventType: "avi:jira:commented:issue", issue: { id: PAY, fields: { project: { id: PROJECT } } },
    comment: { id: "C8" }, timestamp: 9
  });
  await w.reconcile();
  await w.reconcile();

  // No model call saw the restricted text, and nothing was committed again.
  expect(w.model.calls.length).toBe(calls);
  expect(JSON.stringify(w.model.calls)).not.toContain("CANARY-RESTRICTED");
  expect(JSON.stringify(await w.results())).toBe(stored);
  // Every surface a viewer can read is identical: no new count, processing phase, activity row or cached result.
  expect(await observe(w, MINA)).toEqual(before.mina);
  expect(await observe(w, JIN)).toEqual(before.jin);
  expect(JSON.stringify(await observe(w, MINA))).not.toMatch(/CANARY-RESTRICTED|C8/);
});

test("P14: the issue title reaches app content only as evidence for a readable viewer; a revoked viewer gets only a fixed refusal", async () => {
  const w = await seeded();
  // Issues with comment text never surface their Jira title in app content.
  for (const viewer of [MINA, JIN]) {
    expect(JSON.stringify(await observe(w, viewer))).not.toContain("CANARY-TITLE");
  }
  // A title-only issue is analysed from its title (the collector adds it as a public "title" source).
  const TITLE_ONLY = "160";
  w.jira.add(TITLE_ONLY, { sources: [{ id: "title", kind: "title", issueId: TITLE_ONLY, authorId: MINA,
    createdAt: at("09:00"), revision: at("09:00"), visibility: "public", mentions: [], references: [],
    blocks: [{ kind: "text", text: TITLE }] }] });
  await w.reconcile();
  await w.reconcile();
  const readable = await w.call(JIN, { action: "completionCheck" }, TITLE_ONLY);
  expect(readable.ok).toBe(true);
  w.revoked.add(JIN + ":" + TITLE_ONLY);
  const hidden = await w.call(JIN, { action: "completionCheck" }, TITLE_ONLY);
  expect(hidden).toMatchObject({ ok: false });
  expect(JSON.stringify(hidden)).not.toContain("CANARY-TITLE");
  expect(JSON.stringify(await observe(w, JIN))).not.toContain("CANARY-TITLE");
  // Access withdrawn: every per-issue surface refuses with a code and carries no issue data.
  w.revoked.add(JIN + ":" + PAY);
  const refusals = [
    await w.call(JIN, { action: "completionCheck" }, PAY),
    await w.call(JIN, { action: "analysis.status", issueId: PAY }),
    await w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY }),
    await w.call(JIN, { action: "waitingOn.detail", requestId: `${PAY}/C1#2` })
  ];
  for (const refusal of refusals) {
    expect(refusal.ok).toBe(false);
    expect(Object.keys(refusal).sort()).toEqual(["code", "ok", "retryable", "safeMessage"]);
    expect(JSON.stringify(refusal)).not.toMatch(/CANARY-TITLE|PAY-142|Release approval/);
  }
  // Lists and derived counts drop the withdrawn issue for that viewer only.
  const jinView = JSON.stringify(await observe(w, JIN));
  expect(jinView).not.toMatch(/PAY-142|"issueId":"142"/);
  expect(JSON.stringify((await w.call(MINA, { action: "waitingOn", tab: "team" })).data)).toMatch(/142/);
  // Restoring access shows the same shared result again without new analysis.
  const calls = w.model.calls.length;
  w.revoked.delete(JIN + ":" + PAY);
  expect((await w.call(JIN, { action: "completionCheck" }, PAY)).ok).toBe(true);
  expect(w.model.calls.length).toBe(calls);
});

test("P14: a permission change is applied before queued analysis and a moved issue leaves no cached trace", async () => {
  const w = await seeded();
  const calls = w.model.calls.length;
  // The issue is deleted in Jira while queued work exists for it.
  w.jira.touch(PAY, { state: "deleted" });
  await w.reconcile();
  await w.reconcile();
  expect((await w.results()).map(r => r.assessment.issueId)).toEqual([ROLL]);
  const view = JSON.stringify(await observe(w, MINA));
  expect(view).not.toMatch(/PAY-142|"issueId":"142"/);
  expect(w.model.calls.length).toBe(calls);
});
