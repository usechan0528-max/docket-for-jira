import { LOCKED_ACTIONS, NON_AUTOMATABLE } from "./catalog.js";
import { decideAction } from "./decide.js";
import type {
  ActionKind, ActionPolicy, ConditionalRule, PermissionState, PolicyActor, PolicyContext, PolicyTarget
} from "./types.js";

export type RuleClause = "when" | "who" | "where" | "if" | "period" | "limit";
export type RuleMatch = { matched: true } | { matched: false; clause: RuleClause };

type MatchContext = Pick<PolicyContext, "actor" | "target" | "now"> &
  { event?: string; usage?: PolicyContext["usage"] };

/** Automation needs an explicit target project, run count and expiry; otherwise the rule cannot automate. */
export function isAutomationRule(rule: ConditionalRule): boolean {
  return rule.then.mode === "automatic" && rule.where.projectIds.length > 0 &&
    Number.isSafeInteger(rule.if?.maxRuns) && (rule.if?.maxRuns ?? 0) > 0 &&
    typeof rule.expiresAt === "number" && Number.isFinite(rule.expiresAt);
}

export function matchRule(rule: ConditionalRule, ctx: MatchContext): RuleMatch {
  const { actor, target } = ctx;
  if (rule.when.events && !(ctx.event !== undefined && rule.when.events.includes(ctx.event))) {
    return { matched: false, clause: "when" };
  }
  if (rule.who.actorKinds && !rule.who.actorKinds.includes(actor.kind)) return { matched: false, clause: "who" };
  if (rule.who.agentIds && !(actor.agentId !== undefined && rule.who.agentIds.includes(actor.agentId))) {
    return { matched: false, clause: "who" };
  }
  if (!rule.where.projectIds.includes(target.projectId)) return { matched: false, clause: "where" };
  if (rule.where.issueKeys && !(target.issueKey !== undefined && rule.where.issueKeys.includes(target.issueKey))) {
    return { matched: false, clause: "where" };
  }
  const cond = rule.if;
  if (cond?.statuses && !(target.status !== undefined && cond.statuses.includes(target.status))) {
    return { matched: false, clause: "if" };
  }
  if (cond?.fieldEquals) {
    for (const [name, value] of Object.entries(cond.fieldEquals)) {
      if (target.fields?.[name] !== value) return { matched: false, clause: "if" };
    }
  }
  if ((rule.validFrom !== undefined && ctx.now < rule.validFrom) ||
      (rule.expiresAt !== undefined && ctx.now >= rule.expiresAt)) return { matched: false, clause: "period" };
  if (cond?.maxRuns !== undefined && (ctx.usage?.ruleRuns?.[rule.id] ?? 0) >= cond.maxRuns) {
    return { matched: false, clause: "limit" };
  }
  return { matched: true };
}

export interface PreviewOptions {
  now: number;
  actor: PolicyActor;
  event?: string;
  costPerRun: number;
  jiraPermission: PermissionState;
  runsSoFar?: number;
}

export interface AutomationPreview {
  ruleId: string;
  ruleVersion: number;
  action: ActionKind;
  automatic: boolean;
  examples: PolicyTarget[];
  excluded: { issueKey: string | null; clause: RuleClause | "policy"; code?: string }[];
  expectedRuns: number;
  estimatedCost: number;
  stopMethod: string;
  /** Always 0: preview never writes to Jira, storage or notifications. */
  writes: 0;
}

/** Pure dry run of a rule over sample targets. Performs no I/O. */
export function previewAutomation(rule: ConditionalRule, policy: ActionPolicy,
  samples: readonly PolicyTarget[], options: PreviewOptions): AutomationPreview {
  const action = rule.then.action;
  const automatic = isAutomationRule(rule) && !LOCKED_ACTIONS.has(action) && !NON_AUTOMATABLE.has(action);
  const runsSoFar = options.runsSoFar ?? 0;
  const examples: PolicyTarget[] = [];
  const excluded: AutomationPreview["excluded"] = [];
  for (const target of samples) {
    const usage = { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: { [rule.id]: runsSoFar } };
    const base: PolicyContext = {
      actor: options.actor, initiatedBy: "event", action, target, now: options.now,
      jiraPermission: options.jiraPermission, usage,
      ...(options.event !== undefined ? { event: options.event } : {})
    };
    const m = matchRule(rule, base);
    if (!m.matched) {
      excluded.push({ issueKey: target.issueKey ?? null, clause: m.clause });
      continue;
    }
    if (automatic) {
      const decision = decideAction(policy, base);
      if (decision.outcome !== "allow") {
        excluded.push({ issueKey: target.issueKey ?? null, clause: "policy", code: decision.code ?? "REQUIRES_APPROVAL" });
        continue;
      }
    }
    examples.push({ ...target });
  }
  const remaining = Math.max(0, (rule.if?.maxRuns ?? 0) - runsSoFar);
  const expectedRuns = automatic ? Math.min(examples.length, remaining) : 0;
  return {
    ruleId: rule.id, ruleVersion: rule.version, action, automatic, examples, excluded,
    expectedRuns, estimatedCost: expectedRuns * options.costPerRun,
    stopMethod: `Pause rule "${rule.id}" in automation settings, or use Emergency Stop in Safety Center.`,
    writes: 0
  };
}
