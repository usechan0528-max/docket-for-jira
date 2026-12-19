import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { MIN_COACH_SAMPLE, buildCoachBrief } from "../src/domain/coach";
import { computeInsights, type WorkSampleItem } from "../src/domain/insights";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic work samples only. No Jira or model is called.
const NOW = Date.parse("2026-12-19T09:00:00Z");
const HOUR = 3_600_000, DAY = 24 * HOUR;
const consent = { ownerAccountId: "mina", viewerAccountId: "mina", active: true, consentVersion: 1 };
const period = { startMs: NOW - 30 * DAY, endMs: NOW };
const sample = (i: number, over: Partial<WorkSampleItem> = {}): WorkSampleItem => ({ taskId: "t" + i, ownerAccountId: "mina",
  createdAtMs: NOW - (i + 1) * DAY, completedAtMs: NOW - i * DAY, planned: true, initialDueMs: NOW + DAY, currentDueMs: NOW + DAY,
  aiAssisted: false, loggedIntervals: [], ...over });
const metricsOf = (samples: WorkSampleItem[]) => computeInsights(consent, period, samples, { updatedAtMs: NOW }).metrics!;

test("waiting time counts overlapping waits once and reports how many samples each median rests on", () => {
  const start = NOW - 5 * DAY;
  const metrics = metricsOf([
    sample(1, { requestedAtMs: start, firstResponseAtMs: start + 4 * HOUR, fulfilledAtMs: start + 6 * HOUR }),
    // Overlaps the first wait for three hours.
    sample(2, { requestedAtMs: start + HOUR, firstResponseAtMs: start + 5 * HOUR }),
    // Separate wait that is still open: counted up to the end of the period.
    sample(3, { requestedAtMs: NOW - 2 * HOUR }),
    sample(4)
  ]).currentPeriod;
  expect(metrics.waitingMinutesUnion).toBe(5 * 60 + 2 * 60);
  expect(metrics.responseSampleCount).toBe(2);
  expect(metrics.fulfillmentSampleCount).toBe(1);
  expect(metrics.openUnansweredCount).toBe(1);
  expect(metrics.medianResponseMinutes).toBe(240);
});

test("with too few samples the brief says so and recommends nothing", () => {
  const brief = buildCoachBrief(metricsOf([sample(1, { completedAtMs: null, currentDueMs: NOW - DAY }), sample(2, { planned: false })]), { periodDays: 30 });
  expect(brief).toMatchObject({ sufficient: false, minSample: MIN_COACH_SAMPLE, period: { days: 30, sampleSize: 2 }, inferences: [], recommendations: [] });
  // What was counted is still shown as plain observations.
  expect(brief.observations.length).toBeGreaterThan(0);
  expect(brief.guarantees).toEqual({ ranksPeople: false, sharedWithManager: false, changesMemory: false, changesPermissions: false,
    changesSchedule: false });
});

test("observations are facts with their sample size, inferences are labelled, and recommendations cite both", () => {
  const start = NOW - 10 * DAY;
  const samples: WorkSampleItem[] = [
    ...[1, 2, 3, 4].map(i => sample(i, { completedAtMs: null, currentDueMs: NOW - DAY })),               // overdue
    ...[5, 6, 7, 8, 9].map(i => sample(i, { planned: false })),                                           // unplanned
    ...[10, 11, 12].map(i => sample(i, { dependencyKey: "vendor-signoff" })),                              // same blocker
    ...[13, 14, 15, 16, 17].map(i => sample(i, { requestedAtMs: start + i * HOUR, firstResponseAtMs: start + i * HOUR + 6 * HOUR })),
    ...[18, 19, 20].map(i => sample(i, { loggedIntervals: [{ startMs: Date.parse("2026-12-15T09:10:00Z") + i * 60_000, endMs: Date.parse("2026-12-15T09:50:00Z") + i * 60_000 }] }))
  ];
  const brief = buildCoachBrief(metricsOf(samples), { periodDays: 30 });
  expect(brief.sufficient).toBe(true);
  expect(brief.period).toEqual({ days: 30, sampleSize: 20 });

  const observation = (metric: string) => brief.observations.find(o => o.metric === metric)!;
  expect(observation("overdue")).toMatchObject({ value: 4, sampleSize: 20 });
  expect(observation("unplanned_share")).toMatchObject({ value: 25, sampleSize: 20 });
  expect(observation("response_wait")).toMatchObject({ value: 360, sampleSize: 5 });
  expect(observation("repeated_blocker")).toMatchObject({ value: 3, sampleSize: 20 });
  expect(observation("repeated_blocker").sampleTaskIds).toEqual(["t10", "t11", "t12"]);
  // An observation never contains a judgement.
  for (const item of brief.observations) expect(item.statement).not.toMatch(/should|too |poor|slow|better|worse/i);

  // Every inference names what it rests on and is marked as an inference.
  expect(brief.inferences.length).toBeGreaterThan(0);
  for (const item of brief.inferences) {
    expect(item.kind).toBe("inference");
    expect(item.basedOn.length).toBeGreaterThan(0);
    expect(item.basedOn.every(id => brief.observations.some(o => o.id === id))).toBe(true);
    expect(["low", "medium"]).toContain(item.confidence);
  }
  const kinds = brief.recommendations.map(r => r.kind);
  expect(kinds).toEqual(expect.arrayContaining(["scheduling", "follow_up", "focus"]));
  for (const item of brief.recommendations) {
    expect(item.requiresConfirmation).toBe(true);
    expect(item.basedOn.every(id => brief.observations.some(o => o.id === id))).toBe(true);
  }
  // Nothing compares the person with anyone else.
  expect(JSON.stringify([brief.observations, brief.inferences, brief.recommendations, brief.notes])).not.toMatch(/rank|percentile|team average|other people|colleague/i);
});

test("a metric with too few of its own samples is observed but not used for advice", () => {
  const start = NOW - 10 * DAY;
  const samples = [...Array.from({ length: 6 }, (_, i) => sample(i + 1)),
    sample(7, { requestedAtMs: start, firstResponseAtMs: start + 9 * HOUR })];
  const brief = buildCoachBrief(metricsOf(samples), { periodDays: 30 });
  expect(brief.sufficient).toBe(true);
  expect(brief.observations.find(o => o.metric === "response_wait")).toMatchObject({ value: 540, sampleSize: 1 });
  expect(brief.recommendations.some(r => r.kind === "follow_up")).toBe(false);
  expect(brief.notes).toContain("Response time is based on 1 request, which is too few to draw a conclusion.");
});

function world(samples: () => WorkSampleItem[]) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const state = { now: NOW };
  const host = (accountId: string) => new TrackCPersistentHost(revisions, { nowMs: () => state.now, ports: {
    taskSnapshot: async () => ({ fingerprint: "f", tasks: [], samples: samples().map(s => ({ ...s, ownerAccountId: accountId })) }) } });
  const as = (accountId = "mina") => (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(host(accountId), { scopeType: "personal", ownerAccountId: accountId, installationId: "inst" },
      { accountId, installationId: "inst" }, name, fields, async () => true);
  return { as, call: as(), state, raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

test("the brief needs consent, and coach settings accept quiet hours, a custom frequency and goals", async () => {
  const { call } = world(() => Array.from({ length: 8 }, (_, i) => sample(i + 1, { completedAtMs: null, currentDueMs: NOW - DAY })));
  expect(await call("coach.brief")).toEqual({ status: "consent_required" });
  await expect(call("coach.settings", { mode: "Light" })).rejects.toThrow();

  await call("insights.consent", { active: true });
  const brief = await call("coach.brief");
  expect(brief).toMatchObject({ status: "ok", sufficient: true, period: { days: 30, sampleSize: 8 } });
  expect(brief.recommendations.some((r: any) => r.kind === "scheduling")).toBe(true);

  const saved = await call("coach.settings", { mode: "Custom", customWeeklyCap: 2, quietHoursUtc: { startHour: 22, endHour: 7 },
    goals: [{ goalId: "g1", title: "Fewer overdue items", baselineValue: 8, targetValue: 3, checkInDate: "2027-01-15" }] });
  expect(saved).toMatchObject({ mode: "Custom", customWeeklyCap: 2, quietHoursUtc: { startHour: 22, endHour: 7 }, goals: [{ goalId: "g1" }] });
  for (const bad of [{ customWeeklyCap: 99 }, { quietHoursUtc: { startHour: 24, endHour: 7 } }, { mode: "Relentless" }, {},
    { goals: Array.from({ length: 11 }, (_, i) => ({ goalId: "g" + i, title: "x", baselineValue: 1, targetValue: 0, checkInDate: "2027-01-15" })) }])
    await expect(call("coach.settings", bad)).rejects.toThrow();
  expect((await call("insights.get")).coachingPlan).toMatchObject({ mode: "Custom", weeklyCap: 2 });
});

test("withdrawing consent removes goals, settings, feedback and pending coach proposals, and nothing is computed afterwards", async () => {
  const start = NOW - 10 * DAY;
  const { call, as, raw } = world(() => Array.from({ length: 8 }, (_, i) =>
    sample(i + 1, { requestedAtMs: start + i * HOUR, firstResponseAtMs: start + i * HOUR + 8 * HOUR })));
  await call("insights.consent", { active: true });
  await call("coach.settings", { mode: "Active", quietHoursUtc: { startHour: 1, endHour: 2 },
    goals: [{ goalId: "g1", title: "PRIVATE_GOAL_TITLE", baselineValue: 8, targetValue: 3, checkInDate: "2027-01-15" }] });
  const { coachingPlan } = await call("insights.get");
  expect(coachingPlan.suggestions.length).toBeGreaterThan(0);
  const accepted = await call("coach.feedback", { suggestionId: coachingPlan.suggestions[0].suggestionId, decision: "accept" });
  expect(accepted.memoryProposal).toMatchObject({ status: "Pending" });
  expect((await call("memory.list", {})).proposals).toHaveLength(1);
  // A proposal the person wrote themselves is theirs and stays.
  await call("memory.propose", { agentId: "agent-pm", text: "Lead with three bullets" });

  const off = await call("insights.consent", { active: false });
  expect(off.active).toBe(false);
  expect(await call("coach.brief")).toEqual({ status: "consent_required" });
  const after = await call("insights.get");
  expect(after).toMatchObject({ consentActive: false, goals: [], coachingPlan: { status: "consent_required", suggestions: [] } });
  expect(after.insights.metrics).toBeNull();
  expect(raw()).not.toContain("PRIVATE_GOAL_TITLE");
  const remaining = (await call("memory.list", {})).proposals;
  expect(remaining.map((p: any) => p.suggestedText)).toEqual(["Lead with three bullets"]);
  // Nothing was saved to memory by accepting or by withdrawing.
  expect((await call("memory.history", { agentId: "default-work-coach" })).entries).toEqual([]);

  // Turning it back on starts from defaults.
  await call("insights.consent", { active: true });
  expect(await call("insights.get")).toMatchObject({ goals: [], coachingPlan: { mode: "Balanced" } });
  // Another person's consent is their own.
  expect(await as("joon")("coach.brief")).toEqual({ status: "consent_required" });
});
