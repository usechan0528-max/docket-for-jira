import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { computeInsights } from "../src/domain/insights/index";
import type { AssessedRequest } from "../src/domain/requests/types";
import { MAX_DUE_HISTORY, applyCommand, newTask, noAiAccess, recordDueChange } from "../src/domain/workspace/tasks";
import type { PersonalTask } from "../src/domain/workspace/types";
import type { Caller } from "../src/forge/hosts/common";
import { personalTaskFeed } from "../src/forge/hosts/task-feed";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace";
import { RevisionStore, schema } from "../src/forge/storage";
import { feedItemToSample, recordedAiRuns } from "../src/forge/studio-feed";
import { MAX_REQUEST_FACTS, studioRequestFacts } from "../src/forge/studio-request-facts";
import { WorkspaceStore } from "../src/forge/workspace-store";
import { CoachView } from "../ui/coach/CoachView";

// Synthetic tasks, requests and accounts only. No Jira, model or network is used.
const T = (iso: string) => Date.parse(iso);
const D = (date: string) => Date.parse(date + "T23:59:59.999Z");

const task = (patch: Partial<PersonalTask> = {}): PersonalTask => ({
  ...newTask({ id: "t1", installationId: "inst", ownerId: "mina", now: "2026-12-01T00:00:00.000Z", access: noAiAccess(),
    input: { title: "Ship", dueDate: "2026-12-10" } }), ...patch });

test("due history: created with its first value, actual changes only, removal kept, other edits preserve it", () => {
  const created = task();
  expect(created.dueHistory).toEqual([{ at: "2026-12-01T00:00:00.000Z", dueDate: "2026-12-10", dueTime: null }]);
  const moved = applyCommand(created, { type: "update", patch: { dueDate: "2026-12-12", dueTime: "17:00" } }, "2026-12-02T00:00:00.000Z");
  if (!moved.ok) throw Error(moved.message);
  // The same value again (a retried edit) and unrelated edits add nothing.
  const same = applyCommand(moved.value, { type: "update", patch: { dueDate: "2026-12-12", dueTime: "17:00", title: "Ship it" } },
    "2026-12-03T00:00:00.000Z");
  if (!same.ok) throw Error(same.message);
  const checked = applyCommand(same.value, { type: "checklist.add", text: "notes" }, "2026-12-04T00:00:00.000Z");
  if (!checked.ok) throw Error(checked.message);
  const removed = applyCommand(checked.value, { type: "update", patch: { dueDate: null, dueTime: null } }, "2026-12-05T00:00:00.000Z");
  if (!removed.ok) throw Error(removed.message);
  expect(removed.value.dueHistory).toEqual([
    { at: "2026-12-01T00:00:00.000Z", dueDate: "2026-12-10", dueTime: null },
    { at: "2026-12-02T00:00:00.000Z", dueDate: "2026-12-12", dueTime: "17:00" },
    { at: "2026-12-05T00:00:00.000Z", dueDate: null, dueTime: null }
  ]);
  expect(removed.value.dueHistoryPartial).toBeUndefined();
});

test("due history is bounded and always keeps the earliest known value", () => {
  let current = task();
  for (let day = 1; day <= MAX_DUE_HISTORY + 20; day++) {
    const next = applyCommand(current, { type: "update", patch: { dueDate: `2027-01-${String((day % 28) + 1).padStart(2, "0")}` } },
      new Date(T("2026-12-02T00:00:00Z") + day * 60_000).toISOString());
    if (next.ok) current = next.value;
  }
  expect(current.dueHistory).toHaveLength(MAX_DUE_HISTORY);
  expect(current.dueHistory![0]).toEqual({ at: "2026-12-01T00:00:00.000Z", dueDate: "2026-12-10", dueTime: null });
  expect(current.dueHistory!.at(-1)!.dueDate).toBe(current.dueDate);
});

test("older tasks: nothing earlier is invented", () => {
  const legacy = (edited: boolean) => {
    const t = task({ updatedAt: edited ? "2026-12-03T00:00:00.000Z" : "2026-12-01T00:00:00.000Z" });
    delete t.dueHistory;
    return t;
  };
  // Never edited: its creation value is known, so it is recorded with the creation time.
  const untouched = legacy(false);
  const after = { ...untouched, dueDate: "2026-12-20" };
  recordDueChange(untouched, after, "2026-12-04T00:00:00.000Z");
  expect(after.dueHistory).toEqual([{ at: "2026-12-01T00:00:00.000Z", dueDate: "2026-12-10", dueTime: null },
    { at: "2026-12-04T00:00:00.000Z", dueDate: "2026-12-20", dueTime: null }]);
  // Edited before recording began: the first value is unknown and the history says so.
  const edited = legacy(true);
  const later = { ...edited, dueDate: "2026-12-20" };
  recordDueChange(edited, later, "2026-12-04T00:00:00.000Z");
  expect(later).toMatchObject({ dueHistoryPartial: true, dueHistory: [{ at: "2026-12-04T00:00:00.000Z", dueDate: "2026-12-20", dueTime: null }] });
});

const assessed = (id: string, patch: Partial<AssessedRequest> = {}): AssessedRequest => ({
  id, issueId: id.split("/")[0]!, sourceId: "src", unit: 0, requesterId: "mina", responderIds: ["joon"], assignment: "single",
  kind: "review", deliverable: "Review", requestedAt: "2026-12-10T09:00:00Z", due: null, state: "waiting", reasons: [], risks: [],
  replyLinked: false, outcome: null, fulfilledBy: null, promisedDate: null, evidence: [], ...patch } as AssessedRequest);
const reply = (relation: string, createdAt: string, authorId = "joon") =>
  ({ sourceId: "c-" + createdAt, revision: "1", authorId, createdAt, quote: "q", relation }) as AssessedRequest["evidence"][number];

test("request facts are read as the owner now; unreadable, foreign or mismatched requests are absent", async () => {
  const calls: string[] = [];
  const access = new Map([["10001", { browse: true, projectId: "10" }], ["10002", { browse: false, projectId: "10" }]]);
  const facts = studioRequestFacts({
    issue: async (_account, issueId) => access.get(issueId) ?? null,
    detail: async (projectId, requestId) => {
      calls.push(projectId + ":" + requestId);
      // A host that answers for another request is never trusted.
      if (requestId === "10001/src#9") return assessed("10001/other#0");
      return requestId.startsWith("10001/") ? assessed(requestId) : null;
    }
  });
  const result = await facts({ accountId: "mina" }, ["10001/src#0", "10001/src#0", "10002/src#0", "not-an-id", "99999/src#0", "10001/src#9"]);
  expect([...result.keys()]).toEqual(["10001/src#0"]);
  // The hidden issue is never even looked up in the project.
  expect(calls).toEqual(["10:10001/src#0", "10:10001/src#9"]);
  // A permission read that fails is "could not tell", not "none".
  await expect(studioRequestFacts({ issue: async () => { throw Error("timeout"); }, detail: async () => null })(
    { accountId: "mina" }, ["10001/src#0"])).rejects.toThrow();
  // Bounded per snapshot.
  const many = Array.from({ length: MAX_REQUEST_FACTS + 5 }, (_, i) => `10001/src#${i}`);
  expect((await facts({ accountId: "mina" }, many)).size).toBe(MAX_REQUEST_FACTS - (many.slice(0, MAX_REQUEST_FACTS).includes("10001/src#9") ? 1 : 0));
});

async function workspace() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = T("2026-12-05T01:00:00.000Z");
  const clock = { now: () => new Date(now += 1000).toISOString(), set: (iso: string) => { now = T(iso); } };
  const teams = [{ teamId: "team-1", installationId: "inst", ownerId: "mina", scope: "personal" as const, active: true,
    members: [{ agentId: "agent-pm", role: "leader" as const, joinedAt: "2026-12-01T00:00:00.000Z" }] }];
  const directory = { team: async (_: string, id: string) => teams.find(t => t.teamId === id) ?? null,
    personalTeams: async (_: string, owner: string) => teams.filter(t => t.ownerId === owner) };
  const caller: Caller = { installationId: "inst", accountId: "mina", cloudId: "cloud-1", moduleKey: "docket-insights" };
  const deps: WorkspaceHostDeps = { revisions, clock, directory, runs: { async stopTask() {} },
    jira: () => ({ async workItems() { return { items: [], complete: true }; }, async canRead() { return true; } }),
    requests: { async requestsFor() { return []; } } };
  let n = 0;
  const host = async (payload: Record<string, unknown>, key = "idem-key-" + ++n) => {
    const result = await workspaceHost(deps, caller, { idempotencyKey: key, ...payload });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    return (result as { data: { id: string; version: number; dueHistory?: unknown[] } }).data;
  };
  const make = async (title: string, input: Record<string, unknown>, requestIds: string[] = []) => {
    let t = await host({ action: "create", input: { title, ...input } });
    t = await host({ action: "setAccess", expectedVersion: t.version, input: { taskId: t.id, mode: "teams", teamIds: ["team-1"] } });
    if (requestIds.length) t = await host({ action: "command", taskId: t.id, expectedVersion: t.version, command: { type: "link", requestIds } });
    return t;
  };
  return { revisions, clock, directory, caller, host, make };
}

test("due history survives the real workspace store, including a retried command", async () => {
  const w = await workspace();
  const t = await w.make("Plan", { dueDate: "2026-12-10" });
  const moved = await w.host({ action: "command", taskId: t.id, expectedVersion: t.version,
    command: { type: "update", patch: { dueDate: "2026-12-14" } } }, "retry-key");
  // The same request delivered twice (same idempotency key) records nothing new.
  const replay = await w.host({ action: "command", taskId: t.id, expectedVersion: t.version,
    command: { type: "update", patch: { dueDate: "2026-12-14" } } }, "retry-key");
  expect(replay.version).toBe(moved.version);
  expect(moved.dueHistory).toHaveLength(2);
  const page = await personalTaskFeed({ revisions: w.revisions, clock: w.clock, directory: w.directory }, w.caller,
    { requireActiveGrant: true, ownerAnalytics: true });
  if (!page.ok) throw Error("feed");
  expect(page.data.items[0]!.analytics).toMatchObject({ dueHistoryPartial: false,
    dueHistory: [expect.objectContaining({ dueDate: "2026-12-10" }), expect.objectContaining({ dueDate: "2026-12-14" })] });
  // Agents never see the owner-only analytics, including the history.
  const agent = await personalTaskFeed({ revisions: w.revisions, clock: w.clock, directory: w.directory }, w.caller,
    { principal: { agentId: "agent-pm", teamId: "team-1" } });
  expect(JSON.stringify(agent)).not.toContain("dueHistory");
});

test("connected data reaches the rendered Work Insights screen with unknowns kept unknown", async () => {
  const w = await workspace();
  // Three tasks moved their due date, one kept it; each waits on requests.
  const a = await w.make("A", { dueDate: "2026-12-10" }, ["10001/a#0"]);
  await w.host({ action: "command", taskId: a.id, expectedVersion: a.version, command: { type: "update", patch: { dueDate: "2026-12-16" } } });
  const b = await w.make("B", { dueDate: "2026-12-12" }, ["10001/b#0"]);
  await w.make("C", { dueDate: "2026-12-12" }, ["10002/c#0"]);
  await w.make("D", { dueDate: "2026-12-13" }, ["10003/d#0"]);
  void b;

  // Overlapping waits on the same responder; one revoked issue; one answered and fulfilled.
  const requests = new Map<string, AssessedRequest>([
    ["10001/a#0", assessed("10001/a#0", { requestedAt: "2026-12-10T09:00:00Z",
      evidence: [reply("acknowledgement", "2026-12-10T11:00:00Z"), reply("fulfillment", "2026-12-11T09:00:00Z")],
      state: "fulfilled", fulfilledBy: "joon" })],
    ["10001/b#0", assessed("10001/b#0", { requestedAt: "2026-12-10T10:00:00Z", evidence: [reply("promise", "2026-12-10T12:00:00Z")] })],
    ["10003/d#0", assessed("10003/d#0", { requestedAt: "2026-12-11T08:00:00Z", responderIds: ["lee"] })]
  ]);
  const revoked = new Set(["10002"]);
  const facts = studioRequestFacts({
    issue: async (_account, issueId) => ({ browse: !revoked.has(issueId), projectId: "10" }),
    detail: async (_project, requestId) => requests.get(requestId) ?? null
  });

  const render = async (consentActive = true) => {
    const page = await personalTaskFeed({ revisions: w.revisions, clock: w.clock, directory: w.directory }, w.caller,
      { requireActiveGrant: true, ownerAnalytics: true });
    if (!page.ok) throw Error("feed");
    const ids = [...new Set(page.data.items.flatMap(i => i.analytics?.requestIds ?? []))];
    const read = await facts({ accountId: "mina" }, ids);
    const ledger = new WorkspaceStore(w.revisions, { installationId: "inst", area: "personal", ownerId: "mina" });
    const aiRuns = recordedAiRuns(await ledger.list({ installationId: "inst", area: "personal", ownerId: "mina" }), page.data.items);
    const samples = page.data.items.map(i => feedItemToSample(i, "mina", { requests: read, aiRuns }));
    const insights = computeInsights({ ownerAccountId: "mina", viewerAccountId: "mina", active: consentActive, consentVersion: 1 },
      { startMs: T("2026-11-20T00:00:00Z"), endMs: T("2026-12-19T00:00:00Z") }, samples, { updatedAtMs: 1 });
    const html = renderToStaticMarkup(<CoachView scopeLabel="Personal" density="comfortable" consentActive={consentActive} insights={insights}
      coachingPlan={{ mode: "Balanced", weeklyCap: 3, suggestions: [], observations: [], notes: [] } as never} goals={[]}
      onToggleConsent={() => undefined} onFeedback={() => undefined} onExport={() => undefined} />);
    return { samples, insights, html };
  };

  const { samples, insights, html } = await render();
  const byTitle = (id: string) => samples.find(s => s.taskId === id)!;
  // Original versus current due date.
  expect(byTitle(a.id)).toMatchObject({ initialDueMs: D("2026-12-10"), currentDueMs: D("2026-12-16"), dueChangeCount: 1, initialDueKnown: true });
  // The revoked request is absent: its task's request times are unknown, not zero.
  expect(samples.filter(s => s.requestFactsKnown === false)).toHaveLength(1);
  const period = insights.metrics!.currentPeriod;
  expect(period).toMatchObject({ deadlineChangedCount: 1, deadlineChangeUnknownCount: 0, responseSampleCount: 2,
    fulfillmentSampleCount: 1, openUnansweredCount: 1 });
  // Waits 09:00–11:00 and 10:00–12:00 overlap: 3 hours counted once, plus the still-open wait from 12-11 08:00 to period end.
  expect(period.waitingMinutesUnion).toBe(180 + Math.round((T("2026-12-19T00:00:00Z") - T("2026-12-11T08:00:00Z")) / 60_000));
  expect(period.recurringBottlenecks).toEqual([expect.objectContaining({ dependencyKey: "responder:joon", count: 2 })]);
  expect(html).toContain("Due date changed</th><td>1 task of 4</td>");
  expect(html).toContain("2 replies / 1 fulfilment · too few to compare");
  expect(html).toContain("1 still waiting");
  expect(html).toContain("1 dependency (2 tasks)");
  expect(html).toContain("request times unavailable for 1");
  // Who the dependency is never appears on the screen, and nobody is ranked.
  expect(html).not.toContain("joon");
  expect(html).not.toMatch(/rank|score/i);
  // No AI run on record: compared as not assisted, never inferred from the team existing.
  expect(insights.metrics!.aiAssistance).toMatchObject({ assistedCount: 0, unassistedCount: 4, insufficientSample: true });

  // Permission withdrawal on another issue removes its facts at the next read.
  revoked.add("10001");
  const after = await render();
  expect(after.samples.filter(s => s.requestFactsKnown === false)).toHaveLength(3);
  expect(after.insights.metrics!.currentPeriod.recurringBottlenecks).toEqual([]);
  expect(after.html).not.toContain("1 dependency");

  // Consent withdrawn: no metrics at all.
  const withdrawn = await render(false);
  expect(withdrawn.insights.metrics).toBeNull();
  expect(withdrawn.html).toContain("Consent required");
  expect(withdrawn.html).not.toContain("Due date changed");
});

test("missing data: an older edited task without history shows its due-date changes as unknown", () => {
  const sample = feedItemToSample({ taskId: "old", accessVersion: 1, title: "Old", description: "", status: "open", priority: null,
    startDate: null, dueDate: "2026-12-12", tags: [], checklist: [], estimateMinutes: null, recurrence: null, version: 4,
    updatedAt: "2026-12-12T08:00:00Z", createdAt: "2026-12-09T08:00:00Z", dueTime: null, planned: false, trackedMinutes: 0,
    timeEntries: [], analytics: { requestIds: [], dueHistory: null, edited: true, dueHistoryPartial: false } } as never,
  "mina", { requests: new Map(), aiRuns: null });
  expect(sample).toMatchObject({ initialDueMs: null, initialDueKnown: false, dueChangeCount: null, aiEvidence: "unknown" });
  const partial = feedItemToSample({ taskId: "p", accessVersion: 1, title: "P", description: "", status: "open", priority: null,
    startDate: null, dueDate: "2026-12-20", tags: [], checklist: [], estimateMinutes: null, recurrence: null, version: 5,
    updatedAt: "2026-12-12T08:00:00Z", createdAt: "2026-12-09T08:00:00Z", dueTime: null, planned: false, trackedMinutes: 0,
    timeEntries: [], analytics: { requestIds: [], edited: true, dueHistoryPartial: true,
      dueHistory: [{ at: "2026-12-12T08:00:00Z", dueDate: "2026-12-20", dueTime: null }] } } as never,
  "mina", { requests: new Map(), aiRuns: new Set() });
  expect(partial).toMatchObject({ initialDueMs: null, initialDueKnown: false, dueChangeCount: null, aiEvidence: "none" });
  const result = computeInsights({ ownerAccountId: "mina", viewerAccountId: "mina", active: true, consentVersion: 1 },
    { startMs: T("2026-12-01T00:00:00Z"), endMs: T("2026-12-19T00:00:00Z") }, [sample, partial], { updatedAtMs: 1 });
  const html = renderToStaticMarkup(<CoachView scopeLabel="Personal" density="comfortable" consentActive insights={result}
    coachingPlan={{ mode: "Balanced", weeklyCap: 3, suggestions: [], observations: [], notes: [] } as never} goals={[]}
    onToggleConsent={() => undefined} onFeedback={() => undefined} onExport={() => undefined} />);
  expect(html).toContain("Due date changed</th><td>Unknown (not recorded)</td>");
  expect(html).toContain("First reply / Fulfilled (median)</th><td>Unknown / Unknown</td>");
});

test("AI-assisted comparison counts recorded runs only and keeps unknown apart", () => {
  const base = (taskId: string, aiEvidence: "recorded" | "none" | "unknown", minutes: number) => ({ taskId, ownerAccountId: "mina",
    createdAtMs: T("2026-12-10T00:00:00Z"), completedAtMs: null, planned: false, initialDueMs: null, currentDueMs: null,
    aiAssisted: aiEvidence === "recorded", aiEvidence, dueChangeCount: 0,
    loggedIntervals: [{ startMs: T("2026-12-10T09:00:00Z"), endMs: T("2026-12-10T09:00:00Z") + minutes * 60_000 }] });
  const samples = [base("a", "recorded", 30), base("b", "recorded", 30), base("c", "recorded", 30),
    base("d", "none", 60), base("e", "none", 60), base("f", "none", 60), base("g", "unknown", 600)];
  const result = computeInsights({ ownerAccountId: "mina", viewerAccountId: "mina", active: true, consentVersion: 1 },
    { startMs: T("2026-12-01T00:00:00Z"), endMs: T("2026-12-19T00:00:00Z") }, samples, { updatedAtMs: 1 });
  // The unknown task's 600 minutes would distort either side; it is left out.
  expect(result.metrics!.aiAssistance).toEqual({ assistedCount: 3, unassistedCount: 3, insufficientSample: false, estimatedMinutesSaved: 90 });
  expect(result.dataQuality).toMatchObject({ aiEvidenceUnknown: 1 });
});
