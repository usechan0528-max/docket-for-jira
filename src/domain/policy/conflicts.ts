import type { PolicyActor, Result } from "./types.js";

const HOUR = 60 * 60 * 1000;
const DEFAULT_ONCE_MS = 24 * HOUR;
const DEFAULT_MAX_SCOPED_MS = 7 * 24 * HOUR;

export type ConflictMode = "flexible" | "confirm_before_override" | "require_authorization" | "strict";
/** Categories that never accept exceptions: access, personal consent, system safety, budget caps. */
export type ProtectedCategory = "access" | "consent" | "system_safety" | "budget_cap";

/** Instructions refine project -> team -> agent -> skill. */
export interface InstructionRule {
  id: string;
  version: number;
  level: "project" | "team" | "agent" | "skill";
  text: string;
  conflictMode: ConflictMode;
  protectedCategory?: ProtectedCategory;
  authorizers?: readonly string[];
  allowScopedException?: boolean;
  maxExceptionMs?: number;
}

export interface InstructionConflict {
  rule: InstructionRule;
  /** Real user whose request conflicts with the instruction. */
  requestedBy: string;
  issueKey?: string;
  impact: string;
  alternatives: readonly string[];
}

export type ExceptionScope =
  | { kind: "once" }
  | { kind: "issue"; issueKey: string; expiresAt: number };

export interface PolicyException {
  id: string;
  ruleId: string;
  ruleVersion: number;
  scope: "once" | "issue";
  issueKey: string | null;
  requestedBy: string;
  grantedBy: string;
  reason: string;
  createdAt: number;
  expiresAt: number;
  uses: number;
  usedAt: number | null;
}

export type ConflictOutcome = "proceed" | "adjusted" | "needs_confirmation" | "needs_authorization" | "blocked";

export interface ConflictDisplay {
  ruleId: string;
  ruleVersion: number;
  level: InstructionRule["level"];
  appliedText: string;
  impact: string;
  alternatives: readonly string[];
  requiredPermission: { kind: "none" | "requester" | "authorizer" | "not_allowed"; accountIds: readonly string[] };
}

export interface ConflictItem { outcome: ConflictOutcome; display: ConflictDisplay; exceptionId?: string }

const SEVERITY: Readonly<Record<ConflictOutcome, number>> = {
  proceed: 0, adjusted: 1, needs_confirmation: 2, needs_authorization: 3, blocked: 4
};

function exceptionApplies(e: PolicyException, c: InstructionConflict, now: number): boolean {
  return e.ruleId === c.rule.id && e.ruleVersion === c.rule.version && now < e.expiresAt &&
    (e.scope === "once" ? e.usedAt === null && (e.issueKey === null || e.issueKey === c.issueKey)
      : e.issueKey === c.issueKey);
}

function resolveOne(c: InstructionConflict, now: number, exceptions: readonly PolicyException[]): ConflictItem {
  const rule = c.rule;
  const base = { ruleId: rule.id, ruleVersion: rule.version, level: rule.level, appliedText: rule.text,
    impact: c.impact, alternatives: c.alternatives };
  if (rule.protectedCategory || rule.conflictMode === "strict") {
    return { outcome: "blocked", display: { ...base, requiredPermission: { kind: "not_allowed", accountIds: [] } } };
  }
  if (rule.conflictMode === "flexible") {
    return { outcome: "adjusted", display: { ...base, requiredPermission: { kind: "none", accountIds: [] } } };
  }
  const requiredPermission = rule.conflictMode === "confirm_before_override"
    ? { kind: "requester" as const, accountIds: [c.requestedBy] }
    : { kind: "authorizer" as const, accountIds: [...(rule.authorizers ?? [])] };
  const exception = exceptions.find(e => exceptionApplies(e, c, now));
  if (exception) return { outcome: "proceed", display: { ...base, requiredPermission }, exceptionId: exception.id };
  return {
    outcome: rule.conflictMode === "confirm_before_override" ? "needs_confirmation" : "needs_authorization",
    display: { ...base, requiredPermission }
  };
}

/** Resolve every conflict; the most restrictive item decides the overall outcome. */
export function resolveInstructionConflicts(conflicts: readonly InstructionConflict[],
  options: { now: number; exceptions: readonly PolicyException[] }) {
  const items = conflicts.map(c => resolveOne(c, options.now, options.exceptions));
  const outcome = items.reduce<ConflictOutcome>(
    (worst, item) => (SEVERITY[item.outcome] > SEVERITY[worst] ? item.outcome : worst), "proceed");
  return { outcome, items };
}

export type ExceptionCode =
  | "AI_CANNOT_AUTHORIZE" | "EXCEPTION_NOT_ALLOWED" | "EXCEPTION_NOT_NEEDED" | "NOT_AUTHORIZED"
  | "SCOPE_NOT_ALLOWED" | "INVALID_INPUT";

export interface ExceptionGrant {
  id: string;
  grantedBy: PolicyActor;
  scope: ExceptionScope;
  reason: string;
  now: number;
}

/**
 * Create an audited exception. Only a human may grant it: the requester for Confirm before override,
 * a designated authorizer for Require authorization. Issue-scoped, time-bound exceptions only when the rule allows.
 */
export function grantException(conflict: InstructionConflict, grant: ExceptionGrant): Result<PolicyException, ExceptionCode> {
  const rule = conflict.rule;
  if (!grant.id?.trim() || !grant.reason?.trim() || !Number.isFinite(grant.now)) return { ok: false, code: "INVALID_INPUT" };
  if (grant.grantedBy.kind !== "user" || grant.grantedBy.agentId !== undefined) return { ok: false, code: "AI_CANNOT_AUTHORIZE" };
  if (rule.protectedCategory || rule.conflictMode === "strict") return { ok: false, code: "EXCEPTION_NOT_ALLOWED" };
  if (rule.conflictMode === "flexible") return { ok: false, code: "EXCEPTION_NOT_NEEDED" };
  const who = grant.grantedBy.userId;
  const allowed = rule.conflictMode === "confirm_before_override"
    ? who === conflict.requestedBy
    : (rule.authorizers ?? []).includes(who);
  if (!allowed) return { ok: false, code: "NOT_AUTHORIZED" };

  let expiresAt: number;
  let issueKey: string | null = conflict.issueKey ?? null;
  if (grant.scope.kind === "once") {
    expiresAt = grant.now + DEFAULT_ONCE_MS;
  } else {
    const max = rule.maxExceptionMs ?? DEFAULT_MAX_SCOPED_MS;
    if (!rule.allowScopedException || !grant.scope.issueKey || grant.scope.issueKey !== conflict.issueKey ||
        !(grant.scope.expiresAt > grant.now) || grant.scope.expiresAt - grant.now > max) {
      return { ok: false, code: "SCOPE_NOT_ALLOWED" };
    }
    expiresAt = grant.scope.expiresAt;
    issueKey = grant.scope.issueKey;
  }
  return { ok: true, value: {
    id: grant.id, ruleId: rule.id, ruleVersion: rule.version, scope: grant.scope.kind, issueKey,
    requestedBy: conflict.requestedBy, grantedBy: who, reason: grant.reason.trim(),
    createdAt: grant.now, expiresAt, uses: 0, usedAt: null
  } };
}

export type UseCode = "EXCEPTION_USED" | "EXCEPTION_EXPIRED" | "EXCEPTION_STALE" | "EXCEPTION_SCOPE";

/** Consume an exception. A one-time exception is rejected on reuse; persist the returned copy. */
export function useException(exception: PolicyException,
  use: { ruleId: string; ruleVersion: number; issueKey?: string; now: number }): Result<PolicyException, UseCode> {
  if (exception.ruleId !== use.ruleId || exception.ruleVersion !== use.ruleVersion) return { ok: false, code: "EXCEPTION_STALE" };
  if (exception.scope === "once" && exception.usedAt !== null) return { ok: false, code: "EXCEPTION_USED" };
  if (!(use.now < exception.expiresAt)) return { ok: false, code: "EXCEPTION_EXPIRED" };
  if (exception.issueKey !== null && exception.issueKey !== use.issueKey) return { ok: false, code: "EXCEPTION_SCOPE" };
  return { ok: true, value: { ...exception, uses: exception.uses + 1, usedAt: use.now } };
}
