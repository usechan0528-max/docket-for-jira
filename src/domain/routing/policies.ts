import type {
  AutonomyLevel,
  DefinitionLifecycleStatus,
  LeaderMode,
  LeaderPermissionPreset,
  ReportTarget
} from "../library/types.js";
import type {
  ActionPolicyLevel,
  AutonomyLevelSpec,
  EffectivePolicyDecision,
  EffectivePolicyInput,
  LeaderPresetSpec,
  TaskTriggerType,
  TeamActionType
} from "./types.js";
import { RoutingDomainError } from "./types.js";

export const DEFAULT_LEADER_PRESET: LeaderPermissionPreset = "Manager";
export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = "B";

export const LEADER_PRESETS: Readonly<Record<LeaderPermissionPreset, LeaderPresetSpec>> = Object.freeze({
  Coordinator: Object.freeze({
    id: "Coordinator",
    canDistributeWork: true,
    canAggregateReports: true,
    canMediateOpinions: false,
    canProposeLimitedExecution: false,
    canBypassExecutionPolicy: false,
    canGrantApproval: false
  }),
  Advisor: Object.freeze({
    id: "Advisor",
    canDistributeWork: false,
    canAggregateReports: true,
    canMediateOpinions: true,
    canProposeLimitedExecution: false,
    canBypassExecutionPolicy: false,
    canGrantApproval: false
  }),
  Manager: Object.freeze({
    id: "Manager",
    canDistributeWork: true,
    canAggregateReports: true,
    canMediateOpinions: true,
    canProposeLimitedExecution: false,
    canBypassExecutionPolicy: false,
    canGrantApproval: false
  }),
  Director: Object.freeze({
    id: "Director",
    canDistributeWork: true,
    canAggregateReports: true,
    canMediateOpinions: true,
    canProposeLimitedExecution: true,
    canBypassExecutionPolicy: false,
    canGrantApproval: false
  }),
  Custom: Object.freeze({
    id: "Custom",
    canDistributeWork: true,
    canAggregateReports: true,
    canMediateOpinions: false,
    canProposeLimitedExecution: false,
    canBypassExecutionPolicy: false,
    canGrantApproval: false
  })
});

export const AUTONOMY_LEVELS: Readonly<Record<AutonomyLevel, AutonomyLevelSpec>> = Object.freeze({
  A: Object.freeze({
    level: "A",
    label: "On demand",
    allowedTriggers: Object.freeze(["direct_request"] as readonly TaskTriggerType[]),
    description: "Responds only to direct requests and mentions within scope."
  }),
  B: Object.freeze({
    level: "B",
    label: "Proactive",
    allowedTriggers: Object.freeze(["direct_request", "event", "schedule"] as readonly TaskTriggerType[]),
    description: "Detects, analyzes, and reports on registered events and schedules."
  }),
  C: Object.freeze({
    level: "C",
    label: "Collaborative",
    allowedTriggers: Object.freeze(["direct_request", "event", "schedule", "delegation"] as readonly TaskTriggerType[]),
    description: "Supports bounded delegation and cross-review within the same team."
  }),
  D: Object.freeze({
    level: "D",
    label: "Autonomous",
    allowedTriggers: Object.freeze(["direct_request", "event", "schedule", "delegation", "automation"] as readonly TaskTriggerType[]),
    description: "Runs pre-approved automated rules strictly within policy and budget bounds."
  })
});

const ALWAYS_DISABLED_ACTIONS: ReadonlySet<TeamActionType> = new Set([
  "jira_delete",
  "jira_permission_change",
  "proxy_approval"
]);

const POLICY_RANK: Readonly<Record<ActionPolicyLevel, number>> = {
  Automatic: 0,
  "Require approval": 1,
  Disabled: 2
};

/**
 * Evaluates effective execution policy as the strictest intersection across all layers (P05).
 * Disabled > Require approval > Automatic.
 * Leader preset NEVER expands or bypasses execution policy.
 */
export function resolveEffectiveActionPolicy(input: EffectivePolicyInput): EffectivePolicyDecision {
  if (ALWAYS_DISABLED_ACTIONS.has(input.action)) {
    return {
      action: input.action,
      effectivePolicy: "Disabled",
      restrictingLayer: "system_invariant"
    };
  }

  const layers: readonly [string, ActionPolicyLevel][] = [
    ["jira_permission", input.jiraPermission],
    ["project_policy", input.projectPolicy],
    ["team_policy", input.teamPolicy],
    ["leader_delegation_scope", input.leaderDelegationScope],
    ["assignee_policy", input.assigneePolicy],
    ["skill_policy", input.skillPolicy]
  ];

  let strictest: ActionPolicyLevel = "Automatic";
  let restrictingLayer: string | null = null;

  for (const [layerName, policy] of layers) {
    if (POLICY_RANK[policy] > POLICY_RANK[strictest]) {
      strictest = policy;
      restrictingLayer = layerName;
    }
  }

  return {
    action: input.action,
    effectivePolicy: strictest,
    restrictingLayer
  };
}

export interface ReportRouteInput {
  readonly leaderMode: LeaderMode;
  readonly ownerAccountId: string;
  readonly leaderAgentId: string | null;
  readonly leaderActive?: boolean;
  readonly severity: "Critical" | "High" | "Normal" | "Low" | "Info";
  readonly configuredTarget: ReportTarget;
  readonly fallbackTarget?: "owner_dm" | "activity_log_only";
}

export interface ResolvedReportRoute {
  readonly recipientType: "user" | "ai_leader" | "team_channel" | "activity_log";
  readonly recipientId: string;
  readonly deliveryMode: "immediate" | "leader_priority" | "batched" | "daily" | "log_only";
}

export function resolveReportRoute(input: ReportRouteInput): ResolvedReportRoute {
  // User leader always receives all reports and decision requests directly (P04)
  if (input.leaderMode === "user_leader") {
    return {
      recipientType: "user",
      recipientId: input.ownerAccountId,
      deliveryMode: input.severity === "Critical" ? "immediate" : "batched"
    };
  }

  if (input.severity === "Critical") {
    return {
      recipientType: "user",
      recipientId: input.ownerAccountId,
      deliveryMode: "immediate"
    };
  }

  if (input.severity === "Info" || input.configuredTarget === "activity_log_only") {
    return {
      recipientType: "activity_log",
      recipientId: input.ownerAccountId,
      deliveryMode: "log_only"
    };
  }

  if (input.configuredTarget === "team_leader") {
    if (input.leaderMode === "ai_leader" && input.leaderAgentId && input.leaderActive !== false) {
      return {
        recipientType: "ai_leader",
        recipientId: input.leaderAgentId,
        deliveryMode: input.severity === "High" ? "leader_priority" : "batched"
      };
    }
    // Leader absent or paused -> use pre-configured safe fallback only
    if (input.fallbackTarget === "activity_log_only") {
      return {
        recipientType: "activity_log",
        recipientId: input.ownerAccountId,
        deliveryMode: "log_only"
      };
    }
    return {
      recipientType: "user",
      recipientId: input.ownerAccountId,
      deliveryMode: "batched"
    };
  }

  if (input.configuredTarget === "team_channel") {
    return {
      recipientType: "team_channel",
      recipientId: input.ownerAccountId,
      deliveryMode: input.severity === "Low" ? "daily" : "batched"
    };
  }

  return {
    recipientType: "user",
    recipientId: input.ownerAccountId,
    deliveryMode: input.severity === "Low" ? "daily" : "batched"
  };
}

const VALID_LIFECYCLE_TRANSITIONS: Readonly<
  Record<DefinitionLifecycleStatus, readonly DefinitionLifecycleStatus[]>
> = {
  Draft: ["Active", "Archived"],
  Active: ["Paused", "Archived"],
  Paused: ["Active", "Archived"],
  Archived: []
};

export function transitionDefinitionLifecycle(
  current: DefinitionLifecycleStatus,
  next: DefinitionLifecycleStatus
): DefinitionLifecycleStatus {
  const allowed = VALID_LIFECYCLE_TRANSITIONS[current];
  if (!allowed.includes(next)) {
    throw new RoutingDomainError(
      "INVALID_LIFECYCLE_TRANSITION",
      `Cannot transition agent lifecycle from '${current}' to '${next}'.`
    );
  }
  return next;
}

export interface LeaderReplacementResult {
  readonly previousLeaderId: string | null;
  readonly newLeaderId: string | null;
  readonly revalidationRequiredApprovalIds: readonly string[];
  readonly inheritedApprovalIds: readonly string[];
  readonly autoExecutedCount: 0;
}

/**
 * Replacing or deactivating a leader never inherits pending approvals or auto-executes them.
 */
export function handleLeaderReplacement(input: {
  readonly previousLeaderId: string | null;
  readonly newLeaderId: string | null;
  readonly pendingApprovalIds: readonly string[];
}): LeaderReplacementResult {
  return {
    previousLeaderId: input.previousLeaderId,
    newLeaderId: input.newLeaderId,
    revalidationRequiredApprovalIds: [...input.pendingApprovalIds],
    inheritedApprovalIds: [],
    autoExecutedCount: 0
  };
}

export interface LeaderlessConflictPosition {
  readonly agentId: string;
  readonly verdict: string;
  readonly evidenceIds: readonly string[];
}

export interface LeaderlessConflictResolution {
  readonly taskId: string;
  readonly escalatedToUserId: string;
  readonly autoResolved: false;
  readonly positions: readonly LeaderlessConflictPosition[];
}

export function resolveLeaderlessConflict(input: {
  readonly taskId: string;
  readonly ownerAccountId: string;
  readonly positions: readonly LeaderlessConflictPosition[];
}): LeaderlessConflictResolution {
  return {
    taskId: input.taskId,
    escalatedToUserId: input.ownerAccountId,
    autoResolved: false,
    positions: input.positions.map((p) => ({ ...p, evidenceIds: [...p.evidenceIds] }))
  };
}
