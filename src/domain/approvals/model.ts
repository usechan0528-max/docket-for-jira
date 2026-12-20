import { hashOf, stableStringify, type ActionKind, type ApprovalRequirement } from "../policy/index.js";
import type { ApprovalRecord, ApprovalStatus, ApprovalView, Failure, RequirementView } from "./types.js";

export interface ChangeContent {
  action: ActionKind;
  target: { projectId: string; issueKey?: string };
  sourceVersion: string;
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Hash of exactly what will be executed. The Jira action lane recomputes it before executing. */
export function computeChangeHash(content: ChangeContent): string {
  return hashOf({
    action: content.action,
    target: { projectId: content.target.projectId, issueKey: content.target.issueKey ?? null },
    sourceVersion: content.sourceVersion,
    before: content.before,
    after: content.after
  });
}

export const recordHash = (r: ApprovalRecord) =>
  computeChangeHash({ action: r.action, target: r.target, sourceVersion: r.target.sourceVersion, before: r.before, after: r.after });

const OPEN: ReadonlySet<ApprovalStatus> = new Set<ApprovalStatus>(["pending", "changes_requested", "approved"]);

/** Open requests (including approved but not yet claimed) lapse at expiresAt. */
export const isLapsed = (r: ApprovalRecord, now: number) =>
  OPEN.has(r.status) && r.claim === null && now >= r.expiresAt;

export const effectiveStatus = (r: ApprovalRecord, now: number): ApprovalStatus =>
  isLapsed(r, now) ? "expired" : r.status;

export function approvedBy(r: ApprovalRecord, req: ApprovalRequirement): string[] {
  return r.approvals
    .filter(a => a.requirementId === req.id && a.revision === r.revision && req.approvers.includes(a.approverId))
    .map(a => a.approverId);
}

export function isSatisfied(r: ApprovalRecord, req: ApprovalRequirement): boolean {
  const done = approvedBy(r, req);
  switch (req.mode) {
    case "any": case "single": return done.length > 0;
    case "all": case "sequential": return req.approvers.every(a => done.includes(a));
  }
}

/** Who may approve next for one requirement. Sequential asks only the next person in order. */
export function awaiting(r: ApprovalRecord, req: ApprovalRequirement): string[] {
  if (isSatisfied(r, req)) return [];
  const done = approvedBy(r, req);
  if (req.mode === "sequential") {
    const next = req.approvers.find(a => !done.includes(a));
    return next ? [next] : [];
  }
  return req.approvers.filter(a => !done.includes(a));
}

export const allSatisfied = (r: ApprovalRecord) => r.requirements.every(req => isSatisfied(r, req));

export const participants = (r: ApprovalRecord): Set<string> =>
  new Set([r.requesterId, r.executor.userId, ...r.requirements.flatMap(req => req.approvers)]);

export function diffOf(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>) {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return fields
    .filter(f => stableStringify(before[f] ?? null) !== stableStringify(after[f] ?? null))
    .map(field => ({ field, before: before[field] ?? null, after: after[field] ?? null }));
}

export function toView(r: ApprovalRecord, viewerId: string, now: number): ApprovalView {
  const status = effectiveStatus(r, now);
  const requirements: RequirementView[] = r.requirements.map(req => ({
    id: req.id, mode: req.mode, approvers: [...req.approvers], approvedBy: approvedBy(r, req),
    awaiting: status === "pending" ? awaiting(r, req) : [], satisfied: isSatisfied(r, req)
  }));
  return {
    id: r.id, version: r.version, revision: r.revision, status, requesterId: r.requesterId,
    executor: { ...r.executor }, action: r.action, target: { ...r.target }, reason: r.reason,
    evidence: r.evidence.map(e => ({ ...e })), visibility: r.visibility, diff: diffOf(r.before, r.after),
    changeHash: r.changeHash, risk: r.risk, costEstimate: r.costEstimate, createdAt: r.createdAt,
    expiresAt: r.expiresAt, requirements,
    canDecide: requirements.some(req => req.awaiting.includes(viewerId)),
    claimed: r.claim !== null, links: { ...r.links },
    history: [...r.history].reverse().map(h => {
      const { signature: _s, idempotencyKey: _k, ...rest } = h;
      return rest;
    })
  };
}

const MESSAGES: Readonly<Record<string, string>> = {
  INVALID_INPUT: "The request is invalid. Check the fields and try again.",
  NOT_AVAILABLE: "This approval is not available.",
  VERSION_CONFLICT: "This approval changed. Reload it and try again.",
  IDEMPOTENCY_CONFLICT: "This request was already submitted with different content.",
  INVALID_STATE: "This approval can no longer take that decision.",
  APPROVAL_EXPIRED: "This approval expired. Request a new one.",
  APPROVAL_NOT_REQUIRED: "This action does not need approval.",
  TARGET_CHANGED: "The Jira item changed after the request was made. Review a new request.",
  APPROVER_NOT_ELIGIBLE: "You are no longer an eligible approver for this request.",
  AI_CANNOT_APPROVE: "Only a person can make approval decisions.",
  NOT_AUTHORIZED: "You cannot perform this action on this approval.",
  NOT_YOUR_TURN: "An earlier approver must decide first.",
  ALREADY_DECIDED: "You already approved this request.",
  BULK_NOT_ALLOWED: "Bulk approval is limited to low-risk label changes in one project.",
  INTEGRITY_ERROR: "The stored change does not match its hash. Request a new approval.",
  ALREADY_CLAIMED: "Another worker is already executing this approval.",
  NOT_APPROVED: "This action is not approved.",
  HASH_MISMATCH: "The change differs from what was approved.",
  ACTOR_MISMATCH: "The executing account differs from the approved executor."
};

const RETRYABLE: ReadonlySet<string> = new Set(["VERSION_CONFLICT"]);

export function failure(code: string): Failure {
  return { ok: false, code, retryable: RETRYABLE.has(code),
    safeMessage: MESSAGES[code] ?? "This action is blocked by the current policy or Jira permissions." };
}
