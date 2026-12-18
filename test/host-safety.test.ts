import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import {
  safetyGateFrom, safetyHost, scopeAdmission, type EmergencyPort, type SafetyHostDeps, type UsageDisplay
} from "../src/forge/hosts/safety";
import type { Caller } from "../src/forge/hosts/common";
import type {
  ControlData, IncidentItem, IncidentRecord, SafetyListData, UsageEntry, UsageLimit, WorkItem
} from "../src/domain/safety-center/index";
import { InMemoryGuardianPolicyStore } from "../src/domain/guardian/index";

const INSTALL = "inst-1";
const NOW = Date.UTC(2026, 11, 18, 1, 0, 0);
const PROJECT = "10000";

function revisions() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const caller = (accountId: string, projectId?: string): Caller =>
  ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "safety-center", ...(projectId ? { projectId } : {}) });

const personal = (owner: string) => ({ installationId: INSTALL, kind: "personal" as const, ownerAccountId: owner });
const project = { installationId: INSTALL, kind: "project" as const, projectId: PROJECT };

function work(taskId: string, area: WorkItem["area"], owner: string, enqueuedAt = NOW - 10_000): WorkItem {
  return { taskId, rootTaskId: "root-" + taskId, agentId: "agent-" + taskId, teamId: "team-" + taskId, area,
    ownerAccountId: owner, origin: "user", enqueuedAt, state: "running", approval: null,
    inFlight: { callId: "call-" + taskId, kind: "model" } };
}

function incident(id: string, area: IncidentRecord["area"]): IncidentRecord {
  return { incidentId: id, version: 1, area, rootTaskId: "root-1", taskId: "task-1", agentId: "agent-1", teamId: "team-1",
    causePath: ["jira:PAY-1", "team-1", "agent-1", "task-1"], ruleId: "R-1", source: "rule", action: "denied",
    recoveryActor: "owner", status: "open", occurredAt: NOW - 1000, taskAiAccess: "allowed", guardianCost: null,
    evidence: [{ sourceId: "s1", visibility: "shared" }, { sourceId: "secret", visibility: "restricted" }] };
}

function fakeEmergency() {
  const ledger = { stopped: false, stopEpoch: 0 };
  const port: EmergencyPort = {
    status: vi.fn(async () => ({ ...ledger })),
    stop: vi.fn(async (_id: string, epoch: number) => {
      if (epoch !== ledger.stopEpoch) throw Error("VERSION_CONFLICT");
      ledger.stopped = true; ledger.stopEpoch += 1;
      return { ...ledger };
    }),
    resume: vi.fn(async (_id: string, epoch: number) => {
      if (epoch !== ledger.stopEpoch) throw Error("VERSION_CONFLICT");
      ledger.stopped = false; ledger.stopEpoch += 1;
      return { ...ledger };
    })
  };
  return { ledger, port };
}

function setup(store = revisions(), shared?: { open: WorkItem[]; emergency: ReturnType<typeof fakeEmergency> }) {
  const clock = { t: NOW, now() { return this.t; } };
  const open: WorkItem[] = shared?.open ?? [work("task-mina", personal("acct-mina"), "acct-mina"), work("task-pay", project, "acct-jin")];
  const emergency = shared?.emergency ?? fakeEmergency();
  const usage = { entries: [] as UsageEntry[], limits: [] as UsageLimit[], prices: [] as any[] };
  const resubmit = vi.fn();
  const deps: SafetyHostDeps = {
    store,
    permissions: {
      project: vi.fn(async (accountId: string, projectId: string) => projectId !== PROJECT ? null
        : { browse: true, admin: accountId === "acct-lead" }),
      issue: vi.fn(async () => null)
    },
    admins: { jiraAdmin: vi.fn(async (accountId: string) => accountId === "acct-admin") },
    emergency: emergency.port,
    execution: { openWork: () => open, cancel: ids => Object.fromEntries(ids.map(id => [id, "cancelled" as const])), resubmit },
    directory: {
      teamArea: id => open.find(w => w.teamId === id)?.area ?? null,
      agentArea: id => open.find(w => w.agentId === id)?.area ?? null
    },
    policy: { allows: () => ({ ok: true }) },
    budget: { canResume: () => ({ ok: true }), billingStatus: () => "reserved" },
    incidents: { list: () => [incident("inc-mina", personal("acct-mina")), incident("inc-pay", project)] },
    incidentAccess: { canView: () => true },
    usage: { currency: "USD", entries: () => usage.entries, prices: () => usage.prices, limits: () => usage.limits },
    guardianPolicies: new InMemoryGuardianPolicyStore({ version: 1, settings: { mode: "alert", sensitivity: "standard",
      extraRules: [], reporting: "activity", limits: { maxCostPerReview: 1000, maxConcurrent: 2, timeoutMs: 1000,
        isolateAfterFailures: 3, isolateAfterAlerts: 10 } }, adjustable: { project: ["mode"], personal: ["mode"] } }),
    clock
  };
  return { deps, store, clock, open, emergency, usage, resubmit };
}

const control = (target: object, command: string, key: string) =>
  ({ action: "control", idempotencyKey: key, target, command });

describe("safety host: Emergency Stop", () => {
  test("a non-admin cannot emergency-stop and the run ledger is untouched", async () => {
    const { deps, emergency } = setup();
    for (const who of ["acct-lead", "acct-mina"]) {
      const result = await safetyHost(deps, caller(who, PROJECT), control({ kind: "installation" }, "emergency_stop", "key-stop-" + who));
      expect(result).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    }
    expect(emergency.port.stop).not.toHaveBeenCalled();
    expect(emergency.ledger.stopped).toBe(false);
  });

  test("stop blocks Jira actions and work; resume does not replay the previous queue", async () => {
    const { deps, store, emergency, clock, resubmit, open } = setup();
    const gate = safetyGateFrom(store, { resolve: async () => ({ projectId: PROJECT }) },
      async () => ({ area: project, teamId: "team-x", agentId: "agent-x", taskId: "task-x" }));
    const action = { installationId: INSTALL, accountId: "acct-jin", actionId: "a1", kind: "comment" as const,
      target: { type: "issue" as const, issueId: "10001" }, at: new Date(NOW).toISOString() };
    expect(await gate.admit(action)).toEqual({ ok: true });

    const stop = await safetyHost(deps, caller("acct-admin"), control({ kind: "installation" }, "emergency_stop", "key-stop-0001"));
    expect(stop.ok).toBe(true);
    expect((stop as { data: ControlData }).data.state).toBe("Stopped");
    expect(emergency.ledger.stopped).toBe(true);
    expect(await gate.admit(action)).toEqual({ ok: false, code: "STOPPED" });
    expect(await scopeAdmission(store).admit(INSTALL, open[1]!, open[1]!.enqueuedAt)).toEqual({ ok: false, reason: "STOPPED" });

    clock.t = NOW + 60_000;
    const resume = await safetyHost(deps, caller("acct-admin"), control({ kind: "installation" }, "emergency_resume", "key-resume-01"));
    expect(resume.ok).toBe(true);
    const data = (resume as { data: ControlData }).data;
    expect(data.notReplayed).toEqual(["task-mina", "task-pay"]);
    expect(data.resubmitted).toBeNull();
    expect(resubmit).not.toHaveBeenCalled();
    expect(emergency.ledger.stopped).toBe(false);
    // Work queued before the stop stays fenced; fresh work runs.
    expect(await scopeAdmission(store).admit(INSTALL, open[1]!, open[1]!.enqueuedAt)).toEqual({ ok: false, reason: "STALE" });
    expect(await scopeAdmission(store).admit(INSTALL, open[1]!, clock.t + 1)).toEqual({ ok: true });
    expect(await gate.admit({ ...action, at: new Date(clock.t + 1).toISOString() })).toEqual({ ok: true });
  });

  test("a replayed stop request never undoes a later resume", async () => {
    const { deps, emergency } = setup();
    const admin = caller("acct-admin");
    await safetyHost(deps, admin, control({ kind: "installation" }, "emergency_stop", "key-stop-0001"));
    await safetyHost(deps, admin, control({ kind: "installation" }, "emergency_resume", "key-resume-01"));
    const replay = await safetyHost(deps, admin, control({ kind: "installation" }, "emergency_stop", "key-stop-0001"));
    expect(replay.ok).toBe(true);
    expect(emergency.ledger.stopped).toBe(false);
    expect(emergency.port.stop).toHaveBeenCalledTimes(1);
  });
});

describe("safety host: personal controls and visibility", () => {
  test("persisted controls are visible from a new host instance", async () => {
    const first = setup();
    const paused = await safetyHost(first.deps, caller("acct-mina"), control({ kind: "personal" }, "pause", "key-pause-mina"));
    expect(paused).toMatchObject({ ok: true, data: { state: "Paused" } });

    const second = setup(first.store);
    const view = await safetyHost(second.deps, caller("acct-mina"), { action: "overview", view: "personal" });
    expect(view.ok).toBe(true);
    const data = (view as { data: SafetyListData }).data;
    expect(data.controls).toEqual([expect.objectContaining({ state: "paused",
      target: { kind: "area", area: personal("acct-mina") } })]);
    expect(await scopeAdmission(first.store).admit(INSTALL, first.open[0]!, NOW + 1)).toEqual({ ok: false, reason: "STOPPED" });
  });

  test("the owner can stop their own task; another user and a Jira admin cannot", async () => {
    const { deps } = setup();
    expect(await safetyHost(deps, caller("acct-jin"), control({ kind: "task", taskId: "task-mina" }, "pause", "key-jin-pause")))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await safetyHost(deps, caller("acct-admin"), control({ kind: "task", taskId: "task-mina" }, "pause", "key-adm-pause")))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await safetyHost(deps, caller("acct-mina"), control({ kind: "agent", agentId: "agent-task-mina" }, "pause", "key-mina-agent")))
      .toMatchObject({ ok: true, data: { state: "Paused" } });
    expect(await safetyHost(deps, caller("acct-mina"), control({ kind: "task", taskId: "task-mina" }, "terminate", "key-mina-term")))
      .toMatchObject({ ok: true, data: { state: "Terminated" } });
  });

  test("another user cannot see personal controls or incidents", async () => {
    const { deps } = setup();
    await safetyHost(deps, caller("acct-mina"), control({ kind: "personal" }, "pause", "key-pause-mina"));
    const jin = await safetyHost(deps, caller("acct-jin"), { action: "overview", view: "personal" });
    const data = (jin as { data: SafetyListData }).data;
    expect(data.controls).toEqual([]);
    expect(data.incidents).toEqual([]);
    expect(data.counts.open).toBe(0);
    expect(await safetyHost(deps, caller("acct-jin"), { action: "incident", view: "personal", incidentId: "inc-mina" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    // The Jira administrator's admin view never shows personal-area incidents.
    const admin = await safetyHost(deps, caller("acct-admin"), { action: "overview", view: "admin" });
    expect((admin as { data: SafetyListData }).data.incidents.map(i => i.incidentId)).toEqual(["inc-pay"]);
  });

  test("incident detail carries the cause path and shared evidence only", async () => {
    const { deps } = setup();
    const result = await safetyHost(deps, caller("acct-mina"), { action: "incident", view: "personal", incidentId: "inc-mina" });
    const item = (result as { data: IncidentItem }).data;
    expect(item.causePath).toEqual(["jira:PAY-1", "team-1", "agent-1", "task-1"]);
    expect(item.evidenceIds).toEqual(["s1"]);
  });

  test("project admin role is read fresh: a project admin view needs a current admin grant", async () => {
    const { deps } = setup();
    expect(await safetyHost(deps, caller("acct-jin", PROJECT), { action: "overview", view: "admin" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    const lead = await safetyHost(deps, caller("acct-lead", PROJECT), { action: "overview", view: "admin" });
    const data = (lead as { data: SafetyListData & { guardian: unknown } }).data;
    expect(data.incidents.map(i => i.incidentId)).toEqual(["inc-pay"]);
    expect(data.policy).toEqual([expect.objectContaining({ level: "project", appliesTo: "all existing and new teams" })]);
    expect(data.guardian).toEqual({ effectiveMode: "off", reason: "first_integration_pending" });
    expect(deps.permissions.project).toHaveBeenCalledWith("acct-lead", PROJECT);
    // A project admin may pause the shared project area but not the installation.
    expect(await safetyHost(deps, caller("acct-lead", PROJECT), control({ kind: "project", projectId: PROJECT }, "pause", "key-lead-pause")))
      .toMatchObject({ ok: true, data: { state: "Paused" } });
  });

  test("rejects malformed payloads and client-supplied owners", async () => {
    const { deps } = setup();
    expect(await safetyHost(deps, caller("acct-jin"), { action: "control", idempotencyKey: "key-x-12345",
      target: { kind: "personal", ownerAccountId: "acct-mina" }, command: "pause" }))
      .toMatchObject({ ok: true }); // owner is ignored; the caller's own area is paused
    expect(await safetyHost(deps, caller("acct-mina"), { action: "overview", view: "personal" }))
      .toMatchObject({ ok: true, data: { controls: [] } });
    expect(await safetyHost(deps, caller("acct-jin"), { action: "nope" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });
});

describe("safety host: usage", () => {
  const entry = (i: number, overrides: Partial<UsageEntry> = {}): UsageEntry => ({
    callId: "c" + i, area: personal("acct-mina"), rootTaskId: "root", kind: "model", model: "m1",
    startedAt: NOW - 1000 - i, endedAt: NOW - 500, inputTokens: null, outputTokens: null, status: "settled",
    reservedCost: 100, settledCost: null, confirmedCost: null, ...overrides
  });

  test("unknown cost stays unknown and is never reported as zero", async () => {
    const { deps, usage } = setup();
    usage.entries = [entry(1)];
    const result = await safetyHost(deps, caller("acct-mina"), { action: "usage", view: "personal" });
    const data = (result as { data: UsageDisplay }).data;
    expect(data.known.day).toEqual({ estimated: "unknown", billed: "unknown", partial: true });
    expect(data.known.unitPrice).toBe("unknown");
    expect(data.known.forecast).toBe("unknown");
    expect(data.periods.day.cost.unmeasuredCalls).toBe(1);
    expect(data.periods.day.calls.total).toBe(1);
  });

  test("measured calls report tokens, unit price and estimate; billed stays unknown until confirmed", async () => {
    const { deps, usage } = setup();
    usage.prices = [{ model: "m1", inputRate: 2, outputRate: 3, currency: "USD", asOf: "2026-12-01" }];
    usage.entries = [entry(1, { inputTokens: 10, outputTokens: 5 })];
    const data = ((await safetyHost(deps, caller("acct-mina"), { action: "usage", view: "personal" })) as { data: UsageDisplay }).data;
    expect(data.known.day).toEqual({ estimated: 35, billed: "unknown", partial: true });
    expect(data.periods.day.tokens).toMatchObject({ input: 10, output: 5 });
    expect(data.periods.day.durationMs).toBe(501);
    expect(data.periods.day.peakConcurrency).toBe(1);
  });

  test.each([[6, 0, "none"], [7, 70, "notify"], [9, 90, "limit_low_priority"], [10, 100, "stop_new_paid_calls"]])(
    "%i of 10 calls reaches the %i%% threshold", async (count, level, effect) => {
      const { deps, usage } = setup();
      usage.limits = [{ scope: "personal:acct-mina", period: "day", calls: 10 }, { scope: "personal:acct-jin", period: "day", calls: 1 }];
      usage.entries = Array.from({ length: count }, (_, i) => entry(i));
      const data = ((await safetyHost(deps, caller("acct-mina"), { action: "usage", view: "personal" })) as { data: UsageDisplay }).data;
      expect(data.thresholds).toEqual([expect.objectContaining({ scope: "personal:acct-mina", measure: "calls", level, effect })]);
    });

  test("admin usage needs a fresh admin role", async () => {
    const { deps } = setup();
    expect(await safetyHost(deps, caller("acct-mina"), { action: "usage", view: "admin" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await safetyHost(deps, caller("acct-admin"), { action: "usage", view: "admin" })).toMatchObject({ ok: true });
  });
});
