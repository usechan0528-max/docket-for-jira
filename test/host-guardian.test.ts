import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { guardianHost, guardianSubmit, type GuardianHostDeps, type GuardianStatus } from "../src/forge/hosts/guardian";
import { safetyHost, type SafetyHostDeps } from "../src/forge/hosts/safety";
import { FIRST_INTEGRATION_GATES, type Caller } from "../src/forge/hosts/common";
import type { IncidentEvent, InstallationGuardianPolicy } from "../src/domain/guardian/index";

const INSTALL = "inst-1";
const PROJECT = "10000";
const NOW = Date.UTC(2026, 11, 18, 1, 0, 0);
const area = { installationId: INSTALL, kind: "project" as const, projectId: PROJECT };

function revisions() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const defaults: InstallationGuardianPolicy = {
  version: 1,
  settings: { mode: "protect", sensitivity: "standard", extraRules: [], reporting: "activity",
    limits: { maxCostPerReview: 1000, maxConcurrent: 2, timeoutMs: 1000, isolateAfterFailures: 3, isolateAfterAlerts: 10 } },
  adjustable: { project: ["mode"], personal: ["mode"] }
};

const caller = (accountId: string, projectId?: string): Caller =>
  ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "guardian", ...(projectId ? { projectId } : {}) });

function event(overrides: Partial<IncidentEvent> = {}): IncidentEvent {
  return {
    incidentId: "inc-1", version: 1, area, teamId: "team-1", agentId: "agent-1", taskId: "task-1", rootTaskId: "root-1",
    origin: "jira", ruleOutcome: "ambiguous", signals: ["purpose_drift"], taskAiAccess: "allowed",
    evidence: [{ sourceId: "s1", revision: "r1", visibility: "shared", excerpt: "Ship on Friday" },
      { sourceId: "s2", revision: "r1", visibility: "restricted", excerpt: "private" }],
    evidenceVersion: "e1", ...overrides
  };
}
const clear = () => event({ incidentId: "inc-clear", ruleOutcome: "denied", ruleId: "R-WRITE" });
const normal = () => event({ incidentId: "inc-normal", ruleOutcome: "allowed", signals: [] });

function setup(guardian: boolean, store = revisions()) {
  const reviewer = {
    modelVersion: "fake-1",
    quote: vi.fn(() => 100),
    review: vi.fn(async () => ({ output: { recommendation: "alert", reason: "Scope drift", sourceIds: ["s1"] }, actualCost: 90 }))
  };
  const budget = { ok: true, reserve: vi.fn(), settle: vi.fn(), release: vi.fn() };
  budget.reserve.mockImplementation(() => budget.ok ? { ok: true } : { ok: false, reason: "root_budget" });
  const deps: GuardianHostDeps = {
    store, gates: { ...FIRST_INTEGRATION_GATES, guardian },
    permissions: {
      project: vi.fn(async (accountId: string, projectId: string) => projectId !== PROJECT ? null
        : { browse: true, admin: accountId === "acct-lead" }),
      issue: vi.fn(async () => null)
    },
    admins: { jiraAdmin: vi.fn(async (accountId: string) => accountId === "acct-admin") },
    defaults, reviewer, budget,
    safety: { isStopped: () => false, submit: vi.fn(() => ({ accepted: true })) },
    access: { permissionVersion: () => "perm-1" },
    clock: { now: () => NOW }
  };
  return { deps, reviewer, budget, store };
}

describe("guardian host: first-integration gate closed", () => {
  test("no incident reaches the Guardian model and the mode reports Off", async () => {
    const { deps, reviewer, budget } = setup(false);
    for (const incident of [event(), clear(), normal(), event({ incidentId: "inc-x", reviewRequestedBy: "acct-lead" })]) {
      const result = await guardianSubmit(deps, incident);
      expect(result).toMatchObject({ configuredMode: "protect", effectiveMode: "off", reason: "first_integration_pending",
        result: { outcome: { kind: "skipped", reason: "guardian_off" } } });
      expect(result.result.ruleOutcome).toBe(incident.ruleOutcome);
    }
    expect(reviewer.quote).not.toHaveBeenCalled();
    expect(reviewer.review).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });

  test("a saved setting persists but its effect stays Off", async () => {
    const { deps, store } = setup(false);
    const saved = await guardianHost(deps, caller("acct-admin"), {
      action: "configure", idempotencyKey: "key-config-1", level: "installation", expectedVersion: 1,
      settings: { mode: "alert" }
    });
    expect(saved).toMatchObject({ ok: true, data: { version: 2, configuredMode: "alert", effectiveMode: "off",
      reason: "first_integration_pending" } });
    const fresh = setup(false, store);
    const status = await guardianHost(fresh.deps, caller("acct-lead", PROJECT), { action: "status", scope: "project" });
    expect(status).toMatchObject({ ok: true, data: { configuredMode: "alert", effectiveMode: "off", policyVersion: "i2" } });
  });

  test("only a current Jira administrator changes the installation default; only a project admin changes the project", async () => {
    const { deps } = setup(false);
    expect(await guardianHost(deps, caller("acct-lead", PROJECT), { action: "configure", idempotencyKey: "key-config-2",
      level: "installation", expectedVersion: 1, settings: { mode: "off" } })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await guardianHost(deps, caller("acct-jin", PROJECT), { action: "configure", idempotencyKey: "key-config-3",
      level: "project", settings: { mode: "observe" } })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await guardianHost(deps, caller("acct-lead", PROJECT), { action: "configure", idempotencyKey: "key-config-4",
      level: "project", settings: { mode: "observe" } })).toMatchObject({ ok: true,
      data: { level: "project", configuredMode: "observe", effectiveMode: "off" } });
    expect(await guardianHost(deps, caller("acct-admin"), { action: "resetIsolation" })).toMatchObject({ ok: true });
    expect(await guardianHost(deps, caller("acct-lead"), { action: "resetIsolation" })).toMatchObject({ ok: false });
  });

  test("status hides the summary from non-admins and requires a browse grant", async () => {
    const { deps } = setup(false);
    const jin = await guardianHost(deps, caller("acct-jin", PROJECT), { action: "status", scope: "project" });
    expect((jin as { data: GuardianStatus }).data.summary).toBeNull();
    expect(await guardianHost(deps, caller("acct-jin", "20000"), { action: "status", scope: "project" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await guardianHost(deps, caller("acct-jin"), { action: "status", scope: "project" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  });
});

describe("guardian host: gate open", () => {
  test("clear violations and normal processing never call the model; ambiguous calls once per version", async () => {
    const { deps, reviewer, budget } = setup(true);
    expect((await guardianSubmit(deps, clear())).result.outcome).toEqual({ kind: "skipped", reason: "rule_denied" });
    expect((await guardianSubmit(deps, normal())).result.outcome).toEqual({ kind: "skipped", reason: "normal" });
    expect(reviewer.review).not.toHaveBeenCalled();

    const first = await guardianSubmit(deps, event());
    expect(first).toMatchObject({ effectiveMode: "protect", reason: null,
      result: { ruleOutcome: "ambiguous", outcome: { kind: "reviewed", reused: false } } });
    expect(reviewer.review).toHaveBeenCalledTimes(1);
    // Restricted evidence never reaches the model.
    expect(JSON.stringify(reviewer.review.mock.calls[0])).not.toContain("private");
    expect(budget.reserve).toHaveBeenCalledWith(expect.objectContaining({ rootTaskId: "root-1", guardian: true, maxCost: 100 }));

    expect((await guardianSubmit(deps, event())).result.outcome).toMatchObject({ kind: "reviewed", reused: true });
    // A new host instance over the same storage still deduplicates the version.
    const other = setup(true, (deps.store));
    expect((await guardianSubmit(other.deps, event())).result.outcome).toMatchObject({ kind: "reviewed", reused: true });
    expect(other.reviewer.review).not.toHaveBeenCalled();

    await guardianSubmit(deps, event({ version: 2 }));
    expect(reviewer.review).toHaveBeenCalledTimes(2);
  });

  test("budget exhaustion falls back to human review without a model call", async () => {
    const { deps, reviewer, budget } = setup(true);
    budget.ok = false;
    const result = await guardianSubmit(deps, event());
    expect(result.result).toEqual({ ruleOutcome: "ambiguous", outcome: { kind: "human_review", reason: "budget_unavailable" } });
    expect(reviewer.review).not.toHaveBeenCalled();
  });

  test("a Safety Center Emergency Stop holds Guardian with zero model calls", async () => {
    const { deps, reviewer, store } = setup(true);
    const ledger = { stopped: false, stopEpoch: 0 };
    const safetyDeps = {
      store,
      permissions: deps.permissions, admins: deps.admins,
      emergency: {
        status: async () => ({ ...ledger }),
        stop: async () => { ledger.stopped = true; ledger.stopEpoch += 1; return { ...ledger }; },
        resume: async () => { ledger.stopped = false; ledger.stopEpoch += 1; return { ...ledger }; }
      },
      execution: { openWork: () => [], cancel: () => ({}), resubmit: () => undefined },
      directory: { teamArea: () => null, agentArea: () => null },
      policy: { allows: () => ({ ok: true }) },
      budget: { canResume: () => ({ ok: true }), billingStatus: () => "none" as const },
      incidents: { list: () => [] }, incidentAccess: { canView: () => true },
      usage: { currency: "USD", entries: () => [], prices: () => [], limits: () => [] },
      clock: { now: () => NOW }
    } satisfies SafetyHostDeps;
    expect(await safetyHost(safetyDeps, caller("acct-admin"), { action: "control", idempotencyKey: "key-stop-0001",
      target: { kind: "installation" }, command: "emergency_stop" })).toMatchObject({ ok: true });
    const result = await guardianSubmit(deps, event());
    expect(result.result.outcome).toEqual({ kind: "human_review", reason: "emergency_stop" });
    expect(reviewer.review).not.toHaveBeenCalled();
  });

  test("the mode ceiling caps the recommendation and the Safety Engine decides enforcement", async () => {
    const { deps } = setup(true);
    await guardianHost(deps, caller("acct-lead", PROJECT), { action: "configure", idempotencyKey: "key-config-5",
      level: "project", settings: { mode: "observe" } });
    const result = await guardianSubmit(deps, event());
    expect(result).toMatchObject({ configuredMode: "observe", effectiveMode: "observe",
      result: { outcome: { kind: "reviewed", decision: { recommendation: "observe", proposed: "alert" } } } });
    expect(deps.safety.submit).toHaveBeenCalledWith(expect.objectContaining({ action: "record" }));
  });
});

test("a stopped root prevents Guardian reservation for a child",async()=>{
  const {store,deps,budget,reviewer}=setup(true);
  const controls={installationId:INSTALL,revision:1,stopEpoch:1,scopes:{
    opaque:{area,target:{kind:"task",taskId:"root-1"},state:"terminated",version:1,changedAt:NOW,stoppedAt:NOW,changedBy:"user"}
  }};
  await store.transition({area:"execution",installationId:INSTALL},"ledger",{controls},state=>({state,result:null}));
  await guardianSubmit(deps,event());
  expect(budget.reserve).not.toHaveBeenCalled();
  expect(reviewer.review).not.toHaveBeenCalled();
});
