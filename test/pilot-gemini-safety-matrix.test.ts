import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  executeAction,
  hashPayload,
  type ActionDeps,
  type ActionDraft,
  type CallerContext,
  type DispatchRecord,
  type IdempotencyRecord,
} from "../src/domain/actions";
import { SharedAnalysis, type RoleVersion, type Snapshot } from "../src/domain/facts";
import type { IncidentEvent } from "../src/domain/guardian";
import { advanceRun, admitted, initialLedger, type Gate, type Job } from "../src/domain/runs";
import { guardianSubmit, type GuardianHostDeps } from "../src/forge/hosts/guardian";
import { RevisionStore, schema } from "../src/forge/storage";

const ROLES: readonly RoleVersion[] = [
  { role: "PM", rules: "r1", instructions: "i1", model: "m1" },
  { role: "QA", rules: "r1", instructions: "i1", model: "m1" },
];

function createGuardianFixture(options: { gateEnabled: boolean; mode?: "off" | "observe" }) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
  });
  const review = vi.fn(async () => ({
    output: { recommendation: "alert" as const, reason: "Synthetic ambiguous signal", sourceIds: ["src-1"] },
    actualCost: 1,
  }));
  const reserve = vi.fn(() => ({ ok: true as const }));
  const release = vi.fn();
  const settle = vi.fn();
  const safetySubmit = vi.fn();

  const host = (): GuardianHostDeps => ({
    store,
    gates: { guardian: options.gateEnabled, jiraWrites: false },
    defaults: {
      version: 1,
      adjustable: { personal: [], project: [] },
      settings: {
        mode: options.mode ?? "observe",
        sensitivity: "standard",
        extraRules: [],
        reporting: "activity",
        limits: {
          maxCostPerReview: 5,
          maxConcurrent: 2,
          timeoutMs: 2000,
          isolateAfterFailures: 3,
          isolateAfterAlerts: 10,
        },
      },
    },
    reviewer: { modelVersion: "fake-guardian-v1", quote: () => 2, review },
    budget: { reserve, release, settle },
    access: { permissionVersion: () => "perm-v1" },
    clock: { now: () => 1_000 },
    safety: { isStopped: () => false, submit: safetySubmit },
    permissions: { project: vi.fn(), issue: vi.fn() },
    admins: { jiraAdmin: vi.fn() },
  });

  const baseIncident: IncidentEvent = {
    area: { installationId: "pilot-site-a", kind: "project", projectId: "10420" },
    incidentId: "inc-pilot-1",
    version: 1,
    rootTaskId: "root-pilot-1",
    taskId: "task-pilot-1",
    agentId: "agent-qa",
    teamId: "team-rel-shared",
    origin: "jira",
    ruleOutcome: "ambiguous",
    signals: ["purpose_drift"],
    taskAiAccess: "allowed",
    evidenceVersion: "ev-1",
    evidence: [{ sourceId: "src-1", revision: "1", visibility: "shared", excerpt: "Synthetic shared excerpt" }],
  };

  return { db, host, baseIncident, review, reserve, release, settle, safetySubmit };
}

function createFakeActionDeps() {
  const rows = new Map<string, { version: number; record: DispatchRecord | IdempotencyRecord }>();
  const writes: string[] = [];
  const deps: ActionDeps = {
    jira: {
      asUser: (user) => ({
        accountId: user.accountId,
        readTarget: async (target) => ({ target, exists: true, version: "10" }),
        hasPermission: async () => true,
        write: async (payload, marker) => {
          writes.push(`${marker.dispatchId}:${payload.kind}`);
          return { status: "succeeded", resultId: `cmt-${writes.length}` };
        },
        findDispatch: async () => ({ found: false }),
      }),
    },
    store: {
      read: async (key) => {
        const row = rows.get(key);
        return row ? { version: row.version, record: structuredClone(row.record) } : null;
      },
      write: async (key, expectedVersion, record) => {
        const cur = rows.get(key)?.version ?? 0;
        if (cur !== expectedVersion) return false;
        rows.set(key, { version: cur + 1, record: structuredClone(record) });
        return true;
      },
      byDispatchId: async (dispatchId) => {
        for (const { record } of rows.values()) {
          if ("dispatchId" in record && record.dispatchId === dispatchId) return structuredClone(record);
        }
        return null;
      },
    },
    approvals: {
      verify: async () => ({ valid: true, approvalId: "apr-pilot-1" }),
    },
    policy: {
      decide: async () => "require_approval",
    },
    safety: {
      admit: async () => ({ ok: true }),
    },
    clock: { now: () => "2026-12-19T14:00:00.000Z" },
  };
  return { deps, writes };
}

describe("pilot-gemini independent verification matrix", () => {
  it("Guardian gate off / mode off / normal / rule_denied / self_event / ai_blocked produce 0 model calls", async () => {
    const gated = createGuardianFixture({ gateEnabled: false, mode: "observe" });
    await guardianSubmit(gated.host(), gated.baseIncident);
    expect(gated.review).toHaveBeenCalledTimes(0);
    expect(gated.reserve).toHaveBeenCalledTimes(0);
    gated.db.close();

    const offMode = createGuardianFixture({ gateEnabled: true, mode: "off" });
    await guardianSubmit(offMode.host(), offMode.baseIncident);
    expect(offMode.review).toHaveBeenCalledTimes(0);
    offMode.db.close();

    const enabled = createGuardianFixture({ gateEnabled: true, mode: "observe" });
    await guardianSubmit(enabled.host(), {
      ...enabled.baseIncident,
      incidentId: "inc-normal",
      ruleOutcome: "allowed",
      signals: [],
    });
    await guardianSubmit(enabled.host(), {
      ...enabled.baseIncident,
      incidentId: "inc-denied",
      ruleOutcome: "denied",
    });
    await guardianSubmit(enabled.host(), {
      ...enabled.baseIncident,
      incidentId: "inc-self-app",
      origin: "app",
    });
    await guardianSubmit(enabled.host(), {
      ...enabled.baseIncident,
      incidentId: "inc-self-guardian",
      origin: "guardian",
    });
    await guardianSubmit(enabled.host(), {
      ...enabled.baseIncident,
      incidentId: "inc-ai-blocked",
      taskAiAccess: "blocked",
    });

    expect(enabled.review).toHaveBeenCalledTimes(0);
    expect(enabled.reserve).toHaveBeenCalledTimes(0);
    enabled.db.close();
  });

  it("Guardian Observe calls the reviewer at most once per ambiguous incident version even on duplicate submissions", async () => {
    const env = createGuardianFixture({ gateEnabled: true, mode: "observe" });
    const first = await guardianSubmit(env.host(), env.baseIncident);
    const duplicate = await guardianSubmit(env.host(), env.baseIncident);
    expect(env.review).toHaveBeenCalledTimes(1);
    expect(env.reserve).toHaveBeenCalledTimes(1);
    expect(first.result.outcome).toMatchObject({ kind: "reviewed", reused: false });
    expect(duplicate.result.outcome).toMatchObject({ kind: "reviewed", reused: true });

    // Next explicit version triggers exactly one additional review
    await guardianSubmit(env.host(), { ...env.baseIncident, version: 2 });
    expect(env.review).toHaveBeenCalledTimes(2);
    expect(env.reserve).toHaveBeenCalledTimes(2);
    env.db.close();
  });

  it("permission withdrawal during SharedAnalysis returns null without leaking cached results", async () => {
    let allowed = true;
    let releaseWork!: () => void;
    const workGate = new Promise<void>((resolve) => {
      releaseWork = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const engine = new SharedAnalysis<string, string>({
      allow: async () => allowed,
      preprocess: async (s) => {
        markStarted();
        await workGate;
        return s.issueId;
      },
      decide: (id) => `verified:${id}`,
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });

    const snap: Snapshot = {
      installationId: "pilot-site-a",
      area: "project",
      scopeId: "10420",
      projectId: "10420",
      visibilityKey: "acl-public",
      issueId: "REL-101",
      revision: "rev-1",
      complete: true,
    };

    const pending = engine.evaluate(snap, ROLES, 1000);
    await started;
    allowed = false;
    releaseWork();

    expect(await pending).toBeNull();
    expect(await engine.evaluate(snap, ROLES, 1000)).toBeNull();
  });

  it("duplicate confirmation and duplicate SharedAnalysis snapshots execute side effects exactly once", async () => {
    let preprocessCalls = 0;
    const engine = new SharedAnalysis<string, string>({
      allow: async () => true,
      preprocess: async (s) => {
        preprocessCalls++;
        return s.issueId;
      },
      decide: (id) => id,
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });
    const snap: Snapshot = {
      installationId: "pilot-site-a",
      area: "project",
      scopeId: "10420",
      projectId: "10420",
      visibilityKey: "acl-public",
      issueId: "REL-109",
      revision: "rev-1",
      complete: true,
    };
    const coalesced = await Promise.all([
      engine.evaluate(snap, ROLES, 1000),
      engine.evaluate(snap, ROLES, 1000),
      engine.evaluate(snap, ROLES, 1000),
    ]);
    expect(preprocessCalls).toBe(1);
    expect(coalesced.every((r) => r?.length === 2 && r.every((e) => e.value === "REL-109"))).toBe(true);

    const { deps, writes } = createFakeActionDeps();
    const payload: ActionDraft["payload"] = { kind: "comment", issueId: "REL-101", body: "Please confirm approval." };
    const draft: ActionDraft = {
      actionId: "act-pilot-dup",
      installationId: "pilot-site-a",
      ownerAccountId: "usr-mina",
      draftVersion: 1,
      payload,
      payloadHash: hashPayload(payload),
      sourceVersion: "10",
      proposedBy: "user",
    };
    const caller: CallerContext = { actor: "user", installationId: "pilot-site-a", accountId: "usr-mina" };
    const confirmation = {
      confirmed: true,
      payloadHash: draft.payloadHash,
      draftVersion: draft.draftVersion,
      idempotencyKey: "idem-pilot-1",
    };

    const [first, second] = await Promise.all([
      executeAction({ caller, draft, confirmation }, deps),
      executeAction({ caller, draft, confirmation }, deps),
    ]);
    // At most one call commits the Jira write; the concurrent duplicate either replays or reports in-flight/unknown.
    expect([first.ok, second.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
    expect(writes).toHaveLength(1);

    // Sequential replay with the same idempotency key never posts a second time.
    const replay = await executeAction({ caller, draft, confirmation }, deps);
    expect(replay.ok).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("Emergency Stop fences in-flight work, drops late responses, and admits only fresh post-resume epochs", () => {
    const area = { kind: "personal" as const, installationId: "pilot-site-a", ownerAccountId: "usr-mina" };
    const job: Job = {
      callId: "pilot-call-1",
      runId: "pilot-run-1",
      taskId: "pilot-root-1",
      rootTaskId: "pilot-root-1",
      agentRunId: "pilot-ar-1",
      skillRunId: "pilot-sr-1",
      teamId: "team-personal",
      target: "agent-pm",
      path: ["agent-pm"],
      sourceRefs: ["REL-101"],
      action: "review",
      kind: "model",
      inputVersion: "v1",
      deadline: 50_000,
      stopEpoch: 0,
    };
    const gate: Gate = {
      area,
      authorized: true,
      approvalValid: true,
      now: 1000,
      inputVersion: "v1",
      maxCost: 10,
      limits: [
        { scope: "installation", period: "month", calls: 5, cost: 100 },
        { scope: "root:pilot-root-1", period: "lifetime", calls: 5, cost: 100 },
      ],
    };

    let ledger = advanceRun(initialLedger(), { type: "enqueue", job }, gate);
    ledger = advanceRun(ledger, { type: "start", callId: "pilot-call-1" }, { ...gate, now: 1100 });
    ledger = advanceRun(ledger, { type: "stop" }, { ...gate, now: 1200 });
    expect(ledger.safety.stopped).toBe(true);

    // Late response after stop fails cleanly without committing output
    ledger = advanceRun(
      ledger,
      {
        type: "finish",
        callId: "pilot-call-1",
        cost: 2,
        result: { conclusion: "Late", uncertainty: "none", nextAction: "none", sourceIds: ["REL-101"] },
      },
      { ...gate, now: 1300 }
    );
    expect(ledger.jobs.find((j) => j.callId === "pilot-call-1")?.phase).toBe("failed");
    expect(ledger.jobs.find((j) => j.callId === "pilot-call-1")?.result).toBeUndefined();

    ledger = advanceRun(ledger, { type: "resume" }, { ...gate, now: 1400 });
    expect(ledger.safety.stopped).toBe(false);
    expect(() =>
      advanceRun(ledger, { type: "enqueue", job: { ...job, callId: "pilot-call-stale" } }, { ...gate, now: 1450 })
    ).toThrow();

    const freshJob: Job = {
      ...job,
      callId: "pilot-call-2",
      runId: "pilot-run-2",
      taskId: "pilot-root-2",
      rootTaskId: "pilot-root-2",
      stopEpoch: ledger.safety.stopEpoch,
    };
    const gate2: Gate = {
      ...gate,
      now: 1500,
      limits: [
        { scope: "installation", period: "month", calls: 5, cost: 100 },
        { scope: "root:pilot-root-2", period: "lifetime", calls: 5, cost: 100 },
      ],
    };
    expect(admitted(ledger, freshJob, 1500, area)).toBe(true);
    ledger = advanceRun(ledger, { type: "enqueue", job: freshJob }, gate2);
    expect(ledger.jobs.find((j) => j.callId === "pilot-call-2")?.phase).toBe("queued");
  });
});
