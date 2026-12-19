import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { defaultReportingSettings, type ReportingSettings } from "../src/domain/reports";
import { ChatStore, type RoomGrant } from "../src/forge/chat";
import { MessengerWorkflow } from "../src/forge/messenger-workflow";
import { dispatchDue } from "../src/forge/scheduled";
import { RevisionStore, type Scope } from "../src/forge/storage";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { StudioReportRuntime, commandReport, requestReport, workflowReport, currentLeader,
  type WorkflowReportSource } from "../src/forge/studio-report-runtime";
import type { SentReport } from "../src/forge/studio-report-delivery";

// Synthetic accounts, rooms, issues and a fake transport. Nothing leaves the test; no model or Jira is called.
const MIN = 60_000;
const NOON = Date.parse("2026-12-19T12:00:00Z");
const owner = { installationId: "inst", accountId: "mina" };
const personalScope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const personalArea: Scope = { installationId: "inst", area: "personal", ownerId: "mina" };

function world(opts: { projectRoom?: boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const clock = { now: NOON };
  const revoked = new Set<string>();
  const transport: { delivered: Map<string, SentReport>; calls: number; fail: "none" | "before" | "after" } =
    { delivered: new Map(), calls: 0, fail: "none" };
  const live = { roomGone: false, roomUnknown: false, issueUnknown: false };
  const roomScope: Exclude<Scope, { area: "execution" }> = opts.projectRoom
    ? { installationId: "inst", area: "project", projectId: "10" } : { installationId: "inst", area: "personal", ownerId: "mina" };
  const grant = (): RoomGrant => ({
    scope: roomScope, scopeKey: "sk", title: "Team", canSend: true, canPin: false, allowedCommands: ["/report"], references: [],
    current: () => true,
    canRead: (id, ref) => !revoked.has(id) && !revoked.has(id + ":" + ref.kind + ":" + ref.id),
    room: { id: "room", installationId: "inst", teamId: "dep", kind: "team", leaderId: "lead", groups: {},
      members: [{ id: "mina", kind: "human", name: "Mina" }, { id: "joon", kind: "human", name: "Joon" },
        { id: "lead", kind: "agent", name: "Lead" }] }
  } as RoomGrant);
  const runtime = new StudioReportRuntime(store, {
    room: async () => { if (live.roomUnknown) throw Error("timeout"); return live.roomGone ? null : grant(); },
    evidenceAccess: async (subject, refs) => live.issueUnknown ? "unknown"
      : refs.every(r => !revoked.has(subject.accountId) && !revoked.has(subject.accountId + ":" + r)),
    transport: async sent => {
      transport.calls++;
      if (transport.fail === "before") throw Error("TIMEOUT");
      // The transport is idempotent on the key.
      if (!transport.delivered.has(sent.deliveryKey)) transport.delivered.set(sent.deliveryKey, sent);
      if (transport.fail === "after") throw Error("TIMEOUT");
    }
  }, () => clock.now);
  const settings = new StudioReportingStore(store, () => clock.now);
  const save = async (change: Partial<ReportingSettings>) => {
    const current = await settings.get(personalScope);
    await settings.save(personalScope, current.version, { ...current.settings, ...change });
  };
  const deployment = async (patch: { suspended?: boolean; leaderInTeam?: boolean; consent?: boolean; status?: string } = {}) => {
    const area: Scope = opts.projectRoom ? { installationId: "inst", area: "project", projectId: "10" } : personalArea;
    const scope = opts.projectRoom ? { scopeType: "shared", projectId: "10", installationId: "inst" } : personalScope;
    await store.transition<any, void>(area, "studio:deployments:v1", null, () => ({ result: undefined, state: {
      stateVersion: 1, channelDirectoryVersion: 1, assignmentEpoch: 1, revocationEpoch: 0, usedAssignmentIds: [],
      deployments: [{ agentConsents: { lead: patch.consent ?? true }, deployment: {
        deploymentId: "dep", status: patch.status ?? "Active", leaderMode: "ai_leader", leaderAgentId: "lead",
        leaderSuspended: patch.suspended ?? false, scope,
        members: patch.leaderInTeam === false ? [] : [{ agentId: "lead", roleId: "PM", groups: [] }] } }] } }));
  };
  const ledger = async (patch: { stopped?: boolean; stopEpoch?: number; control?: { taskId: string; state: string } } = {}) => {
    await store.transition<any, void>({ installationId: "inst", area: "execution" }, "ledger", null, () => ({ result: undefined, state: {
      safety: { stopped: patch.stopped ?? false, stopEpoch: patch.stopEpoch ?? 0, calls: [] }, budget: {}, jobs: [],
      ...(patch.control ? { controls: { installationId: "inst", revision: 1, stopEpoch: 1, scopes: { t: {
        target: { kind: "task", taskId: patch.control.taskId }, state: patch.control.state, version: 1, stoppedAt: NOON, changedAt: NOON,
        changedBy: "mina" } } } } : {}) } }));
  };
  const source: WorkflowReportSource = { taskId: "task-1", rootTaskId: "root-1", teamId: "dep", scope: roomScope, roomId: "room",
    roomKind: "team", scopeKey: "sk", dependencies: [{ kind: "issue", id: "PAY-1" }], stopEpoch: 0, agentId: "lead" };
  return { store, clock, revoked, transport, live, runtime, save, deployment, ledger, source, settings };
}

test("1. one event is delivered to the owner with its original task, deployment and agent identity", async () => {
  const w = world();
  await w.deployment();
  const outcome = await w.runtime.emit(owner, commandReport(w.source, "Critical", "Release blocked"));
  expect(outcome).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina", rootTaskId: "root-1", taskId: "task-1" });
  const [entry] = await w.runtime.inbox(owner);
  expect(entry).toMatchObject({ recipientId: "mina", rootTaskId: "root-1", taskId: "task-1", deploymentId: "dep", agentId: "lead",
    sourceRefs: ["message:task-1", "issue:PAY-1"], eventType: "risk_detected" });
  expect(entry!.deliveryKey).toBe(outcome.deliveryKey);
  expect(w.transport.delivered.size).toBe(1);
  // Reporting is traceable: the activity record names the same delivery.
  expect(await w.runtime.activityLog(owner)).toEqual([expect.objectContaining({ outcome: "delivered", deliveryKey: outcome.deliveryKey })]);
  // Nothing is left to wake up for.
  expect(await w.runtime.nextWake("inst")).toBeNull();
});

test("2. the same event arriving concurrently is decided and sent once, and two workers never send one report twice", async () => {
  const w = world();
  await w.deployment();
  const report = commandReport(w.source, "Critical", "Release blocked");
  const outcomes = await Promise.all([w.runtime.emit(owner, report), w.runtime.emit(owner, report), w.runtime.emit(owner, report)]);
  expect(outcomes.filter(o => !o.duplicateEvent)).toHaveLength(1);
  expect(w.transport.calls).toBe(1);
  expect(await w.runtime.inbox(owner)).toHaveLength(1);

  // A held report reevaluated by two scheduler workers at once is sent once.
  await w.save({ quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: false } });
  await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-2" }, "Critical", "Second"));
  w.clock.now += 60 * MIN;
  const other = new StudioReportRuntime(w.store, { room: async () => null, transport: async sent => {
    w.transport.calls++; w.transport.delivered.set(sent.deliveryKey, sent); } }, () => w.clock.now);
  // The second worker cannot even see the room, but it never gets that far: the claim belongs to the first.
  const sent = await Promise.all([w.runtime.tick("inst"), w.runtime.tick("inst"), other.tick("inst")]);
  expect(sent.reduce((a, b) => a + b, 0)).toBe(1);
  expect((await w.runtime.inbox(owner)).filter(e => e.taskId === "task-2")).toHaveLength(1);
});

test("3. quiet hours hold a report; the scheduled pass delivers it when they end and not before", async () => {
  const w = world();
  await w.deployment();
  await w.save({ quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: false } });
  const held = await w.runtime.emit(owner, commandReport(w.source, "Critical", "Release blocked"));
  expect(held).toMatchObject({ outcome: "held", reason: "quiet_hours", deliverAt: NOON + 60 * MIN });
  expect(await w.runtime.nextWake("inst")).toBe(NOON + 60 * MIN);
  w.clock.now += 59 * MIN;
  expect(await w.runtime.tick("inst")).toBe(0);
  expect(w.transport.calls).toBe(0);
  w.clock.now += MIN;
  expect(await w.runtime.tick("inst")).toBe(1);
  expect(await w.runtime.inbox(owner)).toHaveLength(1);
  expect(await w.runtime.nextWake("inst")).toBeNull();
});

test("3b. batching, snooze expiry and a settings change are all decided by the scheduled pass", async () => {
  const w = world();
  await w.deployment();
  await w.save({ severity: { ...defaultReportingSettings().severity, Normal: { destination: "personal", timing: "batch_15m" } } });
  expect(await w.runtime.emit(owner, commandReport(w.source, "Normal", "Batched"))).toMatchObject({ outcome: "held", reason: "batched" });
  w.clock.now += 15 * MIN;
  expect(await w.runtime.tick("inst")).toBe(1);

  const view = await w.settings.get(personalScope);
  await w.settings.snooze(personalScope, view.version, 60);
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-s" }, "High", "Snoozed")))
    .toMatchObject({ outcome: "held", reason: "snoozed" });
  // The snooze is ended early; the change makes the waiting report due at the next run.
  const again = await w.settings.get(personalScope);
  await w.settings.snooze(personalScope, again.version, 0);
  await w.runtime.settingsChanged(owner);
  expect(await w.runtime.nextWake("inst")).toBeLessThanOrEqual(w.clock.now);
  expect(await w.runtime.tick("inst")).toBe(1);
});

test("4. a suspended leader with an explicit personal fallback: the owner gets it and the fallback is recorded", async () => {
  const w = world();
  await w.deployment();
  const high = commandReport(w.source, "High", "Needs a decision");
  expect(await w.runtime.emit(owner, high)).toMatchObject({ outcome: "delivered", destination: "leader", recipientId: "lead" });
  await w.deployment({ suspended: true });
  const paused = await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-p" }, "High", "Needs a decision"));
  expect(paused).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina",
    fallback: { wanted: "leader", used: "personal", reason: "leader_unavailable" } });
});

test("5. a suspended, removed or missing leader without a fallback reaches nobody and nobody inherits the role", async () => {
  const w = world();
  await w.save({ leaderFallback: "activity_only" });
  await w.deployment({ suspended: true });
  expect(await w.runtime.emit(owner, commandReport(w.source, "High", "Decision"))).toMatchObject({ outcome: "activity_only",
    fallback: { wanted: "leader", used: "activity_only", reason: "leader_unavailable" } });
  await w.deployment({ leaderInTeam: false });
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "t2" }, "High", "Decision"))).toMatchObject({ outcome: "activity_only" });
  await w.deployment({ consent: false });
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "t3" }, "High", "Decision"))).toMatchObject({ outcome: "activity_only" });
  expect(w.transport.calls).toBe(0);
  expect(currentLeader(undefined, "mina")).toBeNull();
});

test("6. a recipient's permission revoked after scheduling stops the delivery at the scheduled pass", async () => {
  const w = world();
  await w.deployment();
  await w.save({ severity: { ...defaultReportingSettings().severity, Normal: { destination: "team_channel", timing: "batch_15m" } } });
  expect(await w.runtime.emit(owner, commandReport(w.source, "Normal", "Weekly status"))).toMatchObject({ outcome: "held", reason: "batched" });
  // Another person in the channel loses the issue: the channel is no longer allowed and the owner is used instead.
  w.revoked.add("joon:issue:PAY-1");
  w.clock.now += 15 * MIN;
  await w.runtime.tick("inst");
  expect([...w.transport.delivered.values()]).toEqual([expect.objectContaining({ recipientId: "mina", destination: "personal",
    fallback: expect.objectContaining({ wanted: "team_channel", reason: "recipient_not_permitted" }) })]);

  // The owner loses it too before the next held report is due: nothing is sent and the record says nothing about it.
  await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-2" }, "Normal", "Next"));
  w.revoked.add("mina:issue:PAY-1");
  w.clock.now += 15 * MIN;
  await w.runtime.tick("inst");
  expect(w.transport.delivered.size).toBe(1);
  expect((await w.runtime.activityLog(owner)).some(e => e.taskId === "task-2" && e.outcome === "delivered")).toBe(false);
});

test("6b. unknown access holds the report and retries; it is never sent while unknown", async () => {
  const w = world();
  w.live.roomUnknown = true;
  expect(await w.runtime.emit(owner, commandReport(w.source, "Critical", "Blocked"))).toMatchObject({ outcome: "held", reason: "access_unknown" });
  expect(w.transport.calls).toBe(0);
  w.clock.now += 5 * MIN;
  w.live.roomUnknown = false;
  await w.deployment();
  expect(await w.runtime.tick("inst")).toBe(1);
  // A room that is gone names nobody.
  w.live.roomGone = true;
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "gone" }, "Critical", "Blocked")))
    .toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
});

test("7. an activity-only event is recorded and messages nobody", async () => {
  const w = world();
  await w.deployment();
  expect(await w.runtime.emit(owner, commandReport(w.source, "Info", "FYI"))).toMatchObject({ outcome: "activity_only" });
  await w.save({ events: { ...defaultReportingSettings().events, task_completed: false } });
  expect(await w.runtime.emit(owner, workflowReport(w.source, "accepted", 3)!)).toMatchObject({ outcome: "activity_only", reason: "event_off" });
  expect(w.transport.calls).toBe(0);
  expect(await w.runtime.activityLog(owner)).toHaveLength(2);
  // Statuses nobody is told about produce no event.
  expect(workflowReport(w.source, "running", 1)).toBeNull();
});

test("8. acknowledgement stops future reminders and escalation and clears the wake-up", async () => {
  const w = world();
  await w.deployment();
  await w.save({ reminder: { enabled: true, afterMinutes: 30, max: 3 }, escalation: { enabled: true, afterMinutes: 120 } });
  const first = await w.runtime.emit(owner, commandReport(w.source, "Critical", "Blocked"));
  expect(first.outcome).toBe("delivered");
  w.clock.now += 30 * MIN;
  expect(await w.runtime.tick("inst")).toBe(1);
  await w.runtime.acknowledge(owner, first.incidentId, 1);
  expect(await w.runtime.nextWake("inst")).toBeNull();
  w.clock.now += 600 * MIN;
  expect(await w.runtime.tick("inst")).toBe(0);
  expect(w.transport.delivered.size).toBe(2);
  expect((await w.runtime.inbox(owner)).every(e => e.acknowledged)).toBe(true);
});

test("9. a transient failure is retried under the same key, and an unknown outcome is not delivered twice", async () => {
  const w = world();
  await w.deployment();
  w.transport.fail = "before";
  expect(await w.runtime.emit(owner, commandReport(w.source, "Critical", "Blocked"))).toMatchObject({ outcome: "failed", reason: "send_failed" });
  expect(await w.runtime.nextWake("inst")).toBe(NOON);
  w.transport.fail = "none";
  expect(await w.runtime.tick("inst")).toBe(1);
  expect(w.transport.delivered.size).toBe(1);

  // The transport accepted it but the answer was lost: the retry reuses the key and nothing is duplicated.
  w.transport.fail = "after";
  await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-u" }, "Critical", "Second"));
  w.transport.fail = "none";
  await w.runtime.tick("inst");
  expect(w.transport.delivered.size).toBe(2);
  expect((await w.runtime.inbox(owner)).filter(e => e.taskId === "task-u")).toHaveLength(1);
});

test("10. a root stopped before delivery never sends a late report", async () => {
  const w = world();
  await w.deployment();
  await w.ledger();
  await w.save({ quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: false } });
  expect(await w.runtime.emit(owner, commandReport(w.source, "Critical", "Blocked"))).toMatchObject({ outcome: "held" });
  await w.ledger({ control: { taskId: "root-1", state: "terminated" } });
  w.clock.now += 60 * MIN;
  await w.runtime.tick("inst");
  expect(w.transport.calls).toBe(0);
  expect((await w.runtime.activityLog(owner)).at(-1)).toMatchObject({ outcome: "suppressed", reason: "root_stopped" });
  // An emergency stop that moved the epoch on ends new reports from the old epoch too.
  await w.ledger({ stopEpoch: 1 });
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "t2", rootTaskId: "root-2" }, "Critical", "Late")))
    .toMatchObject({ outcome: "suppressed", reason: "root_stopped" });
  // A paused root holds instead of dropping.
  await w.ledger({ control: { taskId: "root-3", state: "paused" } });
  expect(await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "t3", rootTaskId: "root-3" }, "Critical", "Paused")))
    .toMatchObject({ outcome: "held", reason: "root_stopped" });
  expect(w.transport.calls).toBe(0);
});

test("11. a personal report is never delivered into a shared project channel", async () => {
  const w = world({ projectRoom: true });
  await w.deployment();
  await w.save({ severity: { ...defaultReportingSettings().severity, Critical: { destination: "team_channel", timing: "immediate" } } });
  // Produced as personal work but pointing at a project room.
  const personalWork = { ...commandReport(w.source, "Critical", "Private"), origin: "personal" as const, channelScope: "shared" as const };
  const outcome = await w.runtime.emit(owner, personalWork);
  expect(outcome).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina",
    fallback: { wanted: "team_channel", reason: "no_channel" } });
  // Shared work may use the channel while every person in it may read the evidence.
  const shared = await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "t-shared" }, "Critical", "Team"));
  expect(shared).toMatchObject({ outcome: "delivered", destination: "team_channel", recipientId: "room" });
});

test("12. escalation happens once, even when two scheduled passes run together", async () => {
  const w = world();
  await w.deployment();
  await w.save({ escalation: { enabled: true, afterMinutes: 120 } });
  expect(await w.runtime.emit(owner, commandReport(w.source, "High", "Decision"))).toMatchObject({ destination: "leader" });
  w.clock.now += 120 * MIN;
  await Promise.all([w.runtime.tick("inst"), w.runtime.tick("inst")]);
  const sent = [...w.transport.delivered.values()];
  expect(sent.map(s => [s.recipientId, s.reason])).toEqual([["lead", "routed"], ["mina", "escalated"]]);
  w.clock.now += 600 * MIN;
  await w.runtime.tick("inst");
  expect(w.transport.delivered.size).toBe(2);
});

test("request events become owner reports checked against current issue access", async () => {
  const w = world();
  const overdue = requestReport({ requestId: "r1", issueKey: "PAY-7", change: "waiting_overdue", version: 1, summary: "Waiting on design" });
  expect(await w.runtime.emit(owner, overdue)).toMatchObject({ outcome: "delivered", destination: "personal" });
  w.revoked.add("mina:issue:PAY-8");
  expect(await w.runtime.emit(owner, requestReport({ requestId: "r2", issueKey: "PAY-8", change: "waiting_overdue", version: 1, summary: "x" })))
    .toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
  w.live.issueUnknown = true;
  expect(await w.runtime.emit(owner, requestReport({ requestId: "r3", issueKey: "PAY-9", change: "reply_received", version: 1, summary: "x" })))
    .toMatchObject({ outcome: "held", reason: "access_unknown" });
});

test("the existing scheduled trigger runs the bounded report pass after scheduled messages", async () => {
  const w = world();
  await w.deployment();
  await w.save({ quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: false } });
  await w.runtime.emit(owner, commandReport(w.source, "Critical", "Blocked"));
  w.clock.now += 60 * MIN;
  const count = await dispatchDue(w.store, "inst", async () => false, async () => false, undefined,
    installationId => w.runtime.tick(installationId, { maxOwners: 10, maxIncidents: 20 }));
  expect(count).toBe(1);
  // A failing report pass never breaks the trigger.
  expect(await dispatchDue(w.store, "inst", async () => false, async () => false, undefined, async () => { throw Error("x"); })).toBe(0);
});

test("a /report command in a room reaches the report runtime with the room's route and original identity", async () => {
  const w = world();
  await w.deployment();
  const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
  const grant: RoomGrant = {
    scope: personalArea as Exclude<Scope, { area: "execution" }>, scopeKey: "sk", title: "Team", canPin: false, canSend: true,
    allowedCommands: ["/report"], references: [], current: () => true, canRead: () => true,
    room: { id: "room", installationId: "inst", teamId: "dep", kind: "team", leaderId: "lead", groups: {},
      members: [{ id: "mina", kind: "human", name: "Mina" }, { id: "lead", kind: "agent", name: "Lead" }] }
  } as RoomGrant;
  const provider = async () => grant;
  const chat = new ChatStore(w.store, provider);
  await chat.apply(owner, { roomId: "room", scopeKey: "sk", requestId: "one",
    action: { type: "send", message: { text: "/report Critical Release blocked", refs: [{ kind: "issue", id: "PAY-1" }] } } });
  const messageId = (await chat.getRoom(owner, "room"))!.messages[0]!.id;
  const emitted: unknown[] = [];
  const workflow = new MessengerWorkflow(w.store, provider, () => w.clock.now, {
    publish: async () => undefined, current: () => true, budgetAvailable: () => true,
    reports: { allowDraft: true, offsetMinutes: 0 }, authority: async () => null,
    reportEvents: { emit: async (who, report) => { emitted.push(report); return w.runtime.emit(who, report); } }
  });
  await workflow.apply(owner, { roomId: "room", scopeKey: "sk", messageId });
  const taskId = hash(["inst", "mina", "dep", "room", messageId]);
  expect(emitted).toEqual([expect.objectContaining({ rootTaskId: taskId, taskId, deploymentId: "dep",
    sourceRefs: ["message:" + taskId, "issue:PAY-1"], route: expect.objectContaining({ kind: "room", roomId: "room", teamId: "dep" }) })]);
  expect(await w.runtime.inbox(owner)).toEqual([expect.objectContaining({ taskId, recipientId: "mina" })]);
  // A replayed command does not report twice.
  await workflow.apply(owner, { roomId: "room", scopeKey: "sk", messageId }).catch(() => undefined);
  expect(w.transport.delivered.size).toBe(1);
});

test("the inbox shows only reports whose sources the owner can still read now", async () => {
  const w = world();
  await w.runtime.emit(owner, requestReport({ requestId: "r1", issueKey: "PAY-7", change: "waiting_overdue", version: 1, summary: "Design replied" }));
  await w.runtime.emit(owner, requestReport({ requestId: "r2", issueKey: "PAY-8", change: "waiting_overdue", version: 1, summary: "Ops replied" }));
  expect((await w.runtime.inbox(owner)).map(e => e.summary)).toEqual(["Ops replied", "Design replied"]);
  // Access to PAY-7 is withdrawn after delivery: its summary is no longer shown, and it is not counted.
  w.revoked.add("mina:issue:PAY-7");
  expect((await w.runtime.inbox(owner)).map(e => e.summary)).toEqual(["Ops replied"]);
  // Access that cannot be checked hides everything that depends on it.
  w.live.issueUnknown = true;
  expect(await w.runtime.inbox(owner)).toEqual([]);
});

test("a recipient lookup that fails unexpectedly holds the report instead of dropping it", async () => {
  const w = world();
  // A malformed deployment record makes the leader lookup throw.
  await w.store.transition<any, void>(personalArea, "studio:deployments:v1", null, () => ({ result: undefined, state: { deployments: null } }));
  const report = requestReport({ requestId: "r9", issueKey: "PAY-9", change: "waiting_overdue", version: 1, summary: "Waiting",
    deployment: { kind: "deployment", scope: personalScope, deploymentId: "dep" } as never });
  expect(await w.runtime.emit(owner, report)).toMatchObject({ outcome: "held", reason: "access_unknown" });
  expect(w.transport.calls).toBe(0);
  // Once the record is readable again, the scheduled pass decides it.
  await w.deployment();
  w.clock.now += 10 * MIN;
  await w.runtime.tick("inst");
  expect(w.transport.calls).toBe(1);
});

test("a personal request report never reaches a shared team's AI leader", async () => {
  const w = world({ projectRoom: true });
  await w.deployment();
  const shared = { kind: "deployment", scope: { scopeType: "shared", projectId: "10", installationId: "inst" }, deploymentId: "dep" };
  const outcome = await w.runtime.emit(owner, requestReport({ requestId: "r5", issueKey: "PAY-5", change: "waiting_overdue", version: 1,
    summary: "Mina's private follow-up", deployment: shared as never }));
  expect(outcome.recipientId).not.toBe("lead");
  expect([...w.transport.delivered.values()].some(s => s.recipientId === "lead")).toBe(false);
});

test("stale acknowledgements cannot silence a replacement report or mark its earlier versions",async()=>{
  const w=world();
  await w.deployment();
  const first=commandReport(w.source,"Critical","First",1);
  await w.runtime.emit(owner,first);
  await w.runtime.emit(owner,commandReport(w.source,"Critical","New",2));
  await expect(w.runtime.acknowledge(owner,first.incidentId,1)).rejects.toThrow("NOT_AVAILABLE");
  await w.runtime.acknowledge(owner,first.incidentId,2);
  expect((await w.runtime.inbox(owner)).map(e=>[e.version,e.acknowledged])).toEqual([[2,true],[1,false]]);
});

test("report producers never drop the last access dependency to fit the limit",async()=>{
  const w=world();
  const source={...w.source,dependencies:Array.from({length:50},(_,i)=>({kind:"issue" as const,id:String(i+1)}))};
  for(const report of [commandReport(source,"Critical","Blocked"),workflowReport(source,"failed",1)!]){
    expect(report.sourceRefs).toContain("issue:50");
    await expect(w.runtime.emit(owner,report)).rejects.toThrow();
  }
});

test.each([false,true])("only the matching area pause holds a report (project=%s)", async projectRoom=>{
  const w=world({projectRoom});
  await w.deployment();
  const pause=async(id:string)=>{
    const area=projectRoom ? {kind:"project",installationId:"inst",projectId:id}
      : {kind:"personal",installationId:"inst",ownerAccountId:id};
    const state={safety:{stopped:false,stopEpoch:0},controls:{scopes:{area:{target:{kind:"area",area},state:"paused"}}}};
    await w.store.transition({installationId:"inst",area:"execution"},"ledger",state,()=>({state,result:null}));
  };
  await pause("other");
  expect((await w.runtime.emit(owner,commandReport(w.source,"Critical","First"))).outcome).toBe("delivered");
  await pause(projectRoom?"10":"mina");
  expect(await w.runtime.emit(owner,commandReport({...w.source,taskId:"next"},"Critical","Next")))
    .toMatchObject({outcome:"held",reason:"root_stopped"});
  expect(w.transport.calls).toBe(1);
});

test("a room leader is resolved by active assignment rather than the internal deployment id",async()=>{
  const w=world();
  await w.deployment();
  await w.store.transition<any,void>(personalArea,"studio:deployments:v1",null,state=>{
    const record=state.deployments[0];
    return {state:{...state,deployments:[{...record,assignmentId:"dep",
      deployment:{...record.deployment,deploymentId:"sdep-real"}}]},result:undefined};
  });
  expect(await w.runtime.emit(owner,commandReport(w.source,"High","Needs a decision")))
    .toMatchObject({outcome:"delivered",destination:"leader",recipientId:"lead"});
});
