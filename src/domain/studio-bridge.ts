import { parseIdentity, notAvailable } from "./access.js";
import {
  reserveCall,
  settleCall,
  type BudgetLimit,
  type BudgetState
} from "./budget.js";
import { checkExecution, type SafetyState } from "./safety.js";
import { advanceRun, type Gate, type Job, type Ledger } from "./runs.js";
import { sendMessage, type MessengerContext, type Room } from "./messenger.js";
import { RevisionStore, type Scope as StorageScope } from "../forge/storage.js";
import type { ProjectReviewService } from "../forge/project/surfaces.js";
import type { LibraryScope, StoredDefinition } from "./library/types.js";
import type { PlaygroundBudgetPort } from "./playground/types.js";
import type { ActionPolicyLevel, RoutableMember, TaskRoutingInput } from "./routing/types.js";
import { routeTask } from "./routing/router.js";
import type { SkillExecutionContext, SkillStepBlock, StoredSkillDefinition } from "./skills/types.js";
import { extractSkillFromCompletedTask, validateSkill, type ExtractedSkillDraft } from "./skills/validator.js";
import { exportCoachReport, type CoachReport } from "./coach/index.js";
import { buildOverview, type OverviewViewModel, type WorkspacePreferences } from "./overview/index.js";

/**
 * Derives a trusted Track C LibraryScope strictly from Track A's server-verified Forge identity.
 * Rejects malformed or spoofed installation/site context using Track A's NOT_AVAILABLE contract.
 */
export function verifyCallerScope(
  forgeContext: unknown,
  target:
    | { readonly scopeType: "personal" }
    | { readonly scopeType: "shared"; readonly projectId: string; readonly isProjectMember: boolean }
):
  | { readonly ok: true; readonly scope: LibraryScope; readonly accountId: string; readonly cloudId: string }
  | { readonly ok: false; readonly error: typeof notAvailable } {
  const identity = parseIdentity(forgeContext);
  if (!identity) {
    return { ok: false, error: notAvailable };
  }

  if (target.scopeType === "personal") {
    return {
      ok: true,
      accountId: identity.accountId,
      cloudId: identity.cloudId,
      scope: {
        installationId: identity.installationId,
        scopeType: "personal",
        ownerAccountId: identity.accountId
      }
    };
  }

  if (!target.isProjectMember || !target.projectId.trim()) {
    return { ok: false, error: notAvailable };
  }

  return {
    ok: true,
    accountId: identity.accountId,
    cloudId: identity.cloudId,
    scope: {
      installationId: identity.installationId,
      scopeType: "shared",
      projectId: target.projectId.trim()
    }
  };
}

function toStorageScope(scope: LibraryScope): StorageScope {
  if (scope.scopeType === "personal") {
    return { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId };
  }
  return { installationId: scope.installationId, area: "project", projectId: scope.projectId };
}

export interface LibrarySnapshotPayload {
  readonly definitions: readonly StoredDefinition[];
}

const STUDIO_LIBRARY_RESOURCE = "studio:definitions";

/**
 * Persists a Track C Library snapshot using Track A's RevisionStore (CAS + idempotency journal).
 */
export async function persistLibrarySnapshot(
  store: RevisionStore,
  scope: LibraryScope,
  input: {
    readonly commandId: string;
    readonly actor: string;
    readonly expectedVersion: number;
    readonly definitions: readonly StoredDefinition[];
  }
): Promise<{ readonly version: number; readonly definitions: readonly StoredDefinition[] }> {
  const rev = await store.commit<LibrarySnapshotPayload>(
    toStorageScope(scope),
    STUDIO_LIBRARY_RESOURCE,
    input.expectedVersion,
    {
      commandId: input.commandId,
      actor: input.actor,
      action: "studio.definitions.save",
      value: { definitions: [...input.definitions] }
    }
  );
  return { version: rev.version, definitions: rev.value.definitions };
}

export async function loadLibrarySnapshot(
  store: RevisionStore,
  scope: LibraryScope
): Promise<{ readonly version: number; readonly definitions: readonly StoredDefinition[] } | null> {
  const rev = await store.read<LibrarySnapshotPayload>(
    toStorageScope(scope),
    STUDIO_LIBRARY_RESOURCE
  );
  if (!rev) {
    return null;
  }
  return { version: rev.version, definitions: rev.value.definitions };
}

/**
 * Adapts Track A's authoritative P17 BudgetState ledger to Track C's PlaygroundBudgetPort.
 */
export function createTrackABudgetPort(
  ledger: { state: BudgetState },
  options: {
    readonly rootTaskId: string;
    readonly limits: readonly BudgetLimit[];
    readonly now?: () => number;
  }
): PlaygroundBudgetPort {
  const nowFn = options.now ?? (() => Date.now());
  let seq = 0;

  return {
    reserve(estimatedCents: number) {
      seq += 1;
      const callId = `${options.rootTaskId}:playground:${seq}`;
      const res = reserveCall(ledger.state, {
        rootTaskId: options.rootTaskId,
        callId,
        now: nowFn(),
        limits: [...options.limits],
        maxCost: Math.max(0, Math.round(estimatedCents))
      });
      if (!res.ok) {
        return { ok: false, code: "BUDGET_HELD" };
      }
      ledger.state = res.state;
      return { ok: true, reservationId: callId, reservedCents: Math.max(0, Math.round(estimatedCents)) };
    },
    settle(reservationId: string, actualCents: number) {
      const settled = settleCall(ledger.state, reservationId, Math.max(0, Math.round(actualCents)));
      if (settled.ok) {
        ledger.state = settled.state;
      }
      return { reservationId, actualCents: Math.max(0, Math.round(actualCents)) };
    }
  };
}

/**
 * Adapts Track A's P16 SafetyState and P17 BudgetState ledgers to Track C's SkillExecutionContext.
 */
export function createTrackASafetySkillContext(options: {
  readonly safetyLedger: { state: SafetyState };
  readonly budgetLedger: { state: BudgetState };
  readonly rootTaskId: string;
  readonly deadline: number;
  readonly limits: readonly BudgetLimit[];
  readonly now?: () => number;
  readonly resolveSkill?: (skillId: string) => StoredSkillDefinition | undefined;
  readonly checkStepPermission: (step: SkillStepBlock) => ActionPolicyLevel;
}): SkillExecutionContext {
  const nowFn = options.now ?? (() => Date.now());
  let stepSeq = 0;

  return {
    resolveSkill: options.resolveSkill,
    checkStepPermission: options.checkStepPermission,
    isStopped: () => options.safetyLedger.state.stopped,
    consumeBudget(rootTaskId: string, stepId: string, estimatedCents: number) {
      stepSeq += 1;
      const callId = `${rootTaskId}:skill:${stepId}:${stepSeq}`;
      const now = nowFn();

      const safety = checkExecution(options.safetyLedger.state, {
        rootTaskId,
        callId,
        action: `skill.step.${stepId}`,
        target: stepId,
        inputVersion: "v1",
        path: [rootTaskId, stepId],
        checkpoint: "enqueue",
        now,
        deadline: options.deadline,
        stopEpoch: options.safetyLedger.state.stopEpoch,
        authorized: true,
        approvalValid: true,
        kind: "tool"
      });
      if (!safety.ok) {
        return { ok: false, code: "BUDGET_HELD" };
      }
      options.safetyLedger.state = safety.state;

      const budget = reserveCall(options.budgetLedger.state, {
        rootTaskId,
        callId,
        now,
        limits: [...options.limits],
        maxCost: Math.max(0, Math.round(estimatedCents))
      });
      if (!budget.ok) {
        return { ok: false, code: "BUDGET_HELD" };
      }
      options.budgetLedger.state = budget.state;
      const settled = settleCall(options.budgetLedger.state, callId, Math.max(0, Math.round(estimatedCents)));
      if (settled.ok) {
        options.budgetLedger.state = settled.state;
      }
      return { ok: true };
    }
  };
}

/**
 * End-to-end Track C -> Track A run-engine dispatcher:
 * 1. Routes the task inside the deployed team using Track C routeTask (blocking cross-team delegation)
 * 2. Validates the target Active skill via Track C validateSkill
 * 3. Enqueues a schema-validated Job into Track A's advanceRun ledger
 */
export function dispatchRoutedSkillToRunEngine(
  ledger: Ledger,
  input: {
    readonly routing: TaskRoutingInput;
    readonly members: readonly RoutableMember[];
    readonly skill: StoredSkillDefinition;
    readonly rootTaskId: string;
    readonly runId: string;
    readonly callId: string;
    readonly sourceRefs: readonly string[];
    readonly deadline: number;
    readonly gate: Gate;
  }
): { readonly ok: true; readonly ledger: Ledger; readonly assigneeId: string; readonly job: Job } | {
  readonly ok: false;
  readonly code: string;
  readonly reason: string;
} {
  const routed = routeTask(input.routing, input.members);
  if (routed.outcome !== "assigned" || !routed.assigneeId) {
    return {
      ok: false,
      code: routed.code ?? routed.outcome.toUpperCase(),
      reason: routed.reason ?? "Unable to route task to an eligible team member."
    };
  }

  if (input.skill.status !== "Active") {
    return {
      ok: false,
      code: "SKILL_NOT_ACTIVE",
      reason: `Skill '${input.skill.skillId}' is '${input.skill.status}' and cannot be dispatched.`
    };
  }

  const check = validateSkill(input.skill);
  if (!check.ok) {
    return {
      ok: false,
      code: check.code ?? "INVALID_INPUT",
      reason: check.message ?? "Skill failed validation."
    };
  }

  const job: Job = {
    rootTaskId: input.rootTaskId,
    taskId: input.routing.taskId,
    runId: input.runId,
    agentRunId: `${input.runId}:${routed.assigneeId}`,
    skillRunId: `${input.runId}:${input.skill.skillId}:v${input.skill.version}`,
    teamId: input.routing.teamDeploymentId,
    callId: input.callId,
    action: `skill:${input.skill.skillId}`,
    target: routed.assigneeId,
    inputVersion: input.gate.inputVersion,
    path: [input.rootTaskId, routed.assigneeId],
    sourceRefs: [...input.sourceRefs],
    deadline: input.deadline,
    stopEpoch: ledger.safety.stopEpoch,
    kind: "tool"
  };

  const nextLedger = advanceRun(ledger, { type: "enqueue", job }, input.gate);
  return {
    ok: true,
    ledger: nextLedger,
    assigneeId: routed.assigneeId,
    job
  };
}

/**
 * Extracts a parameterized inactive Skill Draft directly from a Track A Messenger room message
 * ("Save as skill" flow, Phase 06 Step 0 <-> Phase 05 Step 0).
 */
export function extractSkillFromMessengerRoom(
  room: Room,
  messageId: string,
  metadata: {
    readonly title: string;
    readonly projectKey?: string;
    readonly dateRange?: string;
    readonly ownerName?: string;
  }
): ExtractedSkillDraft | null {
  const msg = room.messages.find((m) => m.id === messageId);
  if (!msg) return null;
  return extractSkillFromCompletedTask({
    taskId: `${room.id}:${msg.id}`,
    title: metadata.title,
    projectKey: metadata.projectKey,
    dateRange: metadata.dateRange,
    ownerName: metadata.ownerName,
    steps: [
      { type: "Retrieve", label: msg.text },
      { type: "Generate", label: `Summarize outcome for ${metadata.projectKey ?? "project"}` }
    ]
  });
}

/**
 * Delivers a consented Work Coach report into the owner's personal Messenger DM room ONLY.
 * Strictly blocks delivery into shared/project rooms so manager auto-sharing cannot happen.
 */
export function deliverCoachReportToMessenger(
  room: Room,
  ctx: MessengerContext,
  report: CoachReport
): { readonly ok: true; readonly room: Room } | { readonly ok: false; readonly code: "PERSONAL_DM_ONLY" } {
  if (room.kind !== "dm") {
    return { ok: false, code: "PERSONAL_DM_ONLY" };
  }
  const markdown = exportCoachReport(report, "markdown");
  const updated = sendMessage(room, ctx, { text: markdown });
  return { ok: true, room: updated };
}

/**
 * Feeds Track B's access-filtered ProjectReviewService (Waiting On, Needs Review, Activity)
 * directly into Track C's Project AI Team Overview (Phase 06 Step 6 <-> Phase 02 Step 2).
 */
export async function buildProjectOverviewFromReviewService(
  viewerAccountId: string,
  scope: Extract<LibraryScope, { scopeType: "shared" }>,
  preferences: WorkspacePreferences,
  reviewService: ProjectReviewService
): Promise<OverviewViewModel> {
  const [waitingGroups, reviewInbox, activityPage, visible] = await Promise.all([
    reviewService.waitingOn(viewerAccountId, "team"),
    reviewService.needsReview(viewerAccountId),
    reviewService.activity(viewerAccountId),
    reviewService.visibleIssueIds(viewerAccountId)
  ]);

  // Show Jira issue keys, not internal ids. Every row here is already filtered to issues the viewer can read.
  const shownKeys = new Set<string>();
  const key = (row: { issueId: string; issueKey?: string }): string => {
    if (!row.issueKey || !visible.has(row.issueId)) return row.issueId;
    shownKeys.add(row.issueKey);
    return row.issueKey;
  };

  const waitingItems = waitingGroups.flatMap((group) =>
    group.requests.map((entry) => ({
      requestId: entry.id,
      issueKey: key(entry),
      title: entry.deliverable,
      route: `/project/${scope.projectId}/waiting/${entry.id}`
    }))
  );

  const riskItems = reviewInbox.requests.map((req) => ({
    riskId: req.id,
    issueKey: key(req),
    title: req.deliverable,
    severity: "Needs review"
  }));

  const activityItems = activityPage.items.map((row) => ({
    activityId: row.id,
    issueKey: key(row),
    ...(row.deliverable ? { title: row.deliverable } : {}),
    change: row.change.replaceAll("_", " ")
  }));

  return buildOverview(
    { accountId: viewerAccountId, hasResourceAccess: id => visible.has(id) || shownKeys.has(id) },
    scope,
    preferences,
    {
      waitingOn: waitingItems,
      risks: riskItems,
      reports: reviewInbox.reports.filter(r=>visible.has(r.issueId)).map(r=>({reportId:r.id,title:"Open report"})),
      activities: activityItems,
      projectCoverage: {
        totalAccessible: visible.size,
        analyzedCount: visible.size,
        staleCount: 0
      }
    }
  );
}
