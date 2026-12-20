import type {
  ActionKind, ActionPolicy, ApprovalRequirement, LeaderPreset, PermissionState, PolicyUsage
} from "../policy/index.js";

export type ApprovalStatus =
  | "pending" | "changes_requested" | "approved" | "rejected" | "expired" | "cancelled" | "superseded";
export type Risk = "low" | "medium" | "high";
export type Visibility = "private" | "team" | "project";

/** Server-derived identity of the caller. Never read from the bridge payload. agentId marks an AI caller. */
export interface CallerContext {
  installationId: string;
  accountId: string;
  agentId?: string;
}

export interface ApprovalTarget {
  projectId: string;
  issueKey?: string;
  /** Jira source version read by the server when the request was built. */
  sourceVersion: string;
}

export interface Executor {
  kind: "ai" | "user";
  /** Real Jira account used for asUser execution. */
  userId: string;
  agentId?: string;
}

export interface ApprovalGrant {
  requirementId: string;
  approverId: string;
  revision: number;
  at: number;
}

export type HistoryKind =
  | "created" | "approved" | "rejected" | "changes_requested" | "revised" | "cancelled"
  | "approver_replaced" | "expired" | "superseded" | "claimed";

export interface HistoryEntry {
  at: number;
  actorId: string;
  agentId?: string;
  kind: HistoryKind;
  revision: number;
  idempotencyKey?: string;
  signature?: string;
  note?: string;
}

/** One approval request shared by Approval Inbox, task detail and chat cards (same id everywhere). */
export interface ApprovalRecord {
  installationId: string;
  id: string;
  /** Storage version for compare-and-set; clients send it back as expectedVersion. */
  version: number;
  /** Content revision; bumps when the draft changes and voids earlier approvals. */
  revision: number;
  status: ApprovalStatus;
  requesterId: string;
  executor: Executor;
  initiatedBy: "user" | "ai";
  action: ActionKind;
  target: ApprovalTarget;
  reason: string;
  evidence: readonly { sourceId: string; revision: string }[];
  visibility: Visibility;
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
  changeHash: string;
  risk: Risk;
  costEstimate: number | null;
  requirements: ApprovalRequirement[];
  approvals: ApprovalGrant[];
  policyVersion: string;
  ttlMs: number;
  createdAt: number;
  expiresAt: number;
  links: { taskId: string | null; conversationId: string | null };
  createKey: string;
  createSignature: string;
  claim: { key: string; at: number } | null;
  history: HistoryEntry[];
}

export interface Clock { now(): number }

/** Compare-and-set store. write succeeds only when the stored version equals expectedVersion (0 = absent). */
export interface ApprovalStore {
  read(installationId: string, id: string): Promise<ApprovalRecord | null>;
  write(record: ApprovalRecord, expectedVersion: number): Promise<boolean>;
  list(installationId: string): Promise<ApprovalRecord[]>;
}

/** Fresh Jira-side checks for the real user, evaluated at decision time. */
export interface ApprovalPermissionPort {
  canViewTarget(accountId: string, target: Omit<ApprovalTarget, "sourceVersion">): Promise<PermissionState>;
  jiraPermission(accountId: string, action: ActionKind, target: Omit<ApprovalTarget, "sourceVersion">): Promise<PermissionState>;
  /** Approver still holds the designation and real permission needed to approve this record. */
  isEligibleApprover(accountId: string, record: ApprovalRecord): Promise<boolean>;
}

export interface TargetVersionPort {
  /** Current Jira version of the target, or null when it is not available to the server. */
  currentVersion(target: Omit<ApprovalTarget, "sourceVersion">): Promise<string | null>;
}

export interface PolicyPort {
  load(installationId: string, target: Omit<ApprovalTarget, "sourceVersion">, executor: Executor): Promise<{
    policy: ActionPolicy;
    usage: PolicyUsage;
    leader?: { preset: LeaderPreset; delegatedActions: readonly ActionKind[] };
  }>;
}

export interface IdPort { next(): string }

export interface ApprovalPorts {
  store: ApprovalStore;
  clock: Clock;
  permissions: ApprovalPermissionPort;
  targets: TargetVersionPort;
  policy: PolicyPort;
  ids: IdPort;
}

export interface Failure { ok: false; code: string; retryable: boolean; safeMessage: string }
export type HandlerResult<T> = { ok: true; value: T } | Failure;

export interface RequirementView {
  id: string;
  mode: ApprovalRequirement["mode"];
  approvers: readonly string[];
  approvedBy: string[];
  awaiting: string[];
  satisfied: boolean;
}

export interface ApprovalView {
  id: string;
  version: number;
  revision: number;
  status: ApprovalStatus;
  requesterId: string;
  executor: Executor;
  action: ActionKind;
  target: ApprovalTarget;
  reason: string;
  evidence: readonly { sourceId: string; revision: string }[];
  visibility: Visibility;
  diff: { field: string; before: unknown; after: unknown }[];
  changeHash: string;
  risk: Risk;
  costEstimate: number | null;
  createdAt: number;
  expiresAt: number;
  requirements: RequirementView[];
  canDecide: boolean;
  claimed: boolean;
  links: { taskId: string | null; conversationId: string | null };
  history: HistoryEntry[];
}
