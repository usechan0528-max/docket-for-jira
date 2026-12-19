import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import type { ReportingSettings } from "../src/domain/reports";
import type { RoomGrant } from "../src/forge/chat";
import { RevisionStore, type Scope } from "../src/forge/storage";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { StudioReportRuntime, commandReport, type ReportRuntimePorts, type WorkflowReportSource } from "../src/forge/studio-report-runtime";
import type { OutgoingReport, SentReport } from "../src/forge/studio-report-delivery";

// Synthetic accounts, rooms and issues with a fake transport and clock. No Jira, model or external message.
const MIN = 60_000;
const NOON = Date.parse("2026-12-19T12:00:00Z");
const owner = { installationId: "inst", accountId: "mina" };
const personalScope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const roomScope: Exclude<Scope, { area: "execution" }> = { installationId: "inst", area: "personal", ownerId: "mina" };
const quiet = { quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: false } };

function world(extra: Partial<ReportRuntimePorts> = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const clock = { now: NOON };
  const revoked = new Set<string>();
  const live = { roomGone: false, roomUnknown: false, members: ["mina", "joon"], roomCalls: 0 };
  const sent: SentReport[] = [];
  const grant = (): RoomGrant => ({
    scope: roomScope, scopeKey: "sk", title: "Team", canSend: true, canPin: false, allowedCommands: ["/report"], references: [],
    current: () => true, canRead: (id, ref) => !revoked.has(id + ":" + ref.kind + ":" + ref.id),
    room: { id: "room", installationId: "inst", teamId: "dep", kind: "team", leaderId: "lead", groups: {},
      members: [...live.members.map(id => ({ id, kind: "human", name: id })), { id: "lead", kind: "agent", name: "Lead" }] }
  } as RoomGrant);
  const runtime = new StudioReportRuntime(store, {
    room: async () => { live.roomCalls++; if (live.roomUnknown) throw Error("timeout"); return live.roomGone ? null : grant(); },
    evidenceAccess: async (subject, refs) => refs.every(r => !revoked.has(subject.accountId + ":" + r)),
    transport: async report => { sent.push(report); },
    ...extra
  }, () => clock.now);
  const settings = new StudioReportingStore(store, () => clock.now);
  const save = async (change: Partial<ReportingSettings>) => {
    const current = await settings.get(personalScope);
    await settings.save(personalScope, current.version, { ...current.settings, ...change });
  };
  // A run that produced no Jira dependency: its only evidence is the workflow message itself.
  const source: WorkflowReportSource = { taskId: "task-1", rootTaskId: "root-1", teamId: "dep", scope: roomScope, roomId: "room",
    roomKind: "team", scopeKey: "sk", dependencies: [], stopEpoch: 0, agentId: "lead" };
  return { store, clock, revoked, live, sent, runtime, save, source };
}

const ownerRouted = (refs: string[], route: OutgoingReport["route"] = { kind: "owner" }): OutgoingReport => ({
  eventId: "e:" + refs.join(","), incidentId: "i:" + refs.join(","), version: 1, eventType: "risk_detected", severity: "Critical",
  sourceRefs: refs, rootTaskId: "root-9", taskId: "task-9", origin: "personal", summary: "Run finished with a risk", route });

test("a held workflow-only report is not delivered once its owner left the room during the delay", async () => {
  const w = world();
  await w.save(quiet);
  const report = commandReport(w.source, "Critical", "Release blocked");
  expect(report.sourceRefs).toEqual(["message:task-1"]);
  expect(await w.runtime.emit(owner, report)).toMatchObject({ outcome: "held", reason: "quiet_hours" });
  w.live.members = ["joon"];
  w.clock.now += 60 * MIN;
  expect(await w.runtime.tick("inst")).toBe(0);
  expect(w.sent).toHaveLength(0);
  expect(await w.runtime.inbox(owner)).toEqual([]);
  // The record of a report nobody may read would itself reveal it.
  expect((await w.runtime.activityLog(owner)).some(a => a.outcome === "delivered")).toBe(false);
});

test("a held workflow-only report waits while the room cannot be checked and is delivered when it can", async () => {
  const w = world();
  await w.save(quiet);
  await w.runtime.emit(owner, commandReport(w.source, "Critical", "Release blocked"));
  w.live.roomUnknown = true;
  w.clock.now += 60 * MIN;
  expect(await w.runtime.tick("inst")).toBe(0);
  expect((await w.runtime.activityLog(owner)).at(-1)).toMatchObject({ outcome: "held", reason: "access_unknown" });
  w.live.roomUnknown = false;
  w.clock.now += 5 * MIN;
  expect(await w.runtime.tick("inst")).toBe(1);
  expect(w.sent).toEqual([expect.objectContaining({ recipientId: "mina", sourceRefs: ["message:task-1"] })]);
});

test("a workflow-only reference outside a room is not evidence of access: nothing is sent", async () => {
  const w = world();
  for (const refs of [["run:call-1"], ["message:task-9"], ["message:task-9", "run:call-1"]]) {
    expect(await w.runtime.emit(owner, ownerRouted(refs))).toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
  }
  // Mixed with a readable issue, the unverifiable workflow reference still decides.
  expect(await w.runtime.emit(owner, ownerRouted(["message:task-9", "issue:PAY-1"])))
    .toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
  // The same holds for a deployment route, which has no room to ask.
  expect(await w.runtime.emit(owner, ownerRouted(["run:call-2"], { kind: "deployment", scope: personalScope, deploymentId: "dep" })))
    .toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
  expect(w.sent).toHaveLength(0);
  expect(await w.runtime.inbox(owner)).toEqual([]);
});

test("an owner-specific workflow check decides those references, and an unknown answer holds the report", async () => {
  const answer: { value: boolean | "unknown"; asked: { subject: string; refs: readonly string[] }[] } = { value: "unknown", asked: [] };
  const w = world({ workflowAccess: async (subject, refs) => { answer.asked.push({ subject: subject.accountId, refs }); return answer.value; } });
  expect(await w.runtime.emit(owner, ownerRouted(["run:call-1", "issue:PAY-1"]))).toMatchObject({ outcome: "held", reason: "access_unknown" });
  expect(answer.asked[0]).toEqual({ subject: "mina", refs: ["run:call-1"] });
  expect(w.sent).toHaveLength(0);
  answer.value = true;
  w.clock.now += 5 * MIN;
  expect(await w.runtime.tick("inst")).toBe(1);
  expect(await w.runtime.inbox(owner)).toHaveLength(1);
  // Withdrawn afterwards: the delivered summary is no longer shown or counted.
  answer.value = false;
  expect(await w.runtime.inbox(owner)).toEqual([]);
  answer.value = "unknown";
  expect(await w.runtime.inbox(owner)).toEqual([]);
});

test("the inbox rechecks a delivered room report against the room, not only its Jira references", async () => {
  const w = world();
  const mixed: WorkflowReportSource = { ...w.source, taskId: "task-2", dependencies: [{ kind: "issue", id: "PAY-1" }] };
  await w.runtime.emit(owner, commandReport(w.source, "Critical", "Workflow only"));
  await w.runtime.emit(owner, commandReport(mixed, "Critical", "With an issue"));
  expect((await w.runtime.inbox(owner)).map(e => e.summary)).toEqual(["With an issue", "Workflow only"]);

  w.live.roomGone = true;
  expect(await w.runtime.inbox(owner)).toEqual([]);
  w.live.roomGone = false;
  w.live.roomUnknown = true;
  expect(await w.runtime.inbox(owner)).toEqual([]);
  w.live.roomUnknown = false;
  w.live.members = ["joon"];
  expect(await w.runtime.inbox(owner)).toEqual([]);
  w.live.members = ["mina", "joon"];
  w.revoked.add("mina:issue:PAY-1");
  expect((await w.runtime.inbox(owner)).map(e => e.summary)).toEqual(["Workflow only"]);
  w.revoked.clear();
  expect(await w.runtime.inbox(owner)).toHaveLength(2);
});

test("inbox entries expose no routing detail and one room is asked once per listing", async () => {
  const w = world();
  for (const id of ["a", "b", "c"]) await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-" + id }, "Critical", "Report " + id));
  w.live.roomCalls = 0;
  const entries = await w.runtime.inbox(owner);
  expect(entries).toHaveLength(3);
  expect(w.live.roomCalls).toBe(1);
  for (const entry of entries) {
    expect(entry).not.toHaveProperty("route");
    expect(entry).not.toHaveProperty("origin");
  }
  // The transport is not given the route either.
  for (const report of w.sent) expect(report).not.toHaveProperty("route");
});

test("without a room to ask, each room-routed entry is decided on its own references", async () => {
  // Deliver through the room, then list with a runtime that has no room port: every entry falls back to its owner.
  const w = world();
  for (const n of ["1", "2"]) await w.runtime.emit(owner, commandReport({ ...w.source, taskId: "task-" + n,
    dependencies: [{ kind: "issue", id: "PAY-" + n }] }, "Critical", "Report " + n));
  const listing = new StudioReportRuntime(w.store, { workflowAccess: async () => true,
    evidenceAccess: async (subject, refs) => refs.every(r => !w.revoked.has(subject.accountId + ":" + r)) }, () => w.clock.now);
  expect(await listing.inbox(owner)).toHaveLength(2);
  w.revoked.add("mina:issue:PAY-1");
  expect((await listing.inbox(owner)).map(e => e.summary)).toEqual(["Report 2"]);
});

test("an entry stored before routes were kept is hidden when its workflow reference cannot be checked", async () => {
  const w = world();
  await w.runtime.emit(owner, commandReport(w.source, "Critical", "Workflow only"));
  await w.store.transition<any, void>(roomScope, "studio:report-outbox:v1", { entries: [] }, state => ({ result: undefined,
    state: { entries: state.entries.map(({ route, origin, ...legacy }: Record<string, unknown>) => legacy) } }));
  expect(await w.runtime.inbox(owner)).toEqual([]);
});
