import { describe, expect, it, vi } from "vitest";
import {
  executeAction,
  hashPayload,
  reconcileAction,
  type ActionDeps,
  type ActionDraft,
  type ApprovalVerifier,
  type CallerContext,
  type Clock,
  type DispatchMarker,
  type DispatchRecord,
  type IdempotencyRecord,
  type JiraUserGateway,
  type PolicyDecider,
  type SafetyGate,
} from "../src/domain/actions";
import { computeChangeHash, type ApprovalRecord } from "../src/domain/approvals";
import { initialBudget, reserveCall, settleCall, type BudgetLimit, type BudgetState } from "../src/domain/budget";
import { advanceRun, admitted, initialLedger, type Gate, type Job } from "../src/domain/runs";
import { liveApprovals } from "../src/forge/action-policy";
import type { RevisionStore } from "../src/forge/storage";

vi.mock("@forge/api", () => ({ default: {} }));
vi.mock("../src/forge/conversation-evidence", () => ({
  conversationEvidence: async (...args: unknown[]) => {
    const serialized = JSON.stringify(args);
    return serialized.includes("m-changed")
      ? { sourceId: "message:m-changed", revision: "v-new" }
      : { sourceId: "message:m-orig", revision: "v-orig" };
  },
}));
vi.mock("../src/forge/hosts/jira-write-forge", () => ({
  forgeTargetVersion: async () => "rev-1",
}));

function createActionEnv(options: {
  sourceVersion?: string;
  throwOnWrite?: boolean;
  markerVisibleOnRead?: boolean;
} = {}) {
  const rows = new Map<string, { version: number; record: DispatchRecord | IdempotencyRecord }>();
  const writes: Array<{ body: string; marker: DispatchMarker; accountId: string }> = [];
  let currentSourceVersion = options.sourceVersion ?? "7";
  const now = Date.parse("2026-12-21T14:00:00.000Z");

  const store: ActionDeps["store"] = {
    async read(key: string) {
      const row = rows.get(key);
      return row ? { version: row.version, record: structuredClone(row.record) } : null;
    },
    async write(key: string, expectedVersion: number, record: DispatchRecord | IdempotencyRecord) {
      const existing = rows.get(key);
      const currentVersion = existing?.version ?? 0;
      if (currentVersion !== expectedVersion) return false;
      rows.set(key, { version: currentVersion + 1, record: structuredClone(record) });
      return true;
    },
    async byDispatchId(dispatchId: string) {
      for (const { record } of rows.values()) {
        if ("dispatchId" in record && record.dispatchId === dispatchId) {
          return structuredClone(record);
        }
      }
      return null;
    },
  };

  const jira: JiraUserGateway = {
    asUser(user) {
      return {
        accountId: user.accountId,
        async readTarget(target) {
          return {
            target,
            exists: true,
            version: currentSourceVersion,
          };
        },
        async hasPermission() {
          return true;
        },
        async write(payload, marker) {
          const body = payload.kind === "comment" ? payload.body : payload.kind;
          if (options.throwOnWrite) {
            if (options.markerVisibleOnRead) {
              writes.push({ body, marker, accountId: user.accountId });
            }
            throw new Error("NETWORK_RESPONSE_LOST");
          }
          writes.push({ body, marker, accountId: user.accountId });
          return { status: "succeeded", resultId: `cmt-${writes.length}` };
        },
        async findDispatch(_target, dispatchId) {
          const idx = writes.findIndex((w) => w.marker.dispatchId === dispatchId);
          if (idx === -1) return { found: false };
          return { found: true, resultId: `cmt-${idx + 1}` };
        },
      };
    },
  };

  const granted = new Set<string>();
  const approvals: ApprovalVerifier = {
    async verify(input) {
      const ok = granted.has(`${input.actionId}:${input.draftVersion}:${input.payloadHash}`);
      return ok ? { valid: true, approvalId: "apr-1" } : { valid: false, reason: "missing" };
    },
  };
  const policy: PolicyDecider = {
    async decide() {
      return "require_approval";
    },
  };
  const safety: SafetyGate = {
    async admit() {
      return { ok: true };
    },
  };
  const clock: Clock = { now: () => new Date(now).toISOString() };

  const deps: ActionDeps = { jira, store, approvals, policy, safety, clock };

  return {
    deps,
    writes,
    grant: (draft: ActionDraft) => granted.add(`${draft.actionId}:${draft.draftVersion}:${draft.payloadHash}`),
    setSourceVersion: (v: string) => {
      currentSourceVersion = v;
    },
  };
}

describe("finish-local execution behavior regression suite", () => {
  it("invalidates pending approvals when leadership changes or evidence revision changes", async () => {
    const caller = {
      installationId: "inst-rel",
      accountId: "user-mina",
      cloudId: "cloud-rel",
      moduleKey: "docket-project",
      projectId: "10420",
    };
    const scope = { area: "project" as const, installationId: "inst-rel", projectId: "10420" };

    const makeAccess = (leaderChangedAt: string, leaderSuspended = false) => {
      const store = {
        read: async () => ({
          version: 2,
          value: {
            version: 2,
            rooms: [{ id: "room-rel", deploymentId: "dep-rel" }],
            deployments: [
              {
                deploymentId: "dep-rel",
                status: "Active",
                leaderMode: "ai_leader",
                leaderAgentId: "agent-lead",
                leaderSuspended,
                leaderChangedAt,
              },
            ],
          },
        }),
      } as unknown as RevisionStore;
      return liveApprovals(store, caller).access(caller, scope);
    };

    const baseRecord: ApprovalRecord = {
      id: "apr-rel-1",
      version: 1,
      revision: 1,
      installationId: "inst-rel",
      visibility: "team",
      status: "approved",
      action: "save_memory",
      requesterId: "user-mina",
      executor: { kind: "user", userId: "user-mina" },
      initiatedBy: "user",
      reason: "Preserve release checklist preference",
      risk: "low",
      costEstimate: null,
      target: { projectId: "10420", sourceVersion: "rev-1" },
      before: {},
      after: { text: "Keep release checklist" },
      changeHash: computeChangeHash({
        action: "save_memory",
        target: { projectId: "10420" },
        sourceVersion: "rev-1",
        before: {},
        after: { text: "Keep release checklist" },
      }),
      evidence: [{ sourceId: "message:m-orig", revision: "v-orig" }],
      links: { conversationId: "room-rel", taskId: null },
      requirements: [],
      approvals: [],
      policyVersion: "v1",
      ttlMs: 99_000,
      createKey: "create-rel-1",
      createSignature: "sig-rel-1",
      claim: null,
      history: [{ at: 1005, actorId: "user-mina", kind: "approved", revision: 1 }],
      createdAt: 1000,
      expiresAt: 100_000,
    };

    // Valid when leadership changed before request creation and evidence revision matches
    const validAccess = makeAccess(new Date(900).toISOString());
    expect(await validAccess.revalidate!(baseRecord, "write")).toBe(true);

    // Invalidated after leadership change at or after request creation
    const changedLeaderAccess = makeAccess(new Date(1002).toISOString());
    expect(await changedLeaderAccess.revalidate!(baseRecord, "write")).toBe(false);

    // Invalidated when leader is suspended
    const suspendedLeaderAccess = makeAccess(new Date(900).toISOString(), true);
    expect(await suspendedLeaderAccess.revalidate!(baseRecord, "write")).toBe(false);

    // Invalidated when evidence revision changes
    const changedEvidenceRecord: ApprovalRecord = {
      ...baseRecord,
      evidence: [{ sourceId: "message:m-changed", revision: "v-orig" }],
    };
    expect(await validAccess.revalidate!(changedEvidenceRecord, "write")).toBe(false);

    // Invalidated when target sourceVersion changes
    const changedTargetRecord: ApprovalRecord = {
      ...baseRecord,
      target: { projectId: "10420", sourceVersion: "rev-stale" },
    };
    expect(await validAccess.revalidate!(changedTargetRecord, "write")).toBe(false);
  });

  it("blocks execution on request revision changes and deduplicates duplicate confirmation", async () => {
    const env = createActionEnv({ sourceVersion: "7" });
    const payload: ActionDraft["payload"] = { kind: "comment", issueId: "REL-101", body: "Please confirm final approval." };
    const draft: ActionDraft = {
      actionId: "act-rel-101",
      installationId: "inst-rel",
      ownerAccountId: "user-mina",
      draftVersion: 1,
      payload,
      payloadHash: hashPayload(payload),
      sourceVersion: "7",
      proposedBy: "user",
    };
    env.grant(draft);

    const caller: CallerContext = { actor: "user", installationId: "inst-rel", accountId: "user-mina" };
    const confirmation = {
      confirmed: true,
      payloadHash: draft.payloadHash,
      draftVersion: draft.draftVersion,
      idempotencyKey: "idem-dup-1",
    };

    // Request revision changes before confirmation -> rejected without writing
    env.setSourceVersion("8");
    const staleRes = await executeAction({ caller, draft, confirmation }, env.deps);
    expect(staleRes.ok).toBe(false);
    expect(env.writes).toHaveLength(0);

    // Restore matching revision -> first confirmation succeeds once
    env.setSourceVersion("7");
    const first = await executeAction({ caller, draft, confirmation }, env.deps);
    expect(first.ok).toBe(true);
    expect(env.writes).toHaveLength(1);

    // Duplicate confirmation with same idempotency key does NOT write a second time
    const duplicate = await executeAction({ caller, draft, confirmation }, env.deps);
    expect(duplicate.ok).toBe(true);
    expect(env.writes).toHaveLength(1);
  });

  it("holds unknown outcomes on response loss and reconciles without duplicate write on retry", async () => {
    const env = createActionEnv({ sourceVersion: "7", throwOnWrite: true, markerVisibleOnRead: true });
    const payload: ActionDraft["payload"] = { kind: "comment", issueId: "REL-101", body: "Confirm rollback check." };
    const draft: ActionDraft = {
      actionId: "act-rel-unknown",
      installationId: "inst-rel",
      ownerAccountId: "user-mina",
      draftVersion: 1,
      payload,
      payloadHash: hashPayload(payload),
      sourceVersion: "7",
      proposedBy: "user",
    };
    env.grant(draft);

    const caller: CallerContext = { actor: "user", installationId: "inst-rel", accountId: "user-mina" };
    const confirmation = {
      confirmed: true,
      payloadHash: draft.payloadHash,
      draftVersion: draft.draftVersion,
      idempotencyKey: "idem-loss-1",
    };

    const lost = await executeAction({ caller, draft, confirmation }, env.deps);
    expect(lost.ok).toBe(false);
    if (!lost.ok) {
      expect(lost.code).toBe("WRITE_UNKNOWN");
    }
    expect(env.writes).toHaveLength(1);

    // Blind retry with same draft must NOT post a duplicate write while unknown
    const retryBeforeReconcile = await executeAction({ caller, draft, confirmation }, env.deps);
    expect(env.writes).toHaveLength(1);
    expect(retryBeforeReconcile.ok).toBe(false);
    if (!retryBeforeReconcile.ok) {
      expect(retryBeforeReconcile.code).toBe("WRITE_UNKNOWN");
    }

    // Reconcile discovers the dispatch marker in Jira and transitions to succeeded without re-posting
    const reconciled = await reconcileAction(
      { caller, actionId: draft.actionId, draftVersion: draft.draftVersion },
      env.deps
    );
    expect(reconciled.ok).toBe(true);
    if (reconciled.ok) {
      expect(reconciled.data.status).toBe("succeeded");
    }
    expect(env.writes).toHaveLength(1);
  });

  it("enforces Emergency Stop, drops late responses, and allows new grants after old work is stopped", () => {
    const area = { kind: "personal" as const, installationId: "inst-rel", ownerAccountId: "user-mina" };
    const oldJob: Job = {
      callId: "call-old-1",
      runId: "run-1",
      taskId: "root-1",
      rootTaskId: "root-1",
      agentRunId: "ar-1",
      skillRunId: "sr-1",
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
      now: 1_000,
      inputVersion: "v1",
      maxCost: 10,
      limits: [
        { scope: "installation", period: "month", calls: 5, cost: 100 },
        { scope: "root:root-1", period: "lifetime", calls: 5, cost: 100 },
      ],
    };

    let ledger = advanceRun(initialLedger(), { type: "enqueue", job: oldJob }, gate);
    ledger = advanceRun(ledger, { type: "start", callId: "call-old-1" }, { ...gate, now: 1_100 });

    // Trigger Emergency Stop (sets safety.stopped and increments stopEpoch)
    ledger = advanceRun(ledger, { type: "stop" }, { ...gate, now: 1_200 });
    expect(ledger.safety.stopped).toBe(true);
    expect(ledger.safety.stopEpoch).toBeGreaterThan(oldJob.stopEpoch);

    // Late response arriving after Emergency Stop settles cost but drops output and never completes
    ledger = advanceRun(
      ledger,
      {
        type: "finish",
        callId: "call-old-1",
        cost: 2,
        result: {
          conclusion: "Late conclusion",
          uncertainty: "none",
          nextAction: "none",
          sourceIds: ["REL-101"],
        },
      },
      { ...gate, now: 1_300 }
    );
    const lateJob = ledger.jobs.find((j) => j.callId === "call-old-1");
    expect(lateJob?.phase).toBe("failed");
    expect(lateJob?.result).toBeUndefined();

    // Resume clears stop flag, old work stays fenced by stopEpoch, new work with new stopEpoch & grant is admitted
    ledger = advanceRun(ledger, { type: "resume" }, { ...gate, now: 1_400 });
    expect(ledger.safety.stopped).toBe(false);
    expect(() =>
      advanceRun(ledger, { type: "enqueue", job: { ...oldJob, callId: "call-old-retry" } }, { ...gate, now: 1_450 })
    ).toThrow();

    const newJob: Job = {
      ...oldJob,
      callId: "call-new-2",
      runId: "run-2",
      taskId: "root-2",
      rootTaskId: "root-2",
      stopEpoch: ledger.safety.stopEpoch,
    };
    const gate2: Gate = {
      ...gate,
      now: 1_500,
      limits: [
        { scope: "installation", period: "month", calls: 5, cost: 100 },
        { scope: "root:root-2", period: "lifetime", calls: 5, cost: 100 },
      ],
    };
    expect(admitted(ledger, newJob, 1_500, area)).toBe(true);
    ledger = advanceRun(ledger, { type: "enqueue", job: newJob }, gate2);
    ledger = advanceRun(ledger, { type: "start", callId: "call-new-2" }, { ...gate2, now: 1_600 });
    expect(ledger.jobs.find((j) => j.callId === "call-new-2")?.phase).toBe("running");
  });

  it("allows at most one reservation when multiple requests compete for a single remaining budget unit", () => {
    const limits: BudgetLimit[] = [
      { scope: "installation", period: "day", calls: 1, cost: 10 },
      { scope: "root:REL-101", period: "lifetime", calls: 1, cost: 10 },
    ];
    let state: BudgetState = initialBudget();
    const now = Date.parse("2026-12-21T14:00:00.000Z");

    const outcomes: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const res = reserveCall(state, {
        rootTaskId: "REL-101",
        callId: `concurrent-call-${i}`,
        now,
        maxCost: 10,
        limits,
      });
      outcomes.push(res.ok);
      if (res.ok) state = res.state;
    }

    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(outcomes.filter((v) => !v)).toHaveLength(4);

    // Settling with null (unknown billing outcome) holds the reservation and blocks additional calls
    const unknownSettle = settleCall(state, "concurrent-call-0", null, now + 500);
    expect(unknownSettle.ok).toBe(true);
    if (unknownSettle.ok) state = unknownSettle.state;

    const afterUnknown = reserveCall(state, {
      rootTaskId: "REL-101",
      callId: "concurrent-call-after-unknown",
      now: now + 1000,
      maxCost: 1,
      limits,
    });
    expect(afterUnknown.ok).toBe(false);
  });
});
