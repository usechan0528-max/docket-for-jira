import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { computeInsights, insightsDataQuality, type WorkSampleItem } from "../src/domain/insights/index";
import { combineTimelines, requestTimeline } from "../src/domain/requests/timeline";
import type { AssessedRequest } from "../src/domain/requests/types";
import type { Caller } from "../src/forge/hosts/common";
import { personalTaskFeed, type PersonalTaskFeedItem } from "../src/forge/hosts/task-feed";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace";
import { RevisionStore, schema } from "../src/forge/storage";
import { feedItemToSample, recordedAiRuns } from "../src/forge/studio-feed";
import { WorkspaceStore } from "../src/forge/workspace-store";
import { CoachView } from "../ui/coach/CoachView";

// Synthetic tasks, requests and accounts only. No Jira, model or network is used.
const T = (iso: string) => Date.parse(iso);
/** A due date without a time means the end of that day. */
const D = (date: string) => Date.parse(date + "T23:59:59.999Z");
const request = (patch: Partial<AssessedRequest> = {}): AssessedRequest => ({
  id: "10001/src-1#0", issueId: "10001", sourceId: "src-1", unit: 0, requesterId: "mina", responderIds: ["joon"],
  assignment: "single", kind: "review", deliverable: "Review the release notes", requestedAt: "2026-12-10T09:00:00Z",
  due: null, state: "waiting", reasons: [], risks: [], replyLinked: false, outcome: null, fulfilledBy: null, promisedDate: null,
  evidence: [], ...patch
} as AssessedRequest);
const evidence = (relation: string, createdAt: string, authorId = "joon") =>
  ({ sourceId: "c-" + createdAt, revision: "1", authorId, createdAt, quote: "q", relation }) as AssessedRequest["evidence"][number];

test("a request's first reply and its fulfilment come from different evidence and are never confused", () => {
  const acknowledged = request({ evidence: [evidence("third_party_claim", "2026-12-10T09:30:00Z", "lee"),
    evidence("acknowledgement", "2026-12-10T10:00:00Z"), evidence("fulfillment", "2026-12-11T09:00:00Z")], state: "fulfilled", fulfilledBy: "joon" });
  expect(requestTimeline(acknowledged)).toEqual({ requestId: acknowledged.id, requestedAtMs: T("2026-12-10T09:00:00Z"),
    firstResponseAtMs: T("2026-12-10T10:00:00Z"), fulfilledAtMs: T("2026-12-11T09:00:00Z"), dependencyKey: "responder:joon" });
  // A fulfilment claim that the evaluation did not accept is a reply, not a fulfilment.
  const disputed = request({ evidence: [evidence("fulfillment", "2026-12-10T12:00:00Z")], state: "needs_review" });
  expect(requestTimeline(disputed)).toMatchObject({ firstResponseAtMs: T("2026-12-10T12:00:00Z"), fulfilledAtMs: null });
  // Only a promise: answered, not fulfilled. Nobody named: no dependency.
  expect(requestTimeline(request({ responderIds: [], evidence: [evidence("promise", "2026-12-10T11:00:00Z")] })))
    .toMatchObject({ fulfilledAtMs: null, dependencyKey: null });
  // A task is fulfilled only when every linked request is.
  expect(combineTimelines([requestTimeline(acknowledged), requestTimeline(disputed)])).toMatchObject({
    requestedAtMs: T("2026-12-10T09:00:00Z"), fulfilledAtMs: null });
  expect(combineTimelines([])).toBeNull();
});

const item = (patch: Partial<PersonalTaskFeedItem> = {}): PersonalTaskFeedItem => ({
  taskId: "t1", accessVersion: 2, title: "Ship", description: "", status: "done", priority: null, startDate: null,
  dueDate: "2026-12-12", tags: [], checklist: [], estimateMinutes: null, recurrence: null, version: 3,
  updatedAt: "2026-12-12T08:00:00Z", createdAt: "2026-12-09T08:00:00Z", dueTime: null, planned: false, trackedMinutes: 0,
  timeEntries: [], analytics: { requestIds: [], dueHistory: null, edited: true }, ...patch
} as PersonalTaskFeedItem);

test("feed items become samples with unknown values kept unknown", () => {
  const known = { requests: new Map<string, AssessedRequest>(), aiRuns: new Set<string>() };
  // Edited with no recorded due history: the first due date is unknown, not the current one.
  expect(feedItemToSample(item(), "mina", known)).toMatchObject({ initialDueMs: null, initialDueKnown: false,
    currentDueMs: D("2026-12-12") });
  // A recorded first value is used.
  expect(feedItemToSample(item({ analytics: { requestIds: [], edited: true,
    dueHistory: [{ at: "2026-12-09T08:00:00Z", dueDate: "2026-12-10", dueTime: null }, { at: "2026-12-10T08:00:00Z", dueDate: "2026-12-12", dueTime: null }] } }),
  "mina", known)).toMatchObject({ initialDueMs: D("2026-12-10"), currentDueMs: D("2026-12-12"), initialDueKnown: true });
  // Never changed: the first due date is the current one.
  expect(feedItemToSample(item({ analytics: { requestIds: [], dueHistory: null, edited: false } }), "mina", known))
    .toMatchObject({ initialDueMs: D("2026-12-12"), initialDueKnown: true });
  // Linked requests that could not be read: their times are unknown, and say so.
  const linked = item({ analytics: { requestIds: ["10001/src-1#0"], dueHistory: null, edited: true } });
  expect(feedItemToSample(linked, "mina", { requests: null, aiRuns: null })).toMatchObject({ requestedAtMs: null,
    requestFactsKnown: false, aiEvidence: "unknown", aiAssisted: false });
  const read = new Map([["10001/src-1#0", request({ evidence: [evidence("acknowledgement", "2026-12-10T10:00:00Z")] })]]);
  expect(feedItemToSample(linked, "mina", { requests: read, aiRuns: new Set(["t1"]) })).toMatchObject({
    requestedAtMs: T("2026-12-10T09:00:00Z"), firstResponseAtMs: T("2026-12-10T10:00:00Z"), fulfilledAtMs: null,
    dependencyKey: "responder:joon", requestFactsKnown: true, aiEvidence: "recorded", aiAssisted: true });
});

test("only a current, valid AI run record marks a task as AI assisted", () => {
  const items = [item({ taskId: "a" }), item({ taskId: "b" }), item({ taskId: "c", accessVersion: 5 })];
  const runs = recordedAiRuns([
    { id: "r1", kind: "run", consumer: { teamId: "t" }, inputs: [{ taskId: "a", accessVersion: 2 }], value: null },
    { id: "r2", kind: "run", consumer: { teamId: "t" }, inputs: [{ taskId: "b", accessVersion: 2 }], value: null, invalidated: true },
    { id: "r3", kind: "search", consumer: { teamId: "t" }, inputs: [{ taskId: "b", accessVersion: 2 }], value: null },
    // Made before the owner changed access: no longer counts.
    { id: "r4", kind: "run", consumer: { teamId: "t" }, inputs: [{ taskId: "c", accessVersion: 4 }], value: null }
  ], items);
  expect([...runs]).toEqual(["a"]);
});

test("the AI comparison uses recorded evidence only and data quality reports what is unknown", () => {
  const base = (taskId: string, aiEvidence: WorkSampleItem["aiEvidence"]): WorkSampleItem => ({ taskId, ownerAccountId: "mina",
    createdAtMs: T("2026-12-10T00:00:00Z"), completedAtMs: null, planned: false, initialDueMs: null, currentDueMs: null,
    initialDueKnown: false, aiAssisted: aiEvidence === "recorded", aiEvidence, loggedIntervals: [] });
  const samples = [base("a", "recorded"), base("b", "recorded"), base("c", "recorded"), base("d", "none"), base("e", "none"),
    base("f", "unknown"), base("g", "unknown")];
  const result = computeInsights({ ownerAccountId: "mina", viewerAccountId: "mina", active: true, consentVersion: 1 },
    { startMs: T("2026-12-01T00:00:00Z"), endMs: T("2026-12-31T00:00:00Z") }, samples, { updatedAtMs: 1 });
  // Two unknowns are left out, so the "none" side is too small to compare.
  expect(result.metrics!.aiAssistance).toMatchObject({ assistedCount: 3, unassistedCount: 2, insufficientSample: true, estimatedMinutesSaved: null });
  expect(result.dataQuality).toMatchObject({ sampleSize: 7, aiEvidenceUnknown: 2, initialDueUnknown: 7, evidenceAvailable: true, completeness: 0 });
  expect(result.metrics!.currentPeriod.initialDueOnTimeRate).toBeNull();
  expect(insightsDataQuality([])).toMatchObject({ sampleSize: 0, completeness: null, evidenceAvailable: false });
});

test("real feed data flows into insights and the coach screen, and agents never receive the analytics facts", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = T("2026-12-18T01:00:00.000Z");
  const clock = { now: () => new Date(now += 1000).toISOString() };
  const teams = [{ teamId: "team-1", installationId: "inst", ownerId: "mina", scope: "personal" as const, active: true,
    members: [{ agentId: "agent-pm", role: "leader" as const, joinedAt: "2026-12-01T00:00:00.000Z" }] }];
  const directory = { team: async (_: string, id: string) => teams.find(t => t.teamId === id) ?? null,
    personalTeams: async (_: string, owner: string) => teams.filter(t => t.ownerId === owner) };
  const caller: Caller = { installationId: "inst", accountId: "mina", cloudId: "cloud-1", moduleKey: "docket-insights" };
  const deps: WorkspaceHostDeps = { revisions, clock, directory, runs: { async stopTask() {} },
    jira: () => ({ async workItems() { return { items: [], complete: true }; }, async canRead() { return true; } }),
    requests: { async requestsFor() { return []; } } };
  let n = 0;
  const host = async (payload: Record<string, unknown>) => {
    const result = await workspaceHost(deps, caller, { idempotencyKey: "idem-key-" + ++n, ...payload });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    return (result as { data: { id: string; version: number } }).data;
  };
  const created = await host({ action: "create", input: { title: "Release notes", dueDate: "2026-12-20" } });
  const shared = await host({ action: "setAccess", expectedVersion: created.version,
    input: { taskId: created.id, mode: "teams", teamIds: ["team-1"] } });

  const agentView = await personalTaskFeed({ revisions, clock, directory }, caller, { principal: { agentId: "agent-pm", teamId: "team-1" } });
  expect(JSON.stringify(agentView)).not.toContain("analytics");
  expect(await personalTaskFeed({ revisions, clock, directory }, caller,
    { principal: { agentId: "agent-pm", teamId: "team-1" }, ownerAnalytics: true })).toMatchObject({ ok: false });

  const page = await personalTaskFeed({ revisions, clock, directory }, caller, { requireActiveGrant: true, ownerAnalytics: true });
  if (!page.ok) throw Error("feed");
  const feedItem = page.data.items[0]!;
  // Since finish-claude the task store records the due value at creation (P15).
  expect(feedItem.analytics).toMatchObject({ requestIds: [], dueHistory: [expect.objectContaining({ dueDate: "2026-12-20" })], edited: true });

  // An AI run on record for this task at its current access version.
  const ledger = new WorkspaceStore(revisions, { installationId: "inst", area: "personal", ownerId: "mina" });
  const personal = { installationId: "inst", area: "personal" as const, ownerId: "mina" };
  await ledger.put(personal, { id: "run-1", kind: "run", consumer: { teamId: "team-1", agentId: "agent-pm" },
    inputs: [{ taskId: shared.id, accessVersion: feedItem.accessVersion }], value: null });
  const aiRuns = recordedAiRuns(await ledger.list(personal), page.data.items);
  const samples = page.data.items.map(i => feedItemToSample(i, "mina", { requests: new Map(), aiRuns }));
  expect(samples[0]).toMatchObject({ aiEvidence: "recorded", initialDueMs: D("2026-12-20"), currentDueMs: D("2026-12-20") });

  const insights = computeInsights({ ownerAccountId: "mina", viewerAccountId: "mina", active: true, consentVersion: 1 },
    { startMs: T("2026-11-20T00:00:00Z"), endMs: T("2026-12-19T00:00:00Z") }, samples, { updatedAtMs: now });
  const html = renderToStaticMarkup(<CoachView scopeLabel="Personal" density="comfortable" consentActive insights={insights}
    coachingPlan={{ mode: "Balanced", weeklyCap: 3, suggestions: [], observations: [], notes: [] } as never} goals={[]}
    onToggleConsent={() => undefined} onFeedback={() => undefined} onExport={() => undefined} />);
  expect(html).not.toContain("first due date unknown");
  expect(html).toContain("no linked requests with recorded times");
  expect(html).toContain("1 with a recorded AI run");
  expect(html).not.toContain("N/Am");
  // No request facts: the reply and fulfilment medians are unknown, not zero minutes.
  expect(html).toMatch(/First reply \/ Fulfilled \(median\)<\/th><td>Unknown \/ Unknown<\/td>/);
});
