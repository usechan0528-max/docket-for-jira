import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { ProjectResultStore } from "../src/forge/project-results";
import type { ResultStore } from "../src/forge/project/types";
import { RevisionStore } from "../src/forge/storage";

const scope = { area: "project", installationId: "install", projectId: "p" } as const;
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, params) => db.prepare(sql).get(...params) as {version: number; body: string} | undefined,
    write: async (sql, params) => Number(db.prepare(sql).run(...params).changes)
  });
  return { store: new ProjectResultStore(revisions, scope), db, revisions };
}

function first(issueId = "i", sourceVersion = 7): Parameters<ResultStore["commit"]>[0] {
  const requestId = "r-" + issueId;
  return {
    issueId, expectedResultVersion: 0,
    result: { sourceVersion, assessment: {
      installationId: "install", projectId: "p", issueId, issueKey: "P-42",
      jiraStatus: { name: "Done", category: "done" }, status: "current",
      fingerprint: "fingerprint", policyVersion: "policy", errors: [], dropped: [],
      interpreter: { role: "QA", modelVersion: "test" },
      requests: [{
        id: requestId, issueId, sourceId: "source", unit: 1, requesterId: "a", responderIds: ["b"],
        assignment: "single", kind: "approval", deliverable: "Release approval",
        requestedAt: "2026-12-01T00:00:00Z", due: null, state: "waiting", reasons: [], risks: [],
        replyLinked: false, outcome: null, fulfilledBy: null, promisedDate: null, evidence: []
      }]
    } },
    activity: [{ projectId: "p", issueId, requestId, change: "requested", from: "new",
      to: "waiting", policyVersion: "policy", actor: "agent", at: "2026-12-01T00:00:00Z" }]
  };
}

test("a project snapshot commits exactly one result and its corresponding activity together", async () => {
  const { store, db, revisions } = setup();
  const other = new ProjectResultStore(revisions, scope);
  const outcomes = await Promise.all([store.commit(first()), other.commit(first())]);
  expect(outcomes.filter(o => o.ok)).toHaveLength(1);
  expect((await other.get("i"))?.resultVersion).toBe(1);
  expect(await other.activity()).toMatchObject([{ id: "r-i@1", resultVersion: 1 }]);
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON docket_state BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  await expect(store.commit(first("j"))).rejects.toThrow("interrupted");
  expect(await other.get("j")).toBeNull();
  expect(await other.activity()).toHaveLength(1);
});

test("version and activity mismatches never write a partial result", async () => {
  const { store } = setup();
  const input = first();
  const row = input.activity[0]!;
  for (const activity of [[], [row, row], [{ ...row, issueId: "foreign" }], [{ ...row, projectId: "q" }]]) {
    expect((await store.commit({ ...input, activity })).ok).toBe(false);
  }
  expect(await store.list()).toEqual([]);
  await store.commit(input);
  expect((await store.commit({ ...first("i", 6), expectedResultVersion: 1, activity: [] })).ok).toBe(false);
  expect((await store.get("i"))?.sourceVersion).toBe(7);
});

test("deletion purges only the affected content and fences old readers across recreation", async () => {
  const { store, revisions, db } = setup();
  const stale = new ProjectResultStore(revisions, scope);
  expect(await stale.get("i")).toBeNull();
  await store.commit(first());
  await store.commit(first("j"));
  await store.remove("i");
  expect(JSON.stringify(db.prepare("SELECT body FROM docket_state").get())).not.toContain("r-i");
  expect(await store.activity()).toMatchObject([{issueId: "j"}]);
  expect(await store.list()).toMatchObject([{assessment: {issueId: "j"}}]);
  expect((await stale.commit(first())).ok).toBe(false);
  expect(await store.get("i")).toBeNull();
  expect((await store.commit(first("i", 5))).ok).toBe(false);
  expect(await store.commit(first("i", 8))).toMatchObject({ ok: true, resultVersion: 2 });
  expect((await stale.commit({ ...first("i", 9), expectedResultVersion: 1, activity: [] })).ok).toBe(false);
});

test("scope mismatch and access revocation suppress results and all derived counts", async () => {
  const { store, revisions } = setup();
  await store.commit(first());
  for (const other of [{ ...scope, projectId: "other" }, { ...scope, installationId: "other" }]) {
    const scoped = new ProjectResultStore(revisions, other);
    expect(await scoped.list()).toEqual([]);
    expect(await scoped.activity()).toEqual([]);
    expect((await scoped.commit(first())).ok).toBe(false);
  }
  let current = true;
  const reader = new ProjectResultStore(revisions, scope, () => current);
  const pending = reader.get("i");
  current = false;
  expect(await pending).toBeNull();
  expect(await reader.list()).toEqual([]);
  expect(await reader.activity()).toEqual([]);
  expect((await reader.commit(first("j"))).ok).toBe(false);
});

test("a repeated absent deletion cannot make an older empty observation valid again", async () => {
  const { store, revisions } = setup();
  const stale = new ProjectResultStore(revisions, scope);
  await store.remove("i");
  await store.remove("i");
  expect(await stale.get("i")).toBeNull();
  expect(await store.get("i")).toBeNull();
  expect((await store.commit(first())).ok).toBe(true);
  await store.remove("i");
  expect((await stale.commit(first("i", 9))).ok).toBe(false);
});

test("size limits leave the prior project snapshot intact", async () => {
  const { store } = setup();
  await store.commit(first());
  const large = first("j");
  large.result.assessment.fingerprint = "x".repeat(750_001);
  await expect(store.commit(large)).rejects.toThrow("CAPACITY_HELD");
  expect((await store.list()).map(r => r.assessment.issueId)).toEqual(["i"]);
  expect(await store.activity()).toMatchObject([{ issueId: "i" }]);
});
