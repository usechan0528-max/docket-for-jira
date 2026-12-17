export type ActionKind =
  | "read" | "analyze" | "track" | "private_draft"
  | "remind" | "notify" | "share" | "post_comment" | "create_issue"
  | "change_assignee" | "change_priority" | "change_due" | "change_label"
  | "transition"
  | "save_memory" | "change_settings"
  | "convert_private_task"
  | "delete_issue" | "change_permission" | "approve_on_behalf";

export type ActionMode = "automatic" | "require_approval" | "disabled";
export type RolePreset = "read_only" | "assistant" | "collaborator" | "operator" | "custom";
export type LeaderPreset = "coordinator" | "advisor" | "manager" | "director" | "custom";
export type PolicyLevel = "installation" | "project" | "team" | "leader" | "agent" | "skill" | "task";
export type ApprovalMode = "single" | "all" | "any" | "sequential";
export type PermissionState = "granted" | "denied" | "unknown";

export interface ApprovalRequirement {
  id: string;
  mode: ApprovalMode;
  /** Real Jira account ids. Order matters for sequential approval. */
  approvers: readonly string[];
}

/** One explicit settings layer. Absent actions inherit; layers can only tighten each other. */
export interface PolicyLayer {
  id: string;
  level: PolicyLevel;
  version: number;
  modes: Readonly<Partial<Record<ActionKind, ActionMode>>>;
  approvals?: Readonly<Partial<Record<ActionKind, ApprovalRequirement>>>;
  /** May only shorten the catalog default. */
  approvalTtlMs?: Readonly<Partial<Record<ActionKind, number>>>;
}

/** WHEN event / WHO actor / WHERE project-issue / IF state-field-limit / THEN action-approver. */
export interface ConditionalRule {
  id: string;
  version: number;
  ownerId: string;
  when: { events?: readonly string[] };
  who: { agentIds?: readonly string[]; actorKinds?: readonly ("ai" | "user")[] };
  where: { projectIds: readonly string[]; issueKeys?: readonly string[] };
  if?: { statuses?: readonly string[]; fieldEquals?: Readonly<Record<string, string>>; maxRuns?: number };
  then: { action: ActionKind; mode: ActionMode; approval?: ApprovalRequirement };
  validFrom?: number;
  expiresAt?: number;
}

export interface PolicyLimits {
  maxJiraWritesPerWindow: number;
  maxNotificationsPerWindow: number;
}

export interface ActionPolicy {
  layers: readonly PolicyLayer[];
  rules: readonly ConditionalRule[];
  limits: PolicyLimits;
}

export interface PolicyActor {
  kind: "ai" | "user";
  /** The real Jira user on whose behalf the action runs (asUser). */
  userId: string;
  agentId?: string;
}

export interface PolicyTarget {
  projectId: string;
  issueKey?: string;
  status?: string;
  fields?: Readonly<Record<string, string>>;
}

export interface PolicyUsage {
  jiraWritesInWindow: number;
  notificationsInWindow: number;
  ruleRuns?: Readonly<Record<string, number>>;
}

/** Server-derived context. jiraPermission must be re-read from Jira for the real user at decision time. */
export interface PolicyContext {
  actor: PolicyActor;
  initiatedBy: "user" | "ai" | "schedule" | "event";
  action: ActionKind;
  target: PolicyTarget;
  event?: string;
  now: number;
  jiraPermission: PermissionState;
  usage: PolicyUsage;
  leader?: { preset: LeaderPreset; delegatedActions: readonly ActionKind[] };
}

export type DecisionCode =
  | "INVALID_INPUT" | "ACTION_FORBIDDEN" | "USER_ONLY" | "JIRA_PERMISSION_DENIED"
  | "LIMIT_EXCEEDED" | "LEADER_SCOPE" | "DISABLED";

export interface AppliedRule {
  id: string;
  level: PolicyLevel | "rule" | "system";
  version: number;
}

export interface PolicyDecision {
  outcome: "allow" | "require_approval" | "deny";
  code: DecisionCode | null;
  mode: ActionMode;
  requirements: ApprovalRequirement[];
  approvalTtlMs: number | null;
  appliedRules: AppliedRule[];
  /** Hash of the policy inputs that produced this decision, for audit and approval records. */
  policyVersion: string;
}

export type Result<T, C extends string = string> =
  | { ok: true; value: T }
  | { ok: false; code: C };
