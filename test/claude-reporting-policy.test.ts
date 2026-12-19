import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import {
  confirmDelivery, decideReport, defaultReportingSettings, initialReports, routeReport, toReportPolicy, validateReportingSettings,
  type ReportEvent, type ReportPolicy, type ReportRecipients, type ReportSubject, type ReportingSettings
} from "../src/domain/reports";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic accounts, issues and times only.
const MIN = 60_000, HOUR = 60 * MIN;
const NOON = Date.parse("2026-12-18T12:00:00Z");
const clock = (now = NOON, offsetMinutes = 0) => ({ now, offsetMinutes });
const subject = (over: Partial<ReportSubject> = {}): ReportSubject => ({ incidentId: "inc-1", version: 1, eventType: "waiting_overdue",
  severity: "High", sourceRefs: ["PAY-1"], createdAt: NOON, ...over });
const people = (over: Partial<ReportRecipients> = {}): ReportRecipients => ({ owner: "mina",
  leader: { id: "lead", kind: "user", available: true }, channel: "room-1", permitted: () => true, ...over });
const settings = (over: Partial<ReportingSettings> = {}): ReportingSettings => ({ ...defaultReportingSettings(), ...over });

test("defaults route by severity, and a turned-off event is recorded but not delivered", () => {
  const base = settings();
  expect(decideReport(base, subject({ severity: "Critical" }), people(), clock()))
    .toMatchObject({ action: "deliver", destination: "personal", recipientId: "mina", reason: "routed", fallback: null, activity: true });
  expect(decideReport(base, subject({ severity: "High" }), people(), clock()))
    .toMatchObject({ action: "deliver", destination: "leader", recipientId: "lead" });
  expect(decideReport(base, subject({ severity: "Normal" }), people(), clock()))
    .toMatchObject({ action: "hold", destination: "team_channel", recipientId: "room-1", reason: "batched", deliverAt: NOON + 15 * MIN });
  expect(decideReport(base, subject({ severity: "Low" }), people(), clock()))
    .toMatchObject({ action: "hold", reason: "batched", deliverAt: Date.parse("2026-12-19T00:00:00Z") });
  expect(decideReport(base, subject({ severity: "Info" }), people(), clock()))
    .toMatchObject({ action: "activity_only", destination: "activity_only", recipientId: null, activity: true });

  const off = settings({ events: { ...base.events, waiting_overdue: false } });
  expect(decideReport(off, subject({ severity: "Critical" }), people(), clock()))
    .toMatchObject({ action: "activity_only", reason: "event_off", recipientId: null, activity: true });
  expect(decideReport(off, subject({ eventType: "approval_needed" }), people(), clock())).toMatchObject({ action: "deliver" });
});

test("an unavailable leader falls back explicitly and never silently", () => {
  const base = settings();
  for (const leader of [null, { id: "lead", kind: "ai" as const, available: false }]) {
    const decision = decideReport(base, subject(), people({ leader }), clock());
    expect(decision).toMatchObject({ action: "deliver", destination: "personal", recipientId: "mina",
      fallback: { wanted: "leader", used: "personal", reason: "leader_unavailable" } });
  }
  // The person can choose to only record it instead.
  expect(decideReport(settings({ leaderFallback: "activity_only" }), subject(), people({ leader: null }), clock()))
    .toMatchObject({ action: "activity_only", recipientId: null, fallback: { wanted: "leader", used: "activity_only", reason: "leader_unavailable" } });
  // A leader who cannot read the evidence is not told about it.
  const blind = decideReport(base, subject(), people({ permitted: id => id !== "lead" }), clock());
  expect(blind).toMatchObject({ recipientId: "mina", fallback: { wanted: "leader", used: "personal", reason: "recipient_not_permitted" } });
  expect(decideReport(base, subject({ severity: "Normal" }), people({ channel: null }), clock()))
    .toMatchObject({ destination: "personal", fallback: { wanted: "team_channel", used: "personal", reason: "no_channel" } });
  // When the owner cannot read it either, nothing is delivered and no text leaves.
  expect(decideReport(base, subject(), people({ permitted: () => false }), clock()))
    .toMatchObject({ action: "suppress", recipientId: null, reason: "no_permitted_recipient", activity: false });
});

test("conditions are checked in order before the severity table", () => {
  const custom = settings({ conditions: [
    { id: "c1", when: { eventType: "approval_needed" }, destination: "personal" },
    { id: "c2", when: { severity: "High", watchedOnly: true }, destination: "team_channel" },
    { id: "c3", when: { severity: "High" }, destination: "activity_only" }
  ], watchedIssues: ["PAY-1"] });
  expect(decideReport(custom, subject({ eventType: "approval_needed", severity: "Normal" }), people(), clock()))
    .toMatchObject({ destination: "personal", recipientId: "mina", matchedConditionId: "c1" });
  expect(decideReport(custom, subject(), people(), clock())).toMatchObject({ destination: "team_channel", matchedConditionId: "c2" });
  expect(decideReport(custom, subject({ sourceRefs: ["PAY-9"] }), people(), clock()))
    .toMatchObject({ action: "activity_only", matchedConditionId: "c3" });
  expect(decideReport(custom, subject({ severity: "Critical" }), people(), clock())).toMatchObject({ matchedConditionId: null, destination: "personal" });
});

test("quiet hours hold reports until they end, across midnight, unless a critical exception is allowed", () => {
  const quiet = settings({ quietHours: { enabled: true, startMinute: 22 * 60, endMinute: 7 * 60, allowCritical: true } });
  const at = (iso: string) => clock(Date.parse(iso), 9 * 60); // local time is UTC+9
  // 23:30 local.
  expect(decideReport(quiet, subject(), people(), at("2026-12-18T14:30:00Z")))
    .toMatchObject({ action: "hold", reason: "quiet_hours", deliverAt: Date.parse("2026-12-18T22:00:00Z") });
  // 06:59 local is still quiet, 07:00 is not, 21:59 is not, 22:00 is.
  expect(decideReport(quiet, subject(), people(), at("2026-12-18T21:59:00Z")).action).toBe("hold");
  expect(decideReport(quiet, subject(), people(), at("2026-12-18T22:00:00Z")).action).toBe("deliver");
  expect(decideReport(quiet, subject(), people(), at("2026-12-18T12:59:00Z")).action).toBe("deliver");
  expect(decideReport(quiet, subject(), people(), at("2026-12-18T13:00:00Z")).action).toBe("hold");
  expect(decideReport(quiet, subject({ severity: "Critical" }), people(), at("2026-12-18T14:30:00Z")).action).toBe("deliver");
  const strict = settings({ quietHours: { ...quiet.quietHours, allowCritical: false } });
  expect(decideReport(strict, subject({ severity: "Critical" }), people(), at("2026-12-18T14:30:00Z")))
    .toMatchObject({ action: "hold", reason: "quiet_hours" });
});

test("duplicates are suppressed, snooze releases on time, and reminders stop at their limit or on acknowledgement", () => {
  const base = settings({ duplicateWindowMinutes: 60, reminder: { enabled: true, afterMinutes: 30, max: 2 } });
  const delivered = subject({ deliveries: 1, lastDeliveredAt: NOON });
  expect(decideReport(base, delivered, people(), clock(NOON + 10 * MIN))).toMatchObject({ action: "suppress", reason: "duplicate", activity: false });
  // A newer version of the same incident is new information.
  expect(decideReport(base, subject({ version: 2, deliveries: 1, lastDeliveredAt: NOON, lastDeliveredVersion: 1 }), people(), clock(NOON + 10 * MIN)))
    .toMatchObject({ action: "deliver", reason: "routed" });
  expect(decideReport(base, delivered, people(), clock(NOON + 30 * MIN))).toMatchObject({ action: "deliver", reason: "reminder" });
  expect(decideReport(base, subject({ deliveries: 3, lastDeliveredAt: NOON }), people(), clock(NOON + 3 * HOUR)))
    .toMatchObject({ action: "suppress", reason: "reminder_limit" });
  expect(decideReport(base, { ...delivered, acknowledged: true }, people(), clock(NOON + 30 * MIN)))
    .toMatchObject({ action: "suppress", reason: "acknowledged" });

  const snoozed = settings({ snoozeUntil: NOON + HOUR });
  expect(decideReport(snoozed, subject(), people(), clock(NOON + 59 * MIN))).toMatchObject({ action: "hold", reason: "snoozed", deliverAt: NOON + HOUR });
  expect(decideReport(snoozed, subject(), people(), clock(NOON + HOUR)).action).toBe("deliver");
  // One incident can be snoozed without silencing the rest.
  const one = settings({ snoozedIncidents: { "inc-1": NOON + HOUR } });
  expect(decideReport(one, subject(), people(), clock()).reason).toBe("snoozed");
  expect(decideReport(one, subject({ incidentId: "inc-2" }), people(), clock()).action).toBe("deliver");
});

test("an unanswered report escalates to the owner, and watched issues can be the only ones or go first", () => {
  const base = settings({ escalation: { enabled: true, afterMinutes: 120 }, reminder: { enabled: true, afterMinutes: 30, max: 5 } });
  const waiting = subject({ deliveries: 1, lastDeliveredAt: NOON });
  expect(decideReport(base, waiting, people(), clock(NOON + 119 * MIN))).toMatchObject({ recipientId: "lead", reason: "reminder" });
  expect(decideReport(base, waiting, people(), clock(NOON + 120 * MIN)))
    .toMatchObject({ action: "deliver", destination: "personal", recipientId: "mina", reason: "escalated" });
  expect(decideReport(base, { ...waiting, acknowledged: true }, people(), clock(NOON + 5 * HOUR)).action).toBe("suppress");

  const only = settings({ watchedIssues: ["PAY-1"], watchMode: "watched_only" });
  expect(decideReport(only, subject({ sourceRefs: ["PAY-9"] }), people(), clock())).toMatchObject({ action: "activity_only", reason: "not_watched" });
  expect(decideReport(only, subject(), people(), clock()).action).toBe("deliver");
  const first = settings({ watchedIssues: ["PAY-1"], watchMode: "watched_first" });
  expect(decideReport(first, subject({ severity: "Low" }), people(), clock())).toMatchObject({ action: "deliver", destination: "personal", reason: "watched" });
  expect(decideReport(first, subject({ severity: "Low", sourceRefs: ["PAY-9"] }), people(), clock()).action).toBe("hold");
});

test("the recipient is checked again at delivery", () => {
  const decision = decideReport(settings(), subject(), people(), clock());
  expect(confirmDelivery(decision, subject(), people())).toBe(true);
  expect(confirmDelivery(decision, subject(), people({ permitted: id => id !== "lead" }))).toBe(false);
  expect(confirmDelivery(decision, subject(), people({ leader: { id: "someone-else", kind: "user", available: true } }))).toBe(false);
  expect(confirmDelivery(decideReport(settings(), subject({ severity: "Info" }), people(), clock()), subject(), people())).toBe(false);
});

test("settings are validated and nothing outside the known shape is kept", () => {
  const base = defaultReportingSettings();
  expect(validateReportingSettings({ ...base, extra: "x", permissions: ["admin"] })).toEqual(base);
  const bad: unknown[] = [
    { ...base, quietHours: { ...base.quietHours, startMinute: 1440 } },
    { ...base, duplicateWindowMinutes: -1 },
    { ...base, reminder: { enabled: true, afterMinutes: 0, max: 1 } },
    { ...base, reminder: { enabled: true, afterMinutes: 10, max: 99 } },
    { ...base, severity: { ...base.severity, Critical: { destination: "everyone", timing: "immediate" } } },
    { ...base, watchedIssues: Array.from({ length: 201 }, (_, i) => "PAY-" + i) },
    { ...base, conditions: Array.from({ length: 21 }, (_, i) => ({ id: "c" + i, when: {}, destination: "personal" })) },
    { ...base, conditions: [{ id: "a", when: {}, destination: "personal" }, { id: "a", when: {}, destination: "leader" }] },
    { ...base, events: { ...base.events, made_up: true } },
    null, "text"
  ];
  for (const input of bad) expect(() => validateReportingSettings(input)).toThrow("INVALID_POLICY");
});

test("saved settings drive the existing report queue, which now says when it fell back or only logged", () => {
  const custom = settings({ quietHours: { enabled: true, startMinute: 60, endMinute: 120, allowCritical: true },
    escalation: { enabled: true, afterMinutes: 30 }, reminder: { enabled: true, afterMinutes: 10, max: 1 },
    watchedIssues: ["PAY-1"], watchMode: "watched_only", snoozeUntil: 5 });
  const base = { actor: "me", owner: "me", leader: "lead", channel: "room", now: NOON, enabled: true, rootTaskId: "root", teamId: "blue",
    deadline: NOON + 48 * HOUR, permitted: () => true, offsetMinutes: 0, allowDraft: true, budgetAvailable: true };
  const policy: ReportPolicy = toReportPolicy(custom, base);
  expect(policy).toMatchObject({ quiet: { startMinute: 60, endMinute: 120 }, urgentOverride: true, escalateAfterMs: 30 * MIN,
    reminderMs: 10 * MIN, watched: ["PAY-1"], snoozeUntil: 5, fallback: "me",
    routes: { Critical: "owner", High: "leader", Normal: "channel", Low: "owner", Info: "log" } });
  expect(toReportPolicy(settings({ leaderFallback: "activity_only" }), base).fallback).toBeUndefined();

  const event: ReportEvent = { taskId: "task", rootTaskId: "root", teamId: "blue", path: ["agent"], deadline: NOON + 24 * HOUR,
    incidentId: "inc", version: 1, sourceRefs: ["PAY-1"], severity: "High" };
  const absent = routeReport(initialReports(), event, { ...policy, permitted: id => id !== "lead" });
  expect(absent.plans[0]?.target).toBe("me");
  expect(absent.notes).toEqual([{ incidentId: "inc", version: 1, kind: "fallback", wanted: "lead", used: "me" }]);
  const logged = routeReport(initialReports(), { ...event, severity: "Info" }, policy);
  expect(logged).toMatchObject({ status: "logged", notes: [{ incidentId: "inc", version: 1, kind: "logged" }] });
  const nobody = routeReport(initialReports(), event, { ...policy, fallback: undefined, permitted: id => id === "me" });
  expect(nobody).toMatchObject({ status: "unroutable", plans: [], notes: [{ incidentId: "inc", kind: "unroutable", wanted: "lead" }] });
  expect(routeReport(initialReports(), event, policy).notes).toEqual([]);
});

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const personal = (ownerAccountId: string) => ({ scopeType: "personal" as const, ownerAccountId, installationId: "inst" });
  const as = (accountId: string, scope: any = personal(accountId)) => (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(new TrackCPersistentHost(revisions), scope, { accountId, installationId: "inst", canManageProject: true }, name, fields,
      async () => true, undefined, { reporting: new StudioReportingStore(revisions, () => NOON) });
  return { as, raw: () => JSON.stringify(db.prepare("SELECT record_key, body FROM docket_state").all()) };
}

test("each person saves their own versioned reporting settings and can preview where a report would go", async () => {
  const { as } = world();
  const mina = as("mina"), joon = as("joon");
  const first = await mina("reports.settings.get");
  expect(first).toMatchObject({ version: 0, settings: defaultReportingSettings() });

  const next = { ...first.settings, leaderFallback: "activity_only", watchedIssues: ["PAY-1"], watchMode: "watched_first" };
  const saved = await mina("reports.settings.save", { expectedVersion: 0, settings: next });
  expect(saved).toMatchObject({ version: 1, settings: { leaderFallback: "activity_only", watchedIssues: ["PAY-1"] }, updatedAt: new Date(NOON).toISOString() });
  await expect(mina("reports.settings.save", { expectedVersion: 0, settings: next })).rejects.toThrow("VERSION_CONFLICT");
  await expect(mina("reports.settings.save", { expectedVersion: 1, settings: { ...next, duplicateWindowMinutes: -5 } })).rejects.toThrow();
  // Settings are private to their owner.
  expect(await joon("reports.settings.get")).toMatchObject({ version: 0, settings: defaultReportingSettings() });

  const preview = await mina("reports.settings.preview", { eventType: "waiting_overdue", severity: "High", issueKey: "PAY-7",
    leaderAvailable: false, hasChannel: true, localMinute: 12 * 60 });
  expect(preview).toMatchObject({ action: "activity_only", fallback: { wanted: "leader", used: "activity_only", reason: "leader_unavailable" } });
  expect(JSON.stringify(preview)).not.toContain("mina");
  expect(await mina("reports.settings.preview", { eventType: "waiting_overdue", severity: "Low", issueKey: "PAY-1",
    leaderAvailable: true, hasChannel: true, localMinute: 12 * 60 })).toMatchObject({ action: "deliver", destination: "personal", reason: "watched" });

  const snoozed = await mina("reports.snooze", { expectedVersion: 1, minutes: 60 });
  expect(snoozed).toMatchObject({ version: 2, settings: { snoozeUntil: NOON + HOUR } });
  expect(await mina("reports.snooze", { expectedVersion: 2, minutes: 0 })).toMatchObject({ version: 3, settings: { snoozeUntil: null } });
  // A project library has no personal reporting settings.
  await expect(as("mina", { scopeType: "shared", projectId: "43", installationId: "inst" })("reports.settings.get")).rejects.toThrow();
});
