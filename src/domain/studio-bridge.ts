import { parseIdentity, notAvailable } from "./access.js";
import {
  reserveCall,
  settleCall,
  type BudgetLimit,
  type BudgetState
} from "./budget.js";
import { checkExecution, type SafetyState } from "./safety.js";
import { RevisionStore, type Scope as StorageScope } from "../forge/storage.js";
import type { LibraryScope, StoredDefinition } from "./library/types.js";
import type { PlaygroundBudgetPort } from "./playground/types.js";
import type { ActionPolicyLevel } from "./routing/types.js";
import type { SkillExecutionContext, SkillStepBlock, StoredSkillDefinition } from "./skills/types.js";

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
