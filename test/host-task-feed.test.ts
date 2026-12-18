import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import type { Caller } from "../src/forge/hosts/common";
import { personalTaskFeed, type PersonalTaskFeedPage } from "../src/forge/hosts/task-feed";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace";
import { RevisionStore, schema } from "../src/forge/storage";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { fakeDirectory, fakeRunControl } from "./fixtures/workspace-scenario.mjs";

const INSTALL = "inst-1";
const USER = "acct-user";
const OTHER = "acct-other";
const TEAM = "team-user";
const AGENT = { agentId: "agent-pm", teamId: TEAM };
const who = (accountId = USER): Caller => ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "docket-insights" });

let seq = 0;
const key = () => `idem-key-${++seq}`;

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = Date.parse("2026-12-18T01:00:00.000Z");
  const clock = { now: () => new Date(now += 1000).toISOString() };
  const directory = fakeDirectory([{
    teamId: TEAM, installationId: INSTALL, ownerId: USER, scope: "personal", active: true,
    members: [{ agentId: "agent-pm", role: "leader", joinedAt: "2026-12-01T00:00:00.000Z" }]
  }]);
  const ws: WorkspaceHostDeps = {
    revisions, clock, directory, runs: fakeRunControl(),
    jira: () => ({ async workItems() { return { items: [], complete: true }; }, async canRead() { return true; } }),
    requests: { async requestsFor() { return []; } }
  };
  const host = async (payload: unknown, caller = who()) => {
    const result = await workspaceHost(ws, caller, payload);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    return (result as { data: { id: string; version: number } }).data;
  };
  const create = (input: object, caller = who()) => host({ action: "create", idempotencyKey: key(), input }, caller);
  const share = (task: { id: string; version: number }, mode = "teams") => host({ action: "setAccess", idempotencyKey: key(),
    expectedVersion: task.version, input: { taskId: task.id, mode, ...(mode === "teams" ? { teamIds: [TEAM] } : {}) } });
  const feed = async (caller: Caller | null = who(), query = {}) => personalTaskFeed({ revisions, clock, directory }, caller, query);
  return { host, create, share, feed };
}

const page = (result: unknown) => {
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  return (result as { data: PersonalTaskFeedPage }).data;
};

test("the feed returns only the owner's AI-shared tasks with time entries and protected fields removed", async () => {
  const env = setup();
  await env.create({ title: "Not shared" });
  let shared = await env.share(await env.create({ title: "Shared plan", notes: "PRIVATE NOTE" }));
  shared = await env.host({ action: "command", idempotencyKey: key(), expectedVersion: shared.version, taskId: shared.id,
    command: { type: "time.add", start: "2026-12-17T00:00:00.000Z", end: "2026-12-17T00:45:00.000Z" } });
  await env.create({ title: "Other owner task" }, who(OTHER));

  const mine = page(await env.feed());
  expect(mine.items.map(i => i.title)).toEqual(["Shared plan"]);
  expect(mine.counts).toEqual({ tasks: 1, open: 1, done: 0, timeEntries: 1, trackedMinutes: 45 });
  expect(mine.items[0]!.timeEntries).toEqual([expect.objectContaining({ source: "manual", minutes: 45 })]);
  expect(JSON.stringify(mine)).not.toContain("PRIVATE NOTE");
  expect(page(await env.feed(who(OTHER))).counts.tasks).toBe(0);
  expect(await env.feed(null)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });

  expect(page(await env.feed(who(), { principal: AGENT })).counts.tasks).toBe(1);
  expect(page(await env.feed(who(), { principal: { agentId: "agent-stranger", teamId: TEAM } })).counts.tasks).toBe(0);
});

test("revocation and deletion remove items and recompute counts and the fingerprint", async () => {
  const env = setup();
  const a = await env.share(await env.create({ title: "A" }));
  const b = await env.share(await env.create({ title: "B" }));
  const before = page(await env.feed());
  expect(before.counts.tasks).toBe(2);

  await env.share(a, "none");
  const revoked = page(await env.feed());
  expect(revoked.items.map(i => i.title)).toEqual(["B"]);
  expect(revoked.counts.tasks).toBe(1);
  expect(revoked.fingerprint).not.toBe(before.fingerprint);

  await env.host({ action: "command", idempotencyKey: key(), expectedVersion: b.version, taskId: b.id, command: { type: "delete" } });
  const empty = page(await env.feed());
  expect(empty).toMatchObject({ items: [], counts: { tasks: 0, timeEntries: 0, trackedMinutes: 0 }, nextCursor: null });
});

test("pages are ordered by update time with an opaque cursor; counts cover every shared task", async () => {
  const env = setup();
  for (const title of ["One", "Two", "Three"]) await env.share(await env.create({ title }));
  const first = page(await env.feed(who(), { limit: 2 }));
  expect(first.items.map(i => i.title)).toEqual(["One", "Two"]);
  expect(first.counts.tasks).toBe(3);
  const second = page(await env.feed(who(), { limit: 2, cursor: first.nextCursor }));
  expect(second.items.map(i => i.title)).toEqual(["Three"]);
  expect(second.nextCursor).toBeNull();
  const since = page(await env.feed(who(), { since: first.items[1]!.updatedAt }));
  expect(since.items.map(i => i.title)).toEqual(["Two", "Three"]);
  expect(since.counts.tasks).toBe(3);
  expect(await env.feed(who(), { cursor: "not-a-cursor" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  expect(await env.feed(who(), { limit: 0 })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
});
