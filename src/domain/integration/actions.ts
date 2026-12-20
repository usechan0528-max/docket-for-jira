/**
 * Adapters from the Jira action executor's ports (src/domain/actions) to the policy, approval
 * and safety-center lanes. Every adapter fails closed: an unresolvable target, an unknown
 * approval or an unreadable control state never lets a write through.
 */
import { dispatchKey } from "../actions/index.js";
import type {
  ActionDraft, ActionKind as JiraActionKind, ApprovalCheck, ApprovalVerifier, PolicyDecider, SafetyGate, TargetRef
} from "../actions/index.js";
import { claimApprovedAction, computeChangeHash, effectiveStatus } from "../approvals/index.js";
import type { ApprovalPorts, ApprovalRecord } from "../approvals/index.js";
import { evaluate } from "../approvals/checks.js";
import type { ActionKind as PolicyActionKind } from "../policy/index.js";
import { emergencyActive, stopCheck } from "../safety-center/index.js";
import type { Area, ControlStore } from "../safety-center/index.js";
import { conversionActionId } from "../conversion/index.js";

/** Project and issue key of an action target, resolved on the server (never from the client). */
export interface ResolvedTarget {
  projectId: string;
  issueKey?: string;
}

export interface ActionTargetResolver {
  /** Null when the target is unknown in this installation; adapters then refuse. */
  resolve(installationId: string, target: TargetRef): Promise<ResolvedTarget | null>;
}

const KINDS: Readonly<Record<JiraActionKind, PolicyActionKind>> = {
  comment: "post_comment",
  create_issue: "create_issue",
  assignee: "change_assignee",
  priority: "change_priority",
  due_date: "change_due",
  transition: "transition"
};

const CONVERSION_PREFIX = conversionActionId("");

/** Policy action for an executor action. Issue creation from a private task is the user-only conversion action. */
export function policyActionKind(kind: JiraActionKind, actionId: string): PolicyActionKind {
  if (kind === "create_issue" && actionId.startsWith(CONVERSION_PREFIX)) return "convert_private_task";
  return KINDS[kind];
}

const plain = (t: ResolvedTarget): ResolvedTarget =>
  t.issueKey === undefined ? { projectId: t.projectId } : { projectId: t.projectId, issueKey: t.issueKey };

/**
 * PolicyDecider over decideAction, evaluated exactly as the approval inbox evaluates it
 * (same policy loader, same live Jira permission). A requirement whose only approver is the
 * confirming user is met by the executor's own confirmation of the latest draft, so it maps
 * to "automatic"; any other approver maps to "require_approval".
 */
export function createPolicyDecider(
  deps: Pick<ApprovalPorts, "policy" | "permissions" | "clock"> & { resolver: ActionTargetResolver }
): PolicyDecider {
  return {
    async decide(input) {
      const target = await deps.resolver.resolve(input.installationId, input.target);
      if (!target) return "disabled";
      const decision = await evaluate(deps, {
        installationId: input.installationId,
        executor: { kind: "user", userId: input.accountId },
        initiatedBy: "user",
        action: policyActionKind(input.kind, input.actionId),
        target: plain(target),
        now: deps.clock.now()
      });
      if (decision.outcome === "deny") return "disabled";
      if (decision.outcome === "allow") return "automatic";
      const others = decision.requirements.some(r => r.approvers.some(a => a !== input.accountId));
      return others ? "require_approval" : "automatic";
    }
  };
}

/** Field inside an approval request's `after` that binds it to one action draft. */
export const ACTION_BINDING_FIELD = "docketAction";

export interface ActionBinding {
  actionId: string;
  draftVersion: number;
  payloadHash: string;
}

/**
 * The `after` content for an approval request about an action draft. The binding is part of
 * the approval's change hash, so an approval verifies only for this action, draft version and
 * payload hash.
 */
export function actionApprovalAfter(
  draft: Pick<ActionDraft, "actionId" | "draftVersion" | "payloadHash">, display: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const binding: ActionBinding = { actionId: draft.actionId, draftVersion: draft.draftVersion, payloadHash: draft.payloadHash };
  return { ...display, [ACTION_BINDING_FIELD]: binding };
}

function bindingOf(record: ApprovalRecord): ActionBinding | null {
  const raw = record.after[ACTION_BINDING_FIELD] as Partial<ActionBinding> | undefined;
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.actionId !== "string" || typeof raw.payloadHash !== "string" || !Number.isSafeInteger(raw.draftVersion)) {
    return null;
  }
  return raw as ActionBinding;
}

const CLAIM_REASONS: Readonly<Record<string, Extract<ApprovalCheck, { valid: false }>["reason"]>> = {
  NOT_AVAILABLE: "missing",
  NOT_APPROVED: "missing",
  APPROVAL_EXPIRED: "expired",
  HASH_MISMATCH: "hash_mismatch",
  INTEGRITY_ERROR: "hash_mismatch",
  TARGET_CHANGED: "superseded"
};

const STATUS_REASONS: Readonly<Record<string, Extract<ApprovalCheck, { valid: false }>["reason"]>> = {
  expired: "expired",
  rejected: "rejected",
  superseded: "superseded",
  cancelled: "superseded"
};

const refuse = (reason: Extract<ApprovalCheck, { valid: false }>["reason"]): ApprovalCheck => ({ valid: false, reason });

/**
 * ApprovalVerifier over the approval inbox. The executor's payload hash is not the approval's
 * change hash: the adapter recomputes the change hash from the action kind, the resolved
 * target, the live target version and the approved content with this draft's binding, then
 * claims the approval with the dispatch key. One approval therefore authorises exactly one
 * dispatch (action + draft version); a retry of that same dispatch replays the claim.
 */
export function createApprovalVerifier(deps: ApprovalPorts & { resolver: ActionTargetResolver }): ApprovalVerifier {
  return {
    async verify(input) {
      const now = Date.parse(input.at);
      if (!Number.isFinite(now)) return refuse("missing");
      const target = await deps.resolver.resolve(input.installationId, input.target);
      if (!target) return refuse("missing");

      const bound = (await deps.store.list(input.installationId)).filter(r => {
        const binding = bindingOf(r);
        return r.installationId === input.installationId && binding !== null &&
          binding.actionId === input.actionId && binding.draftVersion === input.draftVersion;
      });
      const record = bound.find(r => r.status === "approved") ?? [...bound].sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!record) return refuse("missing");
      const status = effectiveStatus(record, now);
      if (status !== "approved") return refuse(STATUS_REASONS[status] ?? "missing");

      const live = await deps.targets.currentVersion(plain(target));
      if (live === null) return refuse("missing");
      if (live !== record.target.sourceVersion) return refuse("superseded");

      const binding: ActionBinding = { actionId: input.actionId, draftVersion: input.draftVersion, payloadHash: input.payloadHash };
      const actionHash = computeChangeHash({
        action: policyActionKind(input.kind, input.actionId),
        target: plain(target),
        sourceVersion: live,
        before: record.before,
        after: { ...record.after, [ACTION_BINDING_FIELD]: binding }
      });
      const claimed = await claimApprovedAction(deps, {
        installationId: input.installationId, approvalId: record.id, actionHash, actorId: input.accountId,
        targetVersion: live, now, claimKey: dispatchKey(input.installationId, input.actionId, input.draftVersion)
      });
      if (claimed.ok) return { valid: true, approvalId: claimed.value.approvalId };
      return refuse(CLAIM_REASONS[claimed.code] ?? "not_eligible");
    }
  };
}

/** Window for the per-project Jira change limit (P16.3, PolicyLimits.maxJiraWritesPerWindow). */
export const JIRA_WRITE_WINDOW_MS = 60 * 60_000;

/**
 * Sliding-window count of Jira writes per installation and project. reserve() must check and
 * record in one atomic step so concurrent dispatches cannot exceed `max`; reserving the same
 * dispatchId again is a no-op success, so a replayed dispatch is counted once.
 */
export interface WriteVolumeLedger {
  reserve(input: {
    installationId: string; projectId: string; dispatchId: string; at: number; max: number; windowMs: number;
  }): Promise<boolean>;
  count(installationId: string, projectId: string, at: number, windowMs: number): Promise<number>;
}

export interface WriteVolumeGate {
  ledger: WriteVolumeLedger;
  /** Current maxJiraWritesPerWindow for the user and project; null (unknown) holds the write. */
  limit(installationId: string, projectId: string, accountId: string): Promise<number | null>;
  windowMs?: number;
}

/**
 * SafetyGate over the Safety Center control state: Emergency Stop and a paused or terminated
 * project area block the write. With `volume`, the per-window change limit is then reserved
 * atomically for this dispatch right before the write; the policy decision's usage pre-check
 * alone cannot stop concurrent dispatches from passing the limit together.
 */
export function createSafetyGate(deps: {
  controls: Pick<ControlStore, "get">; resolver: ActionTargetResolver; volume?: WriteVolumeGate;
}): SafetyGate {
  return {
    async admit(input) {
      const state = await deps.controls.get(input.installationId);
      if (emergencyActive(state)) return { ok: false, code: "STOPPED" };
      const target = await deps.resolver.resolve(input.installationId, input.target);
      if (!target) return { ok: false, code: "STOPPED" };
      const area: Area = { installationId: input.installationId, kind: "project", projectId: target.projectId };
      if (stopCheck(state)(area) || stopCheck(state)({
          kind:"personal", installationId:input.installationId, ownerAccountId:input.accountId
        })) return { ok: false, code: "STOPPED" };
      if (deps.volume) {
        const at = Date.parse(input.at);
        if (!input.dispatchId || !Number.isFinite(at)) return { ok: false, code: "LIMIT_REACHED" };
        const max = await deps.volume.limit(input.installationId, target.projectId, input.accountId).catch(() => null);
        if (max === null || !Number.isFinite(max) || max < 1) return { ok: false, code: "LIMIT_REACHED" };
        // A ledger error must close the gate as a refusal, not escape and leave the claim "sending".
        const reserved = await deps.volume.ledger.reserve({
          installationId: input.installationId, projectId: target.projectId, dispatchId: input.dispatchId, at,
          max: Math.floor(max), windowMs: deps.volume.windowMs ?? JIRA_WRITE_WINDOW_MS
        }).catch(() => false);
        if (!reserved) return { ok: false, code: "LIMIT_REACHED" };
      }
      return { ok: true };
    }
  };
}
