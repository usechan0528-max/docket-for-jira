import type {
  AutonomyLevel,
  DefinitionLifecycleStatus,
  LeaderMode,
  LeaderPermissionPreset,
  ReportTarget,
  RoleId
} from "../library/types.js";

export type AgentRuntimeStatus = "Idle" | "Busy" | "Waiting" | "Error";

export type ActionPolicyLevel = "Automatic" | "Require approval" | "Disabled";

export type TeamActionType =
  | "read_analyze"
  | "draft_private"
  | "remind_notify"
  | "share_summary"
  | "jira_comment"
  | "jira_create_issue"
  | "jira_change_assignee"
  | "jira_change_priority"
  | "jira_change_due_date"
  | "jira_transition"
  | "memory_save"
  | "config_change"
  | "jira_delete"
  | "jira_permission_change"
  | "proxy_approval";

export type TaskTriggerType =
  | "direct_request"
  | "event"
  | "schedule"
  | "delegation"
  | "automation";

export interface LeaderPresetSpec {
  readonly id: LeaderPermissionPreset;
  readonly canDistributeWork: boolean;
  readonly canAggregateReports: boolean;
  readonly canMediateOpinions: boolean;
  readonly canProposeLimitedExecution: boolean;
  /** Leader preset NEVER expands execution permissions or grants proxy approval. */
  readonly canBypassExecutionPolicy: false;
  readonly canGrantApproval: false;
}

export interface AutonomyLevelSpec {
  readonly level: AutonomyLevel;
  readonly label: string;
  readonly allowedTriggers: readonly TaskTriggerType[];
  readonly description: string;
}

export interface RoutableMember {
  readonly agentId: string;
  readonly deploymentId: string;
  readonly teamScopeKey: string;
  readonly roleId: RoleId;
  readonly teamRole: "member" | "advisor" | "reviewer";
  readonly groups: readonly string[];
  readonly lifecycleStatus: DefinitionLifecycleStatus;
  readonly runtimeStatus: AgentRuntimeStatus;
  readonly autonomyLevel: AutonomyLevel;
  readonly authorizedBackupAgentId: string | null;
}

export interface UserRoutingRule {
  readonly ruleId: string;
  readonly matchTag?: string;
  readonly matchGroup?: string;
  readonly matchRoleId?: RoleId;
  readonly targetAgentId: string;
}

export interface TaskRoutingInput {
  readonly taskId: string;
  readonly teamDeploymentId: string;
  readonly teamScopeKey: string;
  readonly leaderMode: LeaderMode;
  readonly leaderAgentId?: string | null;
  readonly explicitNomineeId?: string | null;
  readonly allowPreAuthorizedBackup?: boolean;
  readonly requiredRoleId?: RoleId;
  readonly requiredGroup?: string;
  readonly tags?: readonly string[];
  readonly routingRules?: readonly UserRoutingRule[];
  readonly triggerType: TaskTriggerType;
}

export type RoutingMatchSource =
  | "explicit_nominee"
  | "pre_authorized_backup"
  | "user_routing_rule"
  | "leader"
  | "eligible_role";

export interface TaskRoutingResult {
  readonly outcome: "assigned" | "ineligible_nominee" | "ask_user" | "rejected";
  readonly assigneeId?: string;
  readonly matchedBy?: RoutingMatchSource;
  readonly usedBackup?: boolean;
  readonly inheritedApprovalAuthority?: false;
  readonly code?: string;
  readonly reason?: string;
  readonly alternativeCandidateIds?: readonly string[];
}

export interface EffectivePolicyInput {
  readonly action: TeamActionType;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly jiraPermission: ActionPolicyLevel;
  readonly projectPolicy: ActionPolicyLevel;
  readonly teamPolicy: ActionPolicyLevel;
  readonly leaderDelegationScope: ActionPolicyLevel;
  readonly assigneePolicy: ActionPolicyLevel;
  readonly skillPolicy: ActionPolicyLevel;
}

export interface EffectivePolicyDecision {
  readonly action: TeamActionType;
  readonly effectivePolicy: ActionPolicyLevel;
  readonly restrictingLayer: string | null;
}

export class RoutingDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "RoutingDomainError";
    this.code = code;
  }
}
