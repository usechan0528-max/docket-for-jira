import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { defaultReportingSettings, type ReportingSettings } from "../src/domain/reports";
import { RevisionStore } from "../src/forge/storage";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { ReportDelivery, deploymentLeader, type OutgoingReport, type SentReport } from "../src/forge/studio-report-delivery";

// Synthetic accounts, issues and a fake messenger only. Nothing is sent outside the test.
const MIN = 60_000;
const NOON = Date.parse("2026-12-19T12:00:00Z");
const personal = (ownerAccountId = "mina") => ({ scopeType: "personal" as const, ownerAccountId, installationId: "inst" });

function world(patch: Partial<ReportingSettings> = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const clock = { now: NOON };
  const settings = new StudioReportingStore(revisions, () => clock.now);
  const sent: SentReport[] = [];
  const activity: unknown[] = [];
  const access = { revoked: new Set<string>() };
  const live = {
    leader: { id: "agent-lead", kind: "ai" as const, available: true } as null | { id: string; kind: "ai" | "user"; available: boolean },
    channel: "room-team" as string | null,
    failSend: false
  };
  const delivery = new ReportDelivery(revisions, {
    settings,
    recipients: async () => ({ owner: "mina", leader: live.leader, channel: live.channel,
      permitted: (id, refs) => !refs.some(ref => access.revoked.has(id + ":" + ref) || access.revoked.has(id)) }),
    send: async report => { if (live.failSend) throw Error("TIMEOUT"); sent.push(report); },
    activity: async entry => { activity.push(entry); }
  }, () => clock.now);
  const save = async (change: Partial<ReportingSettings>) => {
    const current = await settings.get(personal());
    await settings.save(personal(), current.version, { ...current.settings, ...change });
  };
  return { delivery, settings, sent, activity, access, live, clock, save, patch, revisions };
}

const report = (patch: Partial<OutgoingReport> = {}): OutgoingReport => ({
  eventId: "evt-1", incidentId: "inc-1", version: 1, eventType: "risk_detected", severity: "Critical",
  sourceRefs: ["PAY-1"], rootTaskId: "root-1", taskId: "task-1", origin: "personal", summary: "Release blocked", ...patch
});

test("a direct report goes to the owner once, with its original task and incident identity", async () => {
  const w = world();
  const first = await w.delivery.submit(personal(), report());
  expect(first).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina" });
  expect(w.sent).toEqual([expect.objectContaining({ recipientId: "mina", incidentId: "inc-1", version: 1, rootTaskId: "root-1", taskId: "task-1" })]);
  // The same event redelivered by a queue is not sent again.
  expect(await w.delivery.submit(personal(), report())).toMatchObject({ outcome: "delivered", duplicateEvent: true });
  // The same incident raised again inside the duplicate window is suppressed and recorded.
  expect(await w.delivery.submit(personal(), report({ eventId: "evt-2" }))).toMatchObject({ outcome: "suppressed", reason: "duplicate" });
  // A newer version of the incident is sent.
  expect(await w.delivery.submit(personal(), report({ eventId: "evt-3", version: 2 }))).toMatchObject({ outcome: "delivered" });
  expect(w.sent).toHaveLength(2);
  expect(w.activity.length).toBeGreaterThanOrEqual(3);
});

test("quiet hours hold a normal report until they end; access revoked meanwhile stops it at delivery time", async () => {
  const w = world();
  await w.save({ quietHours: { enabled: true, startMinute: 11 * 60, endMinute: 13 * 60, allowCritical: true },
    severity: { ...defaultReportingSettings().severity, High: { destination: "personal", timing: "immediate" } } });
  const held = await w.delivery.submit(personal(), report({ severity: "High" }));
  expect(held).toMatchObject({ outcome: "held", reason: "quiet_hours", deliverAt: NOON + 60 * MIN });
  expect(await w.delivery.nextDueAt(personal())).toBe(NOON + 60 * MIN);
  // Not yet due: nothing happens.
  w.clock.now += 30 * MIN;
  expect(await w.delivery.reevaluate(personal())).toEqual([]);
  // Critical passes quiet hours because the person allowed it.
  expect(await w.delivery.submit(personal(), report({ eventId: "c", incidentId: "inc-c", severity: "Critical" }))).toMatchObject({ outcome: "delivered" });
  // The owner loses access to the issue before the held report is due.
  w.access.revoked.add("mina:PAY-1");
  w.clock.now += 30 * MIN;
  const outcomes = await w.delivery.reevaluate(personal());
  expect(outcomes).toEqual([expect.objectContaining({ incidentId: "inc-1", outcome: "suppressed", reason: "no_permitted_recipient" })]);
  expect(w.sent.map(s => s.incidentId)).toEqual(["inc-c"]);
  expect(await w.delivery.nextDueAt(personal())).toBeNull();
});

test("access revoked between the decision and the send is caught right before sending", async () => {
  const w = world();
  let first = true;
  const delivery = new ReportDelivery(w.revisions, {
    settings: w.settings,
    recipients: async () => {
      const revoked = !first;
      first = false;
      return { owner: "mina", leader: null, channel: null, permitted: () => !revoked };
    },
    send: async report => { w.sent.push(report); }, activity: async () => undefined
  }, () => w.clock.now);
  expect(await delivery.submit(personal(), report())).toMatchObject({ outcome: "suppressed", reason: "no_permitted_recipient" });
  expect(w.sent).toEqual([]);
});

test("leader reports: a paused or missing leader never receives them and the fallback is explicit and visible", async () => {
  const w = world();
  const leaderReport = report({ severity: "High" });
  expect(await w.delivery.submit(personal(), leaderReport)).toMatchObject({ outcome: "delivered", destination: "leader", recipientId: "agent-lead" });

  w.live.leader = { id: "agent-lead", kind: "ai", available: false };
  const paused = await w.delivery.submit(personal(), report({ eventId: "p", incidentId: "inc-p", severity: "High" }));
  expect(paused).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina",
    fallback: { wanted: "leader", used: "personal", reason: "leader_unavailable" } });

  // With an activity-only fallback, a missing leader means nobody is messaged and the record says why.
  await w.save({ leaderFallback: "activity_only" });
  w.live.leader = null;
  const missing = await w.delivery.submit(personal(), report({ eventId: "m", incidentId: "inc-m", severity: "High" }));
  expect(missing).toMatchObject({ outcome: "activity_only", fallback: { wanted: "leader", used: "activity_only" } });
  expect(w.sent.map(s => s.recipientId)).toEqual(["agent-lead", "mina"]);
});

test("deploymentLeader follows effective leadership and never promotes anyone", () => {
  const base = { leaderMode: "ai_leader" as const, leaderAgentId: "agent-lead", leaderSuspended: false };
  expect(deploymentLeader({ ...base, scope: personal() }, "mina")).toEqual({ id: "agent-lead", kind: "ai", available: true });
  expect(deploymentLeader({ ...base, leaderSuspended: true, scope: personal() }, "mina")).toEqual({ id: "agent-lead", kind: "ai", available: false });
  expect(deploymentLeader({ leaderMode: "user_leader", leaderAgentId: null, scope: personal() }, "mina")).toEqual({ id: "mina", kind: "user", available: true });
  // A shared user-led team names no person, so there is no leader to route to.
  expect(deploymentLeader({ leaderMode: "user_leader", leaderAgentId: null,
    scope: { scopeType: "shared", projectId: "43", installationId: "inst" } }, "mina")).toBeNull();
  expect(deploymentLeader({ leaderMode: "leaderless", leaderAgentId: null, scope: personal() }, "mina")).toBeNull();
});

test("a personal report is never sent into a shared project channel", async () => {
  const w = world();
  const sharedChannel = await w.delivery.submit(personal(), report({ severity: "Normal", channelScope: "shared" }));
  // Normal is batched first; at the batch boundary it is routed to the owner, not the shared channel.
  expect(sharedChannel).toMatchObject({ outcome: "held", reason: "batched" });
  w.clock.now += 15 * MIN;
  const [result] = await w.delivery.reevaluate(personal());
  expect(result).toMatchObject({ outcome: "delivered", destination: "personal", recipientId: "mina",
    fallback: { wanted: "team_channel", reason: "no_channel" } });
  // A shared-origin report may use the authorized team channel.
  const team = await w.delivery.submit(personal(), report({ eventId: "s", incidentId: "inc-s", severity: "Normal", origin: "shared", channelScope: "shared" }));
  expect(team).toMatchObject({ outcome: "held" });
  w.clock.now += 15 * MIN;
  expect(await w.delivery.reevaluate(personal())).toEqual([expect.objectContaining({ incidentId: "inc-s", destination: "team_channel", recipientId: "room-team" })]);
});

test("snooze, reminders, escalation and acknowledgement", async () => {
  const w = world();
  await w.save({ reminder: { enabled: true, afterMinutes: 60, max: 1 }, escalation: { enabled: true, afterMinutes: 180 },
    severity: { ...defaultReportingSettings().severity, High: { destination: "leader", timing: "immediate" } } });
  await w.delivery.submit(personal(), report({ severity: "High" }));
  expect(w.sent.map(s => [s.recipientId, s.reason])).toEqual([["agent-lead", "routed"]]);
  // A reminder after an hour, once.
  w.clock.now += 60 * MIN;
  await w.delivery.reevaluate(personal());
  expect(w.sent.map(s => s.reason)).toEqual(["routed", "reminder"]);
  w.clock.now += 60 * MIN;
  await w.delivery.reevaluate(personal());
  expect(w.sent).toHaveLength(2);
  // Escalation to the owner once, three hours after it was first raised.
  w.clock.now += 60 * MIN;
  await w.delivery.reevaluate(personal());
  expect(w.sent.at(-1)).toMatchObject({ recipientId: "mina", reason: "escalated" });
  w.clock.now += 600 * MIN;
  await w.delivery.reevaluate(personal());
  expect(w.sent).toHaveLength(3);

  // A snoozed incident waits; acknowledgement ends everything for it.
  const snoozeView = await w.settings.get(personal());
  await w.settings.snooze(personal(), snoozeView.version, 30, "inc-2");
  expect(await w.delivery.submit(personal(), report({ eventId: "e2", incidentId: "inc-2", severity: "High" })))
    .toMatchObject({ outcome: "held", reason: "snoozed" });
  await w.delivery.acknowledge(personal(), "inc-2");
  w.clock.now += 31 * MIN;
  expect(await w.delivery.reevaluate(personal())).toEqual([]);
  expect(w.sent).toHaveLength(3);
});

test("watched-only settings record unwatched reports as activity and a failed send is retried under the same key", async () => {
  const w = world();
  await w.save({ watchMode: "watched_only", watchedIssues: ["PAY-9"] });
  expect(await w.delivery.submit(personal(), report())).toMatchObject({ outcome: "activity_only", reason: "not_watched" });
  w.live.failSend = true;
  expect(await w.delivery.submit(personal(), report({ eventId: "w", incidentId: "inc-w", sourceRefs: ["PAY-9"] })))
    .toMatchObject({ outcome: "failed" });
  w.live.failSend = false;
  const [retry] = await w.delivery.reevaluate(personal());
  expect(retry).toMatchObject({ outcome: "delivered", incidentId: "inc-w" });
  expect(new Set(w.sent.map(s => s.deliveryKey)).size).toBe(w.sent.length);
  // Another person's queue is separate and cannot be read or driven.
  await expect(w.delivery.reevaluate({ ...personal("joon") }, { accountId: "mina" })).rejects.toThrow();
});

test.each(["stop","acknowledge"] as const)("A concurrent %s during final recipient resolution prevents transport",async action=>{
  const w=world();
  let active=true, reads=0;
  const delivery=new ReportDelivery(w.revisions,{
    settings:w.settings,
    active:async()=>active,
    recipients:async()=>{
      if(++reads===2){
        if(action==="stop") active=false;
        else await w.delivery.acknowledge(personal(),"inc-1");
      }
      return {owner:"mina",leader:null,channel:null,permitted:()=>true};
    },
    send:async item=>{w.sent.push(item);},
    activity:async()=>{}
  },()=>w.clock.now);
  await delivery.submit(personal(),report());
  expect(reads).toBe(2);
  expect(w.sent).toHaveLength(0);
});
