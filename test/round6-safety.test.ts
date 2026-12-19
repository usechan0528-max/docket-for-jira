import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vitest";
import { initialBudget, reserveCall, settleCall, usageFor, type BudgetLimit } from "../src/domain/budget.js";
import { Guardian, resolvePolicy, type Area, type EffectiveGuardianPolicy, type GuardianReviewer, type GuardianStore, type IncidentEvent, type InstallationGuardianPolicy } from "../src/domain/guardian/index.js";
import { InMemoryGuardianStore } from "../src/domain/guardian/store.js";
import { decideAction } from "../src/domain/policy/decide.js";
import { FIRST_INTEGRATION_LAYER } from "../src/domain/policy/catalog.js";
import type { ActionPolicy } from "../src/domain/policy/types.js";
import { analyzeIssue } from "../src/domain/requests/engine.js";
import type { BudgetPort, Interpreter, IssueFacts, RequestPolicy } from "../src/domain/requests/types.js";
import { advanceRun, expireRunning, initialLedger, type Gate, type Job } from "../src/domain/runs.js";
import { incidentView } from "../src/domain/safety-center/incidents.js";
import type { CallerContext, IncidentRecord } from "../src/domain/safety-center/types.js";
import { FIRST_INTEGRATION_GATES } from "../src/forge/hosts/common.js";
import { guardianSubmit, type GuardianHostDeps } from "../src/forge/hosts/guardian.js";
import { MemoryResultStore } from "../src/forge/project/memory-store.js";
import { ProjectRuntime } from "../src/forge/project/runtime.js";
import type { ProjectJiraPort } from "../src/forge/project/types.js";
import { RevisionStore } from "../src/forge/storage.js";

function memoryRevisions() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const projectArea: Area = { installationId: "inst-1", kind: "project", projectId: "100" };
const defaultLimits = (rootTaskId: string, includeGuardian = false): BudgetLimit[] => [
  { scope: "installation", period: "day", calls: 10, cost: 1000 },
  { scope: "root:" + rootTaskId, period: "lifetime", calls: 10, cost: 500 },
  ...(includeGuardian ? [{ scope: "guardian", period: "day" as const, calls: 5, cost: 200 }] : [])
];

const makeJob = (overrides: Partial<Job> = {}): Job => ({
  rootTaskId: "root-1",
  taskId: "root-1",
  runId: "run-1",
  agentRunId: "agent-run-1",
  skillRunId: "skill-run-1",
  teamId: "team-1",
  callId: "call-1",
  action: "review_issue",
  target: "agent-1",
  inputVersion: "v1",
  path: ["agent-1"],
  sourceRefs: ["src-1"],
  deadline: 10_000,
  stopEpoch: 0,
  kind: "model",
  ...overrides
});

const makeGate = (now: number, overrides: Partial<Gate> = {}): Gate => ({
  userId: "user-1",
  area: projectArea,
  now,
  authorized: true,
  approvalValid: true,
  inputVersion: "v1",
  limits: defaultLimits("root-1"),
  maxCost: 100,
  ...overrides
});

const proposal = {
  conclusion: "Needs review",
  uncertainty: "Low",
  nextAction: "Follow up",
  sourceIds: ["src-1"]
};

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

const makeRequestPolicy = (version = "p1"): RequestPolicy => ({
  version,
  instructionsVersion: "i1",
  instructionsText: "Track explicit requests."
});

const makeFacts = (overrides: Partial<IssueFacts> = {}): IssueFacts => ({
  installationId: "inst-1",
  projectId: "100",
  issueId: "issue-1",
  issueKey: "DK-1",
  sourceVersion: 1,
  complete: true,
  status: { category: "indeterminate", name: "In Progress" },
  sources: [
    {
      id: "c-1",
      issueId: "issue-1",
      kind: "comment",
      revision: "1",
      visibility: "public",
      authorId: "u-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ kind: "text", text: "Please approve the release checklist." }],
      mentions: ["u-2"],
      references: []
    }
  ],
  ...overrides
});

const okBudget = (): BudgetPort => ({
  reserve: () => ({ ok: true, reservationId: "res-1" }),
  settle: () => undefined,
  release: () => undefined
});

const baseInterpreter = (calls: number[], role = "pm", modelVersion = "fake-1"): Interpreter => ({
  role,
  modelVersion,
  interpret: async input => {
    calls.push(1);
    const src = input.sources[0]!;
    return {
      candidates: [
        {
          sourceId: src.id,
          revision: src.revision,
          unit: 0,
          quote: src.text,
          kind: "approval",
          assignment: "single",
          responderIds: ["u-2"],
          deliverable: "release checklist approval"
        }
      ],
      claims: []
    };
  }
});

describe("round 6 safety: fake-clock permission revocation and stop/resume generations", () => {
  test("permission revoked between queueing and execution blocks start and settles late finish without output", () => {
    let now = 1000;
    let ledger = initialLedger();
    ledger = advanceRun(ledger, { type: "enqueue", job: makeJob() }, makeGate(now));

    // Clock advances and permission is revoked before execution begins.
    now = 2000;
    expect(() => advanceRun(ledger, { type: "start", callId: "call-1" }, makeGate(now, { authorized: false })))
      .toThrow("NOT_AVAILABLE");
    expect(ledger.budget.calls).toHaveLength(0);

    // Hold -> continue also fails closed when permission is revoked.
    const held = advanceRun(ledger, { type: "hold", callId: "call-1", phase: "waiting-approval" }, makeGate(now));
    expect(() => advanceRun(held, { type: "continue", callId: "call-1" }, makeGate(now + 100, { authorized: false })))
      .toThrow("NOT_AVAILABLE");

    // Start while authorized, then revoke before finish: bill settles, result is discarded.
    ledger = advanceRun(ledger, { type: "start", callId: "call-1" }, makeGate(now));
    now = 3000;
    ledger = advanceRun(ledger, { type: "finish", callId: "call-1", cost: 40, result: proposal },
      makeGate(now, { authorized: false }));
    expect(ledger.jobs[0]!.phase).toBe("failed");
    expect(ledger.jobs[0]!.result).toBeUndefined();
    expect(ledger.budget.calls[0]!.status).toBe("settled");
    expect(ledger.budget.calls[0]!.actualCost).toBe(40);
  });

  test("stop and resume advance stopEpoch and fence work enqueued in older generations", () => {
    let ledger = initialLedger();
    ledger = advanceRun(ledger, { type: "enqueue", job: makeJob({ callId: "old-call" }) }, makeGate(1000));
    ledger = advanceRun(ledger, { type: "stop" }, makeGate(1100));
    expect(ledger.safety.stopped).toBe(true);
    expect(ledger.safety.stopEpoch).toBe(1);

    ledger = advanceRun(ledger, { type: "resume" }, makeGate(1200));
    expect(ledger.safety.stopped).toBe(false);
    expect(ledger.safety.stopEpoch).toBe(2);

    expect(() => advanceRun(ledger, { type: "start", callId: "old-call" }, makeGate(1300))).toThrow("STOPPED");
    expect(ledger.budget.calls).toHaveLength(0);
  });
});

describe("round 6 safety: budget concurrency, duplicate settlement, unknown charges and parent limits", () => {
  test("shared parent ceiling allows only fitting reservation, rejects duplicate and conflicting settlements, preserves unknown", () => {
    const limits = defaultLimits("root-1");
    let budget = initialBudget();
    const first = reserveCall(budget, { rootTaskId: "root-1", callId: "c1", now: 1000, limits, maxCost: 300 });
    expect(first.ok).toBe(true);
    budget = first.state;

    // Exceeds shared root lifetime cap (500).
    const second = reserveCall(budget, { rootTaskId: "root-1", callId: "c2", now: 1001, limits, maxCost: 250 });
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("BUDGET_EXHAUSTED");

    // Duplicate callId rejected.
    const dup = reserveCall(budget, { rootTaskId: "root-1", callId: "c1", now: 1002, limits, maxCost: 10 });
    expect(dup.ok).toBe(false);
    expect(dup.reason).toBe("DUPLICATE_CALL");

    // Unknown settlement keeps full maxCost reserved.
    const unknown = settleCall(budget, "c1", null, 1100);
    expect(unknown.ok).toBe(true);
    budget = unknown.state;
    const midUsage = usageFor(budget, limits[1]!, 1100);
    expect(midUsage.reserved).toBe(300);
    expect(midUsage.unknown).toBe(300);
    expect(midUsage.charged).toBe(0);

    // Late metered receipt resolves unknown to settled.
    const settled = settleCall(budget, "c1", 120, 1200);
    expect(settled.ok).toBe(true);
    budget = settled.state;

    // Identical settlement is idempotent; conflicting settlement (including null) is rejected.
    expect(settleCall(budget, "c1", 120, 1250).ok).toBe(true);
    expect(settleCall(budget, "c1", 130, 1250)).toMatchObject({ ok: false, reason: "ALREADY_SETTLED" });
    expect(settleCall(budget, "c1", null, 1250)).toMatchObject({ ok: false, reason: "ALREADY_SETTLED" });
  });

  test("expired running job preserves unknown charge and child work cannot exceed parent deadline or lineage", () => {
    let ledger = initialLedger();
    ledger = advanceRun(ledger, { type: "enqueue", job: makeJob({ callId: "root-call", deadline: 5000 }) }, makeGate(1000));
    ledger = advanceRun(ledger, { type: "start", callId: "root-call" }, makeGate(1100));

    // Child cannot extend parent deadline or switch team/area.
    expect(() => advanceRun(ledger, {
      type: "enqueue",
      job: makeJob({ callId: "child-late", taskId: "child-1", parentTaskId: "root-1", deadline: 6000 })
    }, makeGate(1200))).toThrow("ROOT_MISMATCH");

    expect(() => advanceRun(ledger, {
      type: "enqueue",
      job: makeJob({ callId: "child-area", taskId: "child-2", parentTaskId: "root-1", deadline: 4000 })
    }, makeGate(1200, { area: { installationId: "inst-1", kind: "project", projectId: "999" } }))).toThrow("ROOT_MISMATCH");

    // Expiring the running job fails safety and marks budget unknown while keeping maxCost reserved.
    ledger = expireRunning(ledger, 5000);
    expect(ledger.jobs[0]!.phase).toBe("failed");
    expect(ledger.budget.calls[0]!.status).toBe("unknown");
    expect(ledger.budget.calls[0]!.maxCost).toBe(100);
  });
});

describe("round 6 safety: restricted comments, derived counts and cache isolation", () => {
  test("restricted comment changes do not reach the model and revoked sources drop from held assessments", async () => {
    const calls: number[] = [];
    const cache = new Map();
    const policy = makeRequestPolicy();
    const initial = await analyzeIssue(makeFacts(), policy, {
      interpreter: baseInterpreter(calls),
      budget: okBudget(),
      rootTaskId: "root-req",
      cache
    });
    expect(calls).toHaveLength(1);
    expect(initial.assessment.requests).toHaveLength(1);

    // Adding a restricted comment must not change the cache key or invoke the model again.
    const withRestricted = makeFacts({
      sourceVersion: 2,
      sources: [
        ...makeFacts().sources,
        {
          id: "c-secret",
          issueId: "issue-1",
          kind: "comment",
          revision: "1",
          visibility: "restricted",
          authorId: "u-3",
          createdAt: "2026-01-01T01:00:00.000Z",
          blocks: [{ kind: "text", text: "Confidential approval note." }],
          mentions: [],
          references: []
        }
      ]
    });
    const second = await analyzeIssue(withRestricted, policy, {
      interpreter: baseInterpreter(calls),
      budget: okBudget(),
      rootTaskId: "root-req",
      cache
    }, initial.assessment);
    expect(calls).toHaveLength(1);
    expect(second.reused).toBe(true);
    expect(second.assessment.requests).toHaveLength(1);

    // If c-1 becomes restricted during an incomplete collection, held assessment drops derived requests and counts.
    const revoked = makeFacts({
      complete: false,
      failedStage: "comments",
      sources: [{ ...makeFacts().sources[0]!, visibility: "restricted" }]
    });
    const held = await analyzeIssue(revoked, policy, {
      interpreter: baseInterpreter(calls),
      budget: okBudget(),
      rootTaskId: "root-req",
      cache
    }, initial.assessment);
    expect(held.assessment.status).toBe("held");
    expect(held.assessment.requests).toHaveLength(0);
  });

  test("incidentView excludes restricted evidence and inaccessible incidents from both items and counts", () => {
    const ctx: CallerContext = { installationId: "inst-1", accountId: "u-1", jiraAdmin: false, projectAdminOf: [] };
    const records: IncidentRecord[] = [
      {
        incidentId: "i-visible",
        version: 1,
        area: projectArea,
        rootTaskId: "r1",
        taskId: "t1",
        agentId: "a1",
        teamId: "tm1",
        causePath: ["root", "a1"],
        ruleId: "rule-1",
        source: "guardian",
        action: "alerted",
        recoveryActor: "none",
        status: "open",
        occurredAt: 1000,
        taskAiAccess: "allowed",
        guardianCost: 50,
        evidence: [
          { sourceId: "pub-1", visibility: "shared" },
          { sourceId: "sec-1", visibility: "restricted" }
        ]
      },
      {
        incidentId: "i-revoked",
        version: 1,
        area: projectArea,
        rootTaskId: "r2",
        taskId: "t2",
        agentId: "a1",
        teamId: "tm1",
        causePath: ["root", "a1"],
        ruleId: "rule-2",
        source: "rule",
        action: "denied",
        recoveryActor: "none",
        status: "open",
        occurredAt: 2000,
        taskAiAccess: "allowed",
        guardianCost: null,
        evidence: [{ sourceId: "pub-2", visibility: "shared" }]
      }
    ];
    const view = incidentView(ctx, records, () => true, { canView: (_c, r) => r.incidentId === "i-visible" });
    expect(view.items).toHaveLength(1);
    expect(view.items[0]!.evidenceIds).toEqual(["pub-1"]);
    expect(view.counts).toEqual({ ruleBlocks: 0, guardianReviews: 1, guardianCost: 50, open: 1 });
  });
});

describe("round 6 safety: Guardian routing, async stop window and deployed gates", () => {
  test("zero Guardian calls for clear denials, routine ops and self events; ambiguous case invokes fake reviewer once", async () => {
    const reviewerCalls: string[] = [];
    const reserve = vi.fn(() => ({ ok: true as const }));
    const settle = vi.fn();
    const policy: EffectiveGuardianPolicy = resolvePolicy(baseInstallationPolicy, null, projectArea);
    const reviewer: GuardianReviewer = {
      modelVersion: "fake-guardian-1",
      quote: () => 25,
      review: async input => {
        reviewerCalls.push(input.incidentId);
        return { output: { recommendation: "protect", reason: "Drift detected", sourceIds: ["c-1"] }, actualCost: 20 };
      }
    };
    const guardian = new Guardian({
      reviewer,
      budget: { reserve, settle, release: vi.fn() },
      safety: { isStopped: () => false, submit: () => ({ accepted: true }) },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => 1000 }
    });

    await guardian.reviewIncident(makeIncident({ incidentId: "clear-deny", ruleOutcome: "denied", signals: ["purpose_drift"] }), policy);
    await guardian.reviewIncident(makeIncident({ incidentId: "routine", ruleOutcome: "allowed", signals: [] }), policy);
    await guardian.reviewIncident(makeIncident({ incidentId: "self", origin: "app" }), policy);
    await guardian.reviewIncident(makeIncident({ incidentId: "ai-off", taskAiAccess: "blocked" }), policy);
    expect(reviewerCalls).toEqual([]);
    expect(reserve).not.toHaveBeenCalled();

    const ambiguous = await guardian.reviewIncident(makeIncident({ incidentId: "amb-1" }), policy);
    expect(ambiguous.outcome.kind).toBe("reviewed");
    if (ambiguous.outcome.kind === "reviewed") {
      // Capped to policy.mode ("alert") even though model proposed "protect".
      expect(ambiguous.outcome.decision.recommendation).toBe("alert");
    }
    expect(reviewerCalls).toEqual(["amb-1"]);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  test("Guardian stopped while store lookup is pending does not reserve budget, call reviewer or return cached decision", async () => {
    let stopped = false;
    const reserve = vi.fn(() => ({ ok: true as const }));
    const review = vi.fn(async () => ({
      output: { recommendation: "alert", reason: "Should not run", sourceIds: ["c-1"] },
      actualCost: 10
    }));
    const backing = new InMemoryGuardianStore();
    const store: GuardianStore = {
      getDecision: async (area, key) => {
        const value = await backing.getDecision(area, key);
        // Emergency Stop fires during the async decision lookup.
        stopped = true;
        return value;
      },
      putDecision: (area, key, decision) => backing.putDecision(area, key, decision),
      attempts: (area, incidentId, version, trigger) => backing.attempts(area, incidentId, version, trigger),
      addAttempt: (area, incidentId, version, trigger) => backing.addAttempt(area, incidentId, version, trigger),
      appendRecord: record => backing.appendRecord(record),
      listRecords: area => backing.listRecords(area),
      health: () => backing.health(),
      setHealth: health => backing.setHealth(health)
    };
    const guardian = new Guardian({
      reviewer: { modelVersion: "fake-1", quote: () => 10, review },
      budget: { reserve, settle: vi.fn(), release: vi.fn() },
      safety: { isStopped: () => stopped, submit: () => ({ accepted: true }) },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => 1000 },
      store
    });
    const policy = resolvePolicy(baseInstallationPolicy, null, projectArea);
    const result = await guardian.reviewIncident(makeIncident(), policy);

    expect(result.outcome).toEqual({ kind: "human_review", reason: "emergency_stop" });
    expect(reserve).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });

  test("deployed gates keep Guardian and Jira writes disabled and locked actions remain denied", async () => {
    expect(FIRST_INTEGRATION_GATES.guardian).toBe(false);
    expect(FIRST_INTEGRATION_GATES.jiraWrites).toBe(false);

    const review = vi.fn();
    const reserve = vi.fn(() => ({ ok: true as const }));
    const deps: GuardianHostDeps = {
      store: memoryRevisions(),
      gates: FIRST_INTEGRATION_GATES,
      permissions: { project: async () => ({ browse: true, admin: true }), issue: async () => null },
      admins: { jiraAdmin: async () => false },
      defaults: baseInstallationPolicy,
      reviewer: { modelVersion: "fake-1", quote: () => 10, review },
      budget: { reserve, settle: vi.fn(), release: vi.fn() },
      safety: { isStopped: () => false, submit: () => ({ accepted: true }) },
      access: { permissionVersion: () => "perm-1" },
      clock: { now: () => 1000 }
    };
    const submitted = await guardianSubmit(deps, makeIncident());
    expect(submitted.effectiveMode).toBe("off");
    expect(submitted.reason).toBe("first_integration_pending");
    expect(submitted.result.outcome).toEqual({ kind: "skipped", reason: "guardian_off" });
    expect(review).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();

    const policy: ActionPolicy = {
      layers: [FIRST_INTEGRATION_LAYER],
      rules: [],
      limits: { maxJiraWritesPerWindow: 20, maxNotificationsPerWindow: 20 }
    };
    const denied = decideAction(policy, {
      actor: { kind: "ai", userId: "u-1", agentId: "a-1" },
      initiatedBy: "ai",
      action: "delete_issue",
      target: { projectId: "100", issueKey: "DK-1" },
      jiraPermission: "granted",
      now: 1000,
      usage: { jiraWritesInWindow: 0, notificationsInWindow: 0 }
    });
    expect(denied.outcome).toBe("deny");
    expect(denied.code).toBe("ACTION_FORBIDDEN");
  });
});

describe("round 6 safety: ProjectRuntime versioned commit and preview isolation", () => {
  test("result and activity commit at the same version, and preview skips moved issues and stops when paused mid-loop", async () => {
    const store = new MemoryResultStore();
    const calls: number[] = [];
    const issueFacts = new Map<string, IssueFacts>([
      ["issue-1", makeFacts({ issueId: "issue-1", issueKey: "DK-1" })],
      ["issue-2", makeFacts({ issueId: "issue-2", issueKey: "DK-2" })]
    ]);
    let pauseOnSecondFetch = false;
    let runtime!: ProjectRuntime;
    const jira: ProjectJiraPort = {
      listIssues: async () => ({
        issues: [...issueFacts.values()].map(f => ({
          projectId: f.projectId,
          issueId: f.issueId,
          issueKey: f.issueKey,
          statusCategory: f.status.category,
          updatedAt: "2026-01-01T00:00:00.000Z",
          labels: []
        })),
        next: null
      }),
      getIssue: async id => {
        if (pauseOnSecondFetch && id === "issue-2") runtime.pause();
        const facts = issueFacts.get(id);
        return facts ? { kind: "facts", facts, labels: [] } : { kind: "unavailable" };
      }
    };
    runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "100",
      jira,
      store,
      interpreter: baseInterpreter(calls),
      budget: okBudget(),
      policy: makeRequestPolicy("p1"),
      clock: () => "2026-01-01T02:00:00.000Z"
    });
    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();

    const r1 = await store.get("issue-1");
    const acts = await store.activity();
    expect(r1?.resultVersion).toBe(1);
    expect(acts.filter(a => a.issueId === "issue-1").every(a => a.resultVersion === 1)).toBe(true);

    // Move issue-1 to another project before preview; preview must skip it without running the model.
    issueFacts.set("issue-1", makeFacts({ issueId: "issue-1", issueKey: "DK-1", projectId: "999", sourceVersion: 2 }));
    const draft = makeRequestPolicy("p2");
    const movedPreview = await runtime.preview(draft, ["issue-1"]);
    expect(movedPreview).toEqual({ ok: true, issues: [] });

    // Pause mid-loop during preview: preview must return STOPPED instead of continuing.
    issueFacts.set("issue-1", makeFacts({ issueId: "issue-1", issueKey: "DK-1", projectId: "100", sourceVersion: 1 }));
    pauseOnSecondFetch = true;
    const stoppedPreview = await runtime.preview(draft, ["issue-1", "issue-2"]);
    expect(stoppedPreview).toEqual({ ok: false, code: "STOPPED" });
  });
});
