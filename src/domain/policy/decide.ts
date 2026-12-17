import {
  approvalTtlMs, isAction, JIRA_WRITE_ACTIONS, LEADER_PRESETS, LOCKED_ACTIONS, NON_AUTOMATABLE,
  NOTIFICATION_ACTIONS, READ_ONLY_ACTIONS, defaultMode
} from "./catalog.js";
import { hashOf } from "./hash.js";
import { isAutomationRule, matchRule } from "./rules.js";
import type {
  ActionKind, ActionMode, ActionPolicy, AppliedRule, ApprovalRequirement, DecisionCode, PolicyActor,
  PolicyContext, PolicyDecision, PolicyTarget
} from "./types.js";

const RANK: Readonly<Record<ActionMode, number>> = { automatic: 0, require_approval: 1, disabled: 2 };
const stricter = (a: ActionMode, b: ActionMode): ActionMode => (RANK[a] >= RANK[b] ? a : b);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function policyVersion(policy: ActionPolicy): string {
  return hashOf({ layers: policy.layers, rules: policy.rules, limits: policy.limits });
}

function deny(policy: ActionPolicy, code: DecisionCode, applied: AppliedRule[]): PolicyDecision {
  let version = "";
  try { version = policyVersion(policy); } catch { version = "invalid"; }
  return { outcome: "deny", code, mode: "disabled", requirements: [], approvalTtlMs: null,
    appliedRules: applied, policyVersion: version };
}

const system = (id: string): AppliedRule => ({ id, level: "system", version: 1 });

function validContext(ctx: PolicyContext): boolean {
  const actor = ctx?.actor as PolicyActor | undefined;
  return !!actor && (actor.kind === "ai" || actor.kind === "user") && nonEmpty(actor.userId) &&
    (actor.kind === "user" || nonEmpty(actor.agentId)) &&
    isAction(ctx.action) && !!ctx.target && nonEmpty(ctx.target.projectId) &&
    Number.isFinite(ctx.now) && ["user", "ai", "schedule", "event"].includes(ctx.initiatedBy) &&
    !!ctx.usage && Number.isFinite(ctx.usage.jiraWritesInWindow) && Number.isFinite(ctx.usage.notificationsInWindow);
}

/**
 * Server-side action decision. Order: hard prohibitions, user-only actions, real Jira permission,
 * system limits, leader delegation scope, then the intersection of layers and WHEN/WHO/WHERE/IF/THEN rules.
 * A policy can only tighten what Jira itself allows; nothing here can grant a Jira permission.
 */
export function decideAction(policy: ActionPolicy, ctx: PolicyContext): PolicyDecision {
  if (!validContext(ctx) || !policy || !Array.isArray(policy.layers) || !Array.isArray(policy.rules) || !policy.limits) {
    return deny(policy, "INVALID_INPUT", [system("input")]);
  }
  const action = ctx.action;
  if (LOCKED_ACTIONS.has(action)) return deny(policy, "ACTION_FORBIDDEN", [system("locked-actions")]);
  if (action === "convert_private_task" && (ctx.actor.kind !== "user" || ctx.initiatedBy !== "user")) {
    return deny(policy, "USER_ONLY", [system("user-only")]);
  }
  if (ctx.jiraPermission !== "granted") return deny(policy, "JIRA_PERMISSION_DENIED", [system("jira-permission")]);
  if ((JIRA_WRITE_ACTIONS.has(action) && ctx.usage.jiraWritesInWindow >= policy.limits.maxJiraWritesPerWindow) ||
      (NOTIFICATION_ACTIONS.has(action) && ctx.usage.notificationsInWindow >= policy.limits.maxNotificationsPerWindow)) {
    return deny(policy, "LIMIT_EXCEEDED", [system("system-limits")]);
  }
  if (ctx.leader && !READ_ONLY_ACTIONS.has(action)) {
    const caps = LEADER_PRESETS[ctx.leader.preset];
    if (!caps?.execute || !ctx.leader.delegatedActions.includes(action)) {
      return deny(policy, "LEADER_SCOPE", [system("leader-delegation")]);
    }
  }

  const applied: AppliedRule[] = [];
  const requirements: ApprovalRequirement[] = [];
  let mode: ActionMode | null = null;
  let explicitApproval = false;
  let ttl = approvalTtlMs(action);
  for (const layer of policy.layers) {
    const layerMode = layer.modes[action];
    const extraTtl = layer.approvalTtlMs?.[action];
    if (typeof extraTtl === "number" && extraTtl > 0) ttl = ttl === null ? null : Math.min(ttl, extraTtl);
    const req = layer.approvals?.[action];
    if (!layerMode && !req) continue;
    applied.push({ id: layer.id, level: layer.level, version: layer.version });
    // Approvers accumulate across layers; they apply whenever the action ends up requiring approval.
    if (req) requirements.push(req);
    if (!layerMode) continue;
    mode = mode === null ? layerMode : stricter(mode, layerMode);
    if (layerMode === "require_approval") explicitApproval = true;
  }
  let effective: ActionMode = mode ?? defaultMode(action);

  let automationRule = false;
  for (const rule of policy.rules) {
    if (rule.then.action !== action || !matchRule(rule, ctx).matched) continue;
    if (rule.then.mode === "automatic") {
      if (!isAutomationRule(rule)) continue;
      automationRule = true;
    } else {
      effective = stricter(effective, rule.then.mode);
      if (rule.then.mode === "require_approval") {
        explicitApproval = true;
        if (rule.then.approval) requirements.push(rule.then.approval);
      }
    }
    applied.push({ id: rule.id, level: "rule", version: rule.version });
  }

  if (effective === "disabled") return deny(policy, "DISABLED", applied);

  const external = !READ_ONLY_ACTIONS.has(action);
  if (effective === "automatic" && external && !automationRule) effective = "require_approval";
  if (effective === "require_approval" && automationRule && !explicitApproval) effective = "automatic";
  if (NON_AUTOMATABLE.has(action)) effective = stricter(effective, "require_approval");

  if (effective === "automatic") {
    return { outcome: "allow", code: null, mode: "automatic", requirements: [], approvalTtlMs: null,
      appliedRules: applied, policyVersion: policyVersion(policy) };
  }
  const own: ApprovalRequirement = { id: "default", mode: "single", approvers: [ctx.actor.userId] };
  const seen = new Set<string>(["default"]);
  const merged = [own, ...requirements.filter(r => !seen.has(r.id) && seen.add(r.id))];
  return { outcome: "require_approval", code: null, mode: "require_approval", requirements: merged,
    approvalTtlMs: ttl, appliedRules: applied, policyVersion: policyVersion(policy) };
}

/** Alias with the step interface shape: evaluatePolicy(actor, target, action, policy, context). */
export function evaluatePolicy(actor: PolicyActor, target: PolicyTarget, action: ActionKind,
  policy: ActionPolicy, context: Omit<PolicyContext, "actor" | "target" | "action">): PolicyDecision {
  return decideAction(policy, { ...context, actor, target, action });
}
