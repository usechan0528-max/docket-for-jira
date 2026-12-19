import { describe, expect, test, vi } from "vitest";
import {
  initialBudget,
  reserveCall,
  settleCall,
  usageFor,
  type BudgetLimit,
  type BudgetState
} from "../src/domain/budget.js";
import {
  Guardian,
  resolvePolicy,
  type Area,
  type EffectiveGuardianPolicy,
  type GuardianBudgetPort,
  type GuardianReviewer,
  type GuardianStore,
  type IncidentEvent,
  type InstallationGuardianPolicy
} from "../src/domain/guardian/index.js";
import { InMemoryGuardianStore } from "../src/domain/guardian/store.js";

const projectArea: Area = { installationId: "inst-1", kind: "project", projectId: "100" };

const baseInstallationPolicy: InstallationGuardianPolicy = {
  version: 1,
  settings: {
    mode: "alert",
    sensitivity: "standard",
    extraRules: [],
    reporting: "activity",
    limits: {
      maxCostPerReview: 100,
      maxConcurrent: 2,
      timeoutMs: 1000,
      isolateAfterFailures: 3,
      isolateAfterAlerts: 5
    }
  },
  adjustable: { project: ["mode", "sensitivity", "limits"], personal: ["mode", "limits"] }
};

const makePolicy = (overrides: Partial<EffectiveGuardianPolicy["limits"]> = {}): EffectiveGuardianPolicy => {
  const base = resolvePolicy(baseInstallationPolicy, null, projectArea);
  return { ...base, limits: { ...base.limits, ...overrides } };
};

const makeIncident = (overrides: Partial<IncidentEvent> = {}): IncidentEvent => ({
  incidentId: "inc-1",
  version: 1,
  evidenceVersion: "e1",
  area: projectArea,
  rootTaskId: "root-1",
  taskId: "task-1",
  teamId: "team-1",
  agentId: "agent-1",
  origin: "jira",
  taskAiAccess: "allowed",
  ruleOutcome: "ambiguous",
  ruleId: "rule-drift",
  signals: ["purpose_drift"],
  evidence: [{ sourceId: "c-1", revision: "1", visibility: "shared", excerpt: "Synthetic shared text" }],
  ...overrides
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeBudgetLedger(limits: BudgetLimit[], now: () => number) {
  let state: BudgetState = initialBudget();
  const reservations: Array<{ callId: string; rootTaskId: string; maxCost: number }> = [];
  const settlements: Array<{ callId: string; actualCost: number | null; ok: boolean; reason?: string }> = [];
  const releases: string[] = [];

  const port: GuardianBudgetPort = {
    reserve(req) {
      const next = reserveCall(state, {
        rootTaskId: req.rootTaskId,
        callId: req.callId,
        now: req.now,
        limits,
        maxCost: req.maxCost
      });
      if (!next.ok) return { ok: false, reason: next.reason ?? "BUDGET_EXHAUSTED" };
      state = next.state;
      reservations.push({ callId: req.callId, rootTaskId: req.rootTaskId, maxCost: req.maxCost });
      return { ok: true };
    },
    settle(callId, actualCost) {
      const next = settleCall(state, callId, actualCost, now());
      settlements.push({ callId, actualCost, ok: next.ok, reason: next.ok ? undefined : next.reason });
      if (next.ok) state = next.state;
    },
    release(callId) {
      releases.push(callId);
      // Mirror releasing an unsent reservation in the local fake ledger.
      state = { ...state, calls: state.calls.filter(c => c.id !== callId) };
    }
  };

  return {
    port,
    reservations,
    settlements,
    releases,
    getState: () => state,
    usage: (limit: BudgetLimit) => usageFor(state, limit, now())
  };
}

function wrapStore(backing: InMemoryGuardianStore, hooks: Partial<GuardianStore>): GuardianStore {
  return {
    getDecision: hooks.getDecision ?? ((area, key) => backing.getDecision(area, key)),
    putDecision: hooks.putDecision ?? ((area, key, decision) => backing.putDecision(area, key, decision)),
    attempts: hooks.attempts ?? ((area, id, v, t) => backing.attempts(area, id, v, t)),
    addAttempt: hooks.addAttempt ?? ((area, id, v, t) => backing.addAttempt(area, id, v, t)),
    appendRecord: hooks.appendRecord ?? (record => backing.appendRecord(record)),
    listRecords: hooks.listRecords ?? (area => backing.listRecords(area)),
    health: hooks.health ?? (() => backing.health()),
    setHealth: hooks.setHealth ?? (health => backing.setHealth(health))
  };
}

const defaultLimits = (): BudgetLimit[] => [
  { scope: "installation", period: "day", calls: 10, cost: 1000 },
  { scope: "root:root-1", period: "lifetime", calls: 10, cost: 200 },
  { scope: "guardian", period: "day", calls: 5, cost: 150 }
];

describe("round 6.1 guardian races: case 1 — addAttempt stop window and rejection", () => {
  test("pause addAttempt after reservation, activate Emergency Stop, then release: zero calls, no decision, no stranded reservation", async () => {
    let stopped = false;
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const addAttemptStarted = deferred();
    const releaseAddAttempt = deferred();
    const review = vi.fn(async () => ({
      output: { recommendation: "alert", reason: "Must never run", sourceIds: ["c-1"] },
      actualCost: 25
    }));
    const submit = vi.fn(() => ({ accepted: true }));
    const putDecisionSpy = vi.fn(backing.putDecision.bind(backing));

    const store = wrapStore(backing, {
      putDecision: putDecisionSpy,
      addAttempt: async (area, incidentId, version, trigger) => {
        addAttemptStarted.resolve();
        await releaseAddAttempt.promise;
        await backing.addAttempt(area, incidentId, version, trigger);
      }
    });

    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 40, review },
      budget: budget.port,
      safety: { isStopped: () => stopped, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now },
      store
    });

    const pending = guardian.reviewIncident(makeIncident(), makePolicy());
    await addAttemptStarted.promise;

    // Reservation exists while addAttempt is paused.
    expect(budget.reservations).toHaveLength(1);
    expect(budget.usage(limits[1]!).reserved).toBe(40);

    // Activate Emergency Stop, then allow addAttempt to resolve.
    stopped = true;
    releaseAddAttempt.resolve();

    const result = await pending;
    expect(result.outcome).toEqual({ kind: "human_review", reason: "emergency_stop" });
    expect(review).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();
    expect(budget.releases).toHaveLength(1);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
    expect(budget.usage(limits[2]!).reserved).toBe(0);
    expect(budget.getState().calls).toHaveLength(0);
  });

  test("rejected addAttempt fails closed and releases the reservation for the unsent call", async () => {
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const review = vi.fn(async () => ({
      output: { recommendation: "alert", reason: "Must never run", sourceIds: ["c-1"] },
      actualCost: 25
    }));
    const submit = vi.fn(() => ({ accepted: true }));

    const store = wrapStore(backing, {
      addAttempt: async () => {
        throw new Error("synthetic addAttempt failure");
      }
    });

    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 40, review },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now },
      store
    });

    const result = await guardian.reviewIncident(makeIncident(), makePolicy());
    expect(result.outcome.kind).toBe("human_review");
    expect(review).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(budget.releases).toHaveLength(1);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
    expect(budget.usage(limits[2]!).reserved).toBe(0);
    expect(budget.getState().calls).toHaveLength(0);
  });
});

describe("round 6.1 guardian races: case 2 — delayed reviewer across stop/resume and revoked evidence", () => {
  test("delayed reviewer across stop and resume (observed via stop check) cannot authorize work or cache decision, reconciles actual cost once", async () => {
    let stopped = false;
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const reviewStarted = deferred();
    const releaseReview = deferred<{ output: unknown; actualCost: number | null }>();
    const submit = vi.fn(() => ({ accepted: true }));
    const putDecisionSpy = vi.fn(backing.putDecision.bind(backing));

    const store = wrapStore(backing, { putDecision: putDecisionSpy });
    const guardian = new Guardian({
      reviewer: {
        modelVersion: "fake-1",
        quote: () => 50,
        review: async () => {
          reviewStarted.resolve();
          return releaseReview.promise;
        }
      },
      budget: budget.port,
      safety: { isStopped: () => stopped, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now },
      store
    });

    const policy = makePolicy();
    const event = makeIncident();
    const pending = guardian.reviewIncident(event, policy);
    await reviewStarted.promise;

    // Activate stop and let a probe observe the stopped state before resume.
    stopped = true;
    const duringStop = await guardian.reviewIncident(makeIncident({ incidentId: "probe-stop" }), policy);
    expect(duringStop.outcome).toEqual({ kind: "human_review", reason: "emergency_stop" });

    // Resume before the old reviewer response resolves.
    stopped = false;
    now = 1500;
    releaseReview.resolve({
      output: { recommendation: "protect", reason: "Old generation response", sourceIds: ["c-1"] },
      actualCost: 30
    });

    const result = await pending;
    expect(result.outcome).toEqual({ kind: "human_review", reason: "emergency_stop" });
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();

    // Actual usage reconciled once under original task limits.
    expect(budget.settlements).toHaveLength(1);
    expect(budget.settlements[0]!.actualCost).toBe(30);
    expect(budget.usage(limits[1]!).charged).toBe(30);
    expect(budget.usage(limits[1]!).reserved).toBe(0);

    // A subsequent request must not reuse any cached decision from the stopped generation.
    const next = await guardian.reviewIncident(event, policy);
    expect(next.outcome).toEqual({ kind: "human_review", reason: "review_limit" });
  });

  test("revoked evidence/permission while reviewer is in flight drops decision, prevents caching and reconciles actual cost once", async () => {
    let permVersion: string | null = "perm-1";
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const reviewStarted = deferred();
    const releaseReview = deferred<{ output: unknown; actualCost: number | null }>();
    const submit = vi.fn(() => ({ accepted: true }));
    const putDecisionSpy = vi.fn(backing.putDecision.bind(backing));

    const store = wrapStore(backing, { putDecision: putDecisionSpy });
    const guardian = new Guardian({
      reviewer: {
        modelVersion: "fake-1",
        quote: () => 50,
        review: async () => {
          reviewStarted.resolve();
          return releaseReview.promise;
        }
      },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => permVersion },
      clock: { now: () => now },
      store
    });

    const event = makeIncident();
    const pending = guardian.reviewIncident(event, makePolicy());
    await reviewStarted.promise;

    // Revoke access / evidence while the reviewer is running.
    permVersion = null;
    now = 1200;
    releaseReview.resolve({
      output: { recommendation: "alert", reason: "References revoked evidence c-1", sourceIds: ["c-1"] },
      actualCost: 22
    });

    const result = await pending;
    expect(result.outcome).toEqual({ kind: "human_review", reason: "access_unavailable" });
    expect(JSON.stringify(result)).not.toContain("c-1");
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();

    // Actual usage reconciled once.
    expect(budget.settlements).toHaveLength(1);
    expect(budget.settlements[0]!.actualCost).toBe(22);
    expect(budget.usage(limits[1]!).charged).toBe(22);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
  });

  test("permission version change while reviewer is in flight invalidates response and keeps no cached decision", async () => {
    let permVersion = "perm-1";
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const reviewStarted = deferred();
    const releaseReview = deferred<{ output: unknown; actualCost: number | null }>();
    const submit = vi.fn(() => ({ accepted: true }));
    const putDecisionSpy = vi.fn(backing.putDecision.bind(backing));

    const store = wrapStore(backing, { putDecision: putDecisionSpy });
    const guardian = new Guardian({
      reviewer: {
        modelVersion: "fake-1",
        quote: () => 50,
        review: async () => {
          reviewStarted.resolve();
          return releaseReview.promise;
        }
      },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => permVersion },
      clock: { now: () => now },
      store
    });

    const pending = guardian.reviewIncident(makeIncident(), makePolicy());
    await reviewStarted.promise;

    permVersion = "perm-2";
    releaseReview.resolve({
      output: { recommendation: "alert", reason: "Stale evidence c-1", sourceIds: ["c-1"] },
      actualCost: 19
    });

    const result = await pending;
    expect(result.outcome).toEqual({ kind: "human_review", reason: "access_unavailable" });
    expect(JSON.stringify(result)).not.toContain("c-1");
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();
    expect(budget.settlements).toHaveLength(1);
    expect(budget.settlements[0]!.actualCost).toBe(19);
  });
});

describe("round 6.1 guardian races: case 3 — duplicate race, timeout with late success, and controls", () => {
  test("concurrent duplicate requests for same incident/version/trigger with different cache keys dispatch at most once and charge at most once", async () => {
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const releaseReview = deferred<{ output: unknown; actualCost: number | null }>();
    const review = vi.fn(async () => releaseReview.promise);
    const submit = vi.fn(() => ({ accepted: true }));

    // Force both async attempt lookups to return 0 before either writes addAttempt.
    let attemptReads = 0;
    const bothReadAttempts = deferred();
    const store = wrapStore(backing, {
      attempts: async (area, incidentId, version, trigger) => {
        const value = await backing.attempts(area, incidentId, version, trigger);
        attemptReads += 1;
        if (attemptReads === 2) bothReadAttempts.resolve();
        await bothReadAttempts.promise;
        return value;
      }
    });

    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 50, review },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now },
      store
    });

    const policy = makePolicy({ maxConcurrent: 2 });
    const firstPromise = guardian.reviewIncident(makeIncident({ evidenceVersion: "e1" }), policy);
    const secondPromise = guardian.reviewIncident(makeIncident({ evidenceVersion: "e2" }), policy);

    await Promise.resolve();
    releaseReview.resolve({
      output: { recommendation: "alert", reason: "Valid drift alert", sourceIds: ["c-1"] },
      actualCost: 35
    });

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    const outcomes = [first.outcome.kind, second.outcome.kind].sort();
    expect(outcomes).toEqual(["human_review", "reviewed"]);
    const held = first.outcome.kind === "human_review" ? first.outcome : second.outcome;
    expect(held).toEqual({ kind: "human_review", reason: "review_limit" });
    expect(review).toHaveBeenCalledTimes(1);
    expect(budget.reservations).toHaveLength(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(budget.usage(limits[1]!).charged).toBe(35);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
  });

  test("timeout keeps conservative reservation until late success reconciles actual cost once without submitting late recommendation", async () => {
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const backing = new InMemoryGuardianStore();
    const lateReview = deferred<{ output: unknown; actualCost: number | null }>();
    const review = vi.fn(() => lateReview.promise);
    const submit = vi.fn(() => ({ accepted: true }));
    const putDecisionSpy = vi.fn(backing.putDecision.bind(backing));

    const store = wrapStore(backing, { putDecision: putDecisionSpy });
    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 60, review },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now },
      store
    });

    const event = makeIncident();
    const result = await guardian.reviewIncident(event, makePolicy({ timeoutMs: 20 }));
    expect(result.outcome).toEqual({ kind: "human_review", reason: "timeout" });

    // Conservative accounting while cost is unknown: full maxCost remains reserved.
    expect(budget.usage(limits[1]!).reserved).toBe(60);
    expect(budget.usage(limits[1]!).unknown).toBe(60);
    expect(budget.usage(limits[1]!).charged).toBe(0);
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();

    // Late success arrives: cost is reconciled once, recommendation is discarded.
    now = 1500;
    lateReview.resolve({
      output: { recommendation: "protect", reason: "Too late", sourceIds: ["c-1"] },
      actualCost: 28
    });
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(budget.usage(limits[1]!).unknown).toBe(0);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
    expect(budget.usage(limits[1]!).charged).toBe(28);
    expect(submit).not.toHaveBeenCalled();
    expect(putDecisionSpy).not.toHaveBeenCalled();

    // Duplicate retry after timeout must not dispatch again or charge twice.
    const retry = await guardian.reviewIncident(event, makePolicy({ timeoutMs: 20 }));
    expect(retry.outcome).toEqual({ kind: "human_review", reason: "review_limit" });
    expect(review).toHaveBeenCalledTimes(1);
    expect(budget.reservations).toHaveLength(1);
  });

  test("controls: normal success reviews once within limits, clear denial skips with zero calls and zero charges", async () => {
    let now = 1000;
    const limits = defaultLimits();
    const budget = makeBudgetLedger(limits, () => now);
    const review: GuardianReviewer["review"] = vi.fn(async () => ({
      output: { recommendation: "protect", reason: "Confirmed drift", sourceIds: ["c-1"] },
      actualCost: 18
    }));
    const submit = vi.fn(() => ({ accepted: true }));

    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 40, review },
      budget: budget.port,
      safety: { isStopped: () => false, submit },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => now }
    });

    const policy = makePolicy();
    const denied = await guardian.reviewIncident(makeIncident({ incidentId: "clear-deny", ruleOutcome: "denied" }), policy);
    expect(denied.outcome).toEqual({ kind: "skipped", reason: "rule_denied" });
    expect(review).not.toHaveBeenCalled();
    expect(budget.reservations).toHaveLength(0);

    const ok = await guardian.reviewIncident(makeIncident({ incidentId: "ok-1" }), policy);
    expect(ok.outcome.kind).toBe("reviewed");
    if (ok.outcome.kind === "reviewed") {
      // Capped by policy.mode ("alert").
      expect(ok.outcome.decision.recommendation).toBe("alert");
      expect(ok.outcome.decision.cost).toBe(18);
    }
    expect(review).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(budget.usage(limits[1]!).charged).toBe(18);
    expect(budget.usage(limits[1]!).reserved).toBe(0);
  });
});
