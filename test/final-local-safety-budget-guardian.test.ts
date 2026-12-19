import { describe, expect, it } from "vitest";
import { checkExecution, failExecution, initialSafety, setStopped, type SafetyInput } from "../src/domain/safety";
import { initialBudget, reserveCall, settleCall, usageFor, type BudgetLimit } from "../src/domain/budget";
import { advanceRun, initialLedger, type Gate, type Job } from "../src/domain/runs";
import { triage } from "../src/domain/guardian/triage";
import type { EffectiveGuardianPolicy, IncidentEvent } from "../src/domain/guardian/types";

const NOW = Date.parse("2026-12-17T01:00:00.000Z");

const baseSafety = (overrides: Partial<SafetyInput> = {}): SafetyInput => ({
  userId: "u-1",
  rootTaskId: "root-1",
  callId: "c-1",
  action: "summarize",
  target: "agent-a",
  inputVersion: "v1",
  path: ["agent-a"],
  checkpoint: "enqueue",
  now: NOW,
  deadline: NOW + 60_000,
  stopEpoch: 0,
  authorized: true,
  approvalValid: true,
  kind: "model",
  ...overrides
});

const baseLimits = (rootTaskId = "root-1", extra: BudgetLimit[] = []): BudgetLimit[] => [
  { scope: "installation", period: "day", calls: 10, cost: 1000 },
  { scope: `root:${rootTaskId}`, period: "lifetime", calls: 10, cost: 1000 },
  ...extra
];

const guardianPolicy: EffectiveGuardianPolicy = {
  version: "i1",
  area: { installationId: "inst-1", kind: "project", projectId: "proj-pay" },
  mode: "protect",
  sensitivity: "standard",
  extraRules: [],
  reporting: "owner",
  limits: {
    maxCostPerReview: 500,
    maxConcurrent: 1,
    timeoutMs: 5000,
    isolateAfterFailures: 3,
    isolateAfterAlerts: 5
  }
};

const baseIncident = (overrides: Partial<IncidentEvent> = {}): IncidentEvent => ({
  incidentId: "inc-1",
  version: 1,
  area: { installationId: "inst-1", kind: "project", projectId: "proj-pay" },
  teamId: "team-1",
  agentId: "agent-a",
  taskId: "task-1",
  rootTaskId: "root-1",
  origin: "user",
  ruleOutcome: "allowed",
  signals: [],
  conflictRepeats: 1,
  taskAiAccess: "allowed",
  evidence: [],
  evidenceVersion: "ev-1",
  ...overrides
});

describe("final-local priority 3: safety, budget, and Guardian", () => {
  it("prevents cyclic delegation, excessive depth, and expired execution deadlines", () => {
    const state = initialSafety();

    const cyclic = checkExecution(state, baseSafety({ path: ["agent-a", "agent-b", "agent-a"] }));
    expect(cyclic.ok).toBe(false);
    expect(cyclic.reason).toBe("INVALID_ROUTE");

    const tooDeep = checkExecution(state, baseSafety({ path: ["a", "b", "c", "d", "e"] }));
    expect(tooDeep.ok).toBe(false);
    expect(tooDeep.reason).toBe("INVALID_ROUTE");

    const expired = checkExecution(state, baseSafety({ now: NOW, deadline: NOW }));
    expect(expired.ok).toBe(false);
    expect(expired.reason).toBe("EXPIRED");
  });

  it("enforces shared original task ID, principal binding, and duplicate dispatch protection", () => {
    let state = initialSafety();

    const first = checkExecution(state, baseSafety({ rootTaskId: "root-1", callId: "c-1", userId: "u-1" }));
    expect(first.ok).toBe(true);
    state = first.state;

    // Duplicate call ID
    const dupId = checkExecution(state, baseSafety({ rootTaskId: "root-1", callId: "c-1", userId: "u-1" }));
    expect(dupId.ok).toBe(false);
    expect(dupId.reason).toBe("DUPLICATE_CALL");

    // Different user trying to reuse same rootTaskId
    const wrongPrincipal = checkExecution(state, baseSafety({ rootTaskId: "root-1", callId: "c-2", userId: "u-2" }));
    expect(wrongPrincipal.ok).toBe(false);
    expect(wrongPrincipal.reason).toBe("INVALID_PRINCIPAL");

    // Duplicate write effect under same root returns DUPLICATE_OPERATION
    const w1 = checkExecution(state, baseSafety({
      callId: "w-1", kind: "write", action: "post_comment", target: "PAY-142", inputVersion: "v1"
    }));
    expect(w1.ok).toBe(true);
    const w2 = checkExecution(w1.state, baseSafety({
      callId: "w-2", kind: "write", action: "post_comment", target: "PAY-142", inputVersion: "v1"
    }));
    expect(w2.ok).toBe(false);
    expect(w2.reason).toBe("DUPLICATE_OPERATION");

    // Duplicate write effect across different rootTaskId returns DUPLICATE_EFFECT
    const w3 = checkExecution(w1.state, baseSafety({
      rootTaskId: "root-2", userId: "u-2", callId: "w-3", kind: "write", action: "post_comment", target: "PAY-142", inputVersion: "v1"
    }));
    expect(w3.ok).toBe(false);
    expect(w3.reason).toBe("DUPLICATE_EFFECT");
  });

  it("blocks active work on emergency stop and rejects late responses after stop and resume", () => {
    let state = initialSafety();
    const enq = checkExecution(state, baseSafety({ callId: "c-stop", stopEpoch: 0 }));
    expect(enq.ok).toBe(true);
    state = enq.state;

    const started = checkExecution(state, baseSafety({ callId: "c-stop", checkpoint: "start", stopEpoch: 0 }));
    expect(started.ok).toBe(true);
    state = started.state;

    // Emergency stop increments stopEpoch to 1
    state = setStopped(state, true);
    expect(state.stopped).toBe(true);
    expect(state.stopEpoch).toBe(1);

    const duringStop = checkExecution(state, baseSafety({ callId: "c-new", stopEpoch: 1 }));
    expect(duringStop.ok).toBe(false);
    expect(duringStop.reason).toBe("STOPPED");

    // Resume increments stopEpoch to 2
    state = setStopped(state, false);
    expect(state.stopped).toBe(false);
    expect(state.stopEpoch).toBe(2);

    // Late commit from epoch 0 must be rejected even after resume
    const lateCommit = checkExecution(state, baseSafety({ callId: "c-stop", checkpoint: "commit", stopEpoch: 2 }));
    expect(lateCommit.ok).toBe(false);
    expect(lateCommit.reason).toBe("STALE_CALL");
  });

  it("enforces parent delegation depth and deadline boundaries in runs ledger", () => {
    const gate: Gate = {
      userId: "u-1",
      now: NOW,
      authorized: true,
      approvalValid: true,
      inputVersion: "v1",
      limits: baseLimits("root-d"),
      maxCost: 10,
      safetyLimits: { maxDelegationDepth: 2 }
    };
    const mkJob = (overrides: Partial<Job>): Job => ({
      rootTaskId: "root-d",
      taskId: "root-d",
      runId: "run-d",
      agentRunId: "ar-0",
      skillRunId: "sr-0",
      teamId: "team-1",
      callId: "c-0",
      action: "delegate",
      target: "a0",
      inputVersion: "v1",
      path: ["a0"],
      sourceRefs: ["src-1"],
      deadline: NOW + 60_000,
      stopEpoch: 0,
      kind: "model",
      ...overrides
    });

    let ledger = initialLedger();
    ledger = advanceRun(ledger, { type: "enqueue", job: mkJob({}) }, gate);

    // Child trying to extend deadline beyond parent fails
    expect(() => advanceRun(ledger, {
      type: "enqueue",
      job: mkJob({ taskId: "t-1", parentTaskId: "root-d", agentRunId: "ar-1", callId: "c-1", target: "a1", path: ["a0", "a1"], deadline: NOW + 120_000 })
    }, gate)).toThrow(/ROOT_MISMATCH|INVALID_PARENT/);

    // Depth 1 allowed, depth 2 allowed, depth 3 rejected
    ledger = advanceRun(ledger, {
      type: "enqueue",
      job: mkJob({ taskId: "t-1", parentTaskId: "root-d", agentRunId: "ar-1", callId: "c-1", target: "a1", path: ["a0", "a1"] })
    }, gate);
    ledger = advanceRun(ledger, {
      type: "enqueue",
      job: mkJob({ taskId: "t-2", parentTaskId: "t-1", agentRunId: "ar-2", callId: "c-2", target: "a2", path: ["a0", "a1", "a2"] })
    }, gate);
    expect(() => advanceRun(ledger, {
      type: "enqueue",
      job: mkJob({ taskId: "t-3", parentTaskId: "t-2", agentRunId: "ar-3", callId: "c-3", target: "a3", path: ["a0", "a1", "a2", "a3"] })
    }, gate)).toThrow(/INVALID_PARENT/);
  });

  it("allows only one reservation when remaining budget covers one call, settles once, and retains unknown billing", () => {
    const tightLimits: BudgetLimit[] = [
      { scope: "installation", period: "day", calls: 5, cost: 100 },
      { scope: "root:r1", period: "lifetime", calls: 5, cost: 100 }
    ];

    let budget = initialBudget();
    const first = reserveCall(budget, { rootTaskId: "r1", callId: "b-1", now: NOW, limits: tightLimits, maxCost: 60 });
    expect(first.ok).toBe(true);
    budget = first.state;

    // Second simultaneous reservation must fail because 60 + 60 > 100
    const second = reserveCall(budget, { rootTaskId: "r1", callId: "b-2", now: NOW, limits: tightLimits, maxCost: 60 });
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("BUDGET_EXHAUSTED");

    // Settle exactly once; idempotent retry succeeds, differing amount fails
    const settled = settleCall(budget, "b-1", 40, NOW + 1000);
    expect(settled.ok).toBe(true);
    expect(settleCall(settled.state, "b-1", 40, NOW + 2000).ok).toBe(true);
    const conflict = settleCall(settled.state, "b-1", 55, NOW + 2000);
    expect(conflict.ok).toBe(false);
    expect(conflict.reason).toBe("ALREADY_SETTLED");

    // Uncertain billing retains full maxCost in reserved & unknown
    const unkReserve = reserveCall(settled.state, { rootTaskId: "r1", callId: "b-unk", now: NOW + 3000, limits: tightLimits, maxCost: 50 });
    expect(unkReserve.ok).toBe(true);
    const unkSettled = settleCall(unkReserve.state, "b-unk", null, NOW + 4000);
    expect(unkSettled.ok).toBe(true);
    const usage = usageFor(unkSettled.state, tightLimits[0]!, NOW + 5000);
    expect(usage.charged).toBe(40);
    expect(usage.reserved).toBe(50);
    expect(usage.unknown).toBe(50);
    expect(usage.calls).toBe(2);
  });

  it("enforces independent call-count and monetary limits and requires guardian scope for Guardian calls", () => {
    const callLimited: BudgetLimit[] = [
      { scope: "installation", period: "day", calls: 1, cost: 100_000 },
      { scope: "root:r-call", period: "lifetime", calls: 10, cost: 100_000 }
    ];
    let budget = initialBudget();
    const r1 = reserveCall(budget, { rootTaskId: "r-call", callId: "cl-1", now: NOW, limits: callLimited, maxCost: 1 });
    expect(r1.ok).toBe(true);
    const r2 = reserveCall(r1.state, { rootTaskId: "r-call", callId: "cl-2", now: NOW, limits: callLimited, maxCost: 1 });
    expect(r2.ok).toBe(false);
    expect(r2.reason).toBe("BUDGET_EXHAUSTED");

    // Guardian call missing guardian scope must be rejected
    const missingGuardianScope = reserveCall(initialBudget(), {
      rootTaskId: "r-g",
      callId: "g-1",
      now: NOW,
      limits: baseLimits("r-g"),
      maxCost: 10,
      guardian: true
    });
    expect(missingGuardianScope.ok).toBe(false);
    expect(missingGuardianScope.reason).toBe("MISSING_SCOPE");

    // Guardian call with guardian scope is counted once
    const withGuardian = reserveCall(initialBudget(), {
      rootTaskId: "r-g",
      callId: "g-1",
      now: NOW,
      limits: baseLimits("r-g", [{ scope: "guardian", period: "day", calls: 3, cost: 100 }]),
      maxCost: 10,
      guardian: true
    });
    expect(withGuardian.ok).toBe(true);
    expect(usageFor(withGuardian.state, { scope: "guardian", period: "day" }, NOW).calls).toBe(1);
  });

  it("routes Guardian with zero calls for self-events, normal processing, AI-blocked tasks, and definite rule violations", () => {
    expect(triage(baseIncident({ origin: "guardian" }), guardianPolicy)).toEqual({ route: "skip", reason: "self_event" });
    expect(triage(baseIncident({ origin: "app" }), guardianPolicy)).toEqual({ route: "skip", reason: "self_event" });
    expect(triage(baseIncident({ taskAiAccess: "blocked" }), guardianPolicy)).toEqual({ route: "skip", reason: "ai_blocked" });
    expect(triage(baseIncident({ ruleOutcome: "denied" }), guardianPolicy)).toEqual({ route: "skip", reason: "rule_denied" });
    expect(triage(baseIncident({ ruleOutcome: "allowed", signals: [] }), guardianPolicy)).toEqual({ route: "skip", reason: "normal" });

    // Ambiguous signal routes to review
    const ambiguous = triage(baseIncident({ signals: ["purpose_drift"] }), guardianPolicy);
    expect(ambiguous.route).toBe("review");
    if (ambiguous.route === "review") {
      expect(ambiguous.trigger).toBe("auto");
      expect(ambiguous.signals).toContain("purpose_drift");
    }

    // Isolate repeated failing action in safety engine without weakening protections
    let state = initialSafety();
    for (let i = 0; i < 3; i++) {
      const enq = checkExecution(state, baseSafety({ callId: `fail-${i}`, action: "flaky_tool", inputVersion: `v${i}` }));
      expect(enq.ok).toBe(true);
      state = failExecution(enq.state, `fail-${i}`, NOW + i * 1000, "permanent");
    }
    const fourth = checkExecution(state, baseSafety({ callId: "fail-3", action: "flaky_tool", inputVersion: "v3", now: NOW + 5000 }));
    expect(fourth.ok).toBe(false);
    expect(fourth.reason).toBe("ISOLATED");
  });
});
