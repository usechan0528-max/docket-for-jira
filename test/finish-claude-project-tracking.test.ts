import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { ProjectRecords, fencedStore, mergePersonal, mergeTracking, projectHost, type ProjectHostDeps } from "../src/forge/hosts/project";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
// @ts-expect-error JavaScript fixtures without type declarations.
import { at, comment, C1, JIN, MINA, SCRIPT, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error JavaScript fixtures without type declarations.
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";

// Fake Jira, a scripted model and synthetic issues only. No site, model or Jira write is used.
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
  const grant: { on: boolean; hold: Promise<void> | null } = { on: true, hold: null };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async projectId => {
      const on = grant.on, hold = grant.hold;
      grant.hold = null;
      if (hold) await hold;
      return on && projectId === PROJECT ? { jira: jira as any } : null;
    }
  };
  const host: ProjectHostDeps = {
    revisions, interpreter: model, budget: fakeBudget(), clock: clock.now, jira: () => jira as any,
    permissions: {
      project: async account => ({ browse: true, admin: account === MINA }),
      issue: async (_account, id) => jira.issues.get(id)?.state === "present" ? { projectId: PROJECT, issueKey: id, browse: true } : null
    }
  };
  const call = (accountId: string, payload: unknown) => projectHost(host,
    { installationId: INSTALL, accountId, cloudId: "cloud", projectId: PROJECT, moduleKey: "docket-project" }, payload);
  const event = (type: string, issueId: string) => projectEventHandler(events,
    { eventType: "avi:jira:" + type, issue: { id: issueId, fields: { project: { id: PROJECT } } } });
  const reconcile = () => projectEventHandler(events, { type: "reconcile" });
  const parked = async () => (await new ProjectRecords(revisions, INSTALL, PROJECT).tracking()).value.parked.map(p => p.issueId).sort();
  const enable = async () => {
    const view: any = await call(MINA, { action: "settings.view" });
    expect(((await call(MINA, { action: "settings.update", expectedVersion: view.data.version, enabled: true })) as any).ok).toBe(true);
  };
  return { revisions, clock, jira, model, grant, event, reconcile, parked, enable, call };
}

test("a park saved after a concurrent replay does not bring the replayed event back", async () => {
  const w = world();
  w.jira.add(PAY, { category: "done", sources: [C1] });
  w.jira.add("401", { sources: [comment("A1", "401", "09:00", JIN, "Alpha")] });
  await w.enable();
  w.grant.on = false;
  await w.event("commented:issue", PAY);
  expect(await w.parked()).toEqual([PAY]);

  // An event for 401 reads tracking, then waits for its grant check while a replay with a grant consumes PAY.
  let release!: () => void;
  w.grant.hold = new Promise<void>(resolve => { release = resolve; });
  const parking = w.event("created:issue", "401");
  await new Promise(resolve => setTimeout(resolve, 0));
  w.grant.on = true;
  expect(await w.reconcile()).toEqual([{ projectId: PROJECT, outcome: "processed" }]);
  expect(await w.parked()).toEqual([]);
  w.grant.on = false;
  release();
  expect(await parking).toEqual([{ projectId: PROJECT, outcome: "parked" }]);
  // Only the new event is parked; PAY was already replayed and is not queued twice.
  expect(await w.parked()).toEqual(["401"]);
});

test("a user action saved after a concurrent replay does not bring the replayed events back", async () => {
  const w = world();
  w.jira.add(PAY, { category: "done", sources: [C1] });
  await w.enable();
  await w.reconcile();
  w.grant.on = false;
  await w.event("commented:issue", PAY);
  expect(await w.parked()).toEqual([PAY]);

  // An analyze-now action and a replay race; whichever saves last, the consumed park stays consumed.
  w.grant.on = true;
  const results = await Promise.all([w.call(JIN, { action: "analysis.analyzeNow", issueId: PAY }), w.reconcile()]);
  expect(results[1]).toEqual([{ projectId: PROJECT, outcome: "processed" }]);
  expect(await w.parked()).toEqual([]);
});

test("one person's hide in one tab and unhide in another are both kept", () => {
  const base = { hidden: ["142/C1#1", "142/C1#2"], previews: {}, pendingRestore: null };
  // Tab A hid C3#1 and saved first; tab B, still on the earlier record, unhides C1#2.
  const latest = { hidden: ["142/C1#1", "142/C1#2", "142/C3#1"], previews: { t: { key: "k", baseVersion: 1 } }, pendingRestore: null };
  const mine = { hidden: ["142/C1#1"], previews: {}, pendingRestore: null };
  expect(mergePersonal(base, mine, latest)).toEqual({ hidden: ["142/C1#1", "142/C3#1"],
    previews: { t: { key: "k", baseVersion: 1 } }, pendingRestore: null });
  // A preview this tab removed stays removed; one it did not touch stays.
  const withPreview = { ...base, previews: { a: { key: "x", baseVersion: 2 } } };
  expect(mergePersonal(withPreview, { ...withPreview, previews: {} },
    { ...withPreview, previews: { a: { key: "x", baseVersion: 2 }, b: { key: "y", baseVersion: 3 } } }).previews)
    .toEqual({ b: { key: "y", baseVersion: 3 } });
  expect(mergePersonal(base, mine, null)).toBe(mine);
});

test("policy previews leave the shared interpretation cache as it was", async () => {
  const w = world();
  w.jira.add(PAY, { category: "done", sources: [C1] });
  await w.enable();
  await w.reconcile();
  const records = new ProjectRecords(w.revisions, INSTALL, PROJECT);
  const before = (await records.cache()).value;
  expect(Object.keys(before)).toEqual([PAY]);
  const calls = w.model.calls.length;
  for (const text of ["Draft one: treat QA sign-off as fulfilled.", "Draft two: require a linked build."]) {
    const preview: any = await w.call(MINA, { action: "policy.preview", draft: { text, rules: {} } });
    expect(preview.ok).toBe(true);
  }
  // The drafts were interpreted (and counted), but the live policy's cached interpretation is untouched.
  expect(w.model.calls.length).toBeGreaterThan(calls);
  expect((await records.cache()).value).toEqual(before);
});

test("a label exclusion made while a run is in flight refuses that run's commits", async () => {
  const w = world();
  await w.enable();
  const records = new ProjectRecords(w.revisions, INSTALL, PROJECT);
  const start = (await records.settings(w.clock.now)).value;
  const store = fencedStore(records, start, w.clock.now, { allowRemove: false });
  const view: any = await w.call(MINA, { action: "settings.view" });
  expect(((await w.call(MINA, { action: "settings.update", expectedVersion: view.data.version, excludedLabels: ["confidential"] })) as any).ok)
    .toBe(true);
  expect(await store.commit({} as never)).toEqual({ ok: false, reason: "version_conflict" });
});

test("a replay removes only the parks it consumed, not a newer park of the same issue", () => {
  const base = { runtime: null, parked: [{ issueId: PAY, kind: "changed" as const, token: "a" }] };
  // Another event for PAY was parked after this replay read the record.
  const latest = { runtime: null, parked: [{ issueId: PAY, kind: "changed" as const, token: "b" }] };
  expect(mergeTracking(base, { runtime: null, parked: [] }, latest, base.parked).parked)
    .toEqual([{ issueId: PAY, kind: "changed", token: "b" }]);
  // The consumed park itself is gone, and so is a legacy park without a token.
  expect(mergeTracking(base, { runtime: null, parked: [] }, base, base.parked).parked).toEqual([]);
  const legacy = { runtime: null, parked: [{ issueId: PAY, kind: "changed" as const }] };
  expect(mergeTracking(legacy, { runtime: null, parked: [] }, legacy, legacy.parked).parked).toEqual([]);
});
