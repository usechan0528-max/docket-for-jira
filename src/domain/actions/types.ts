/**
 * Jira write actions (P05, P13, P16, P17). Every write runs as the confirming user through
 * JiraUserGateway; the ports below have no app-identity method by design.
 * See docs/handoff/track-b-jira-actions.md for the Forge adapter mapping.
 */

export type AccountId = string;

/** The only Jira changes this app can make. Deletes, permission changes and approvals do not exist here. */
export type ActionKind = "comment" | "create_issue" | "assignee" | "priority" | "due_date" | "transition";

export type ActionPayload =
  | { kind: "comment"; issueId: string; body: string }
  | { kind: "create_issue"; projectId: string; issueTypeId: string; fields: Readonly<Record<string, string>> }
  | { kind: "assignee"; issueId: string; accountId: AccountId | null }
  | { kind: "priority"; issueId: string; priorityId: string }
  | { kind: "due_date"; issueId: string; dueDate: string | null }
  | { kind: "transition"; issueId: string; transitionId: string };

export type TargetRef = { type: "issue"; issueId: string } | { type: "project"; projectId: string };

/** Caller identity derived on the server (resolver context), never from the client payload. */
export interface CallerContext {
  installationId: string;
  accountId: AccountId;
  /** Agents and models never write; only a user caller can confirm a Jira change. */
  actor: "user" | "agent";
}

/** A reviewed change waiting for the user's confirmation. */
export interface ActionDraft {
  actionId: string;
  installationId: string;
  ownerAccountId: AccountId;
  draftVersion: number;
  payload: ActionPayload;
  /** contentHash(payload) at the time the user reviewed the draft. */
  payloadHash: string;
  /** Target version the draft was written against; null only for issue creation. */
  sourceVersion: string | null;
  proposedBy: "user" | "agent";
}

export interface Confirmation {
  confirmed: boolean;
  payloadHash: string;
  draftVersion: number;
  idempotencyKey: string;
}

/** Latest Jira state of a target, read as the user immediately before a write. */
export interface TargetSnapshot {
  version: string;
  /** Transition IDs currently available to the user (issues). */
  transitions?: readonly string[];
  /** Issue type IDs the user can create (projects). */
  issueTypes?: readonly string[];
}

/** Opaque marker stored with the Jira change (comment/issue property) for reconciliation. */
export interface DispatchMarker {
  dispatchId: string;
}

export type WriteResult =
  | { status: "succeeded"; resultId: string; resultKey?: string }
  /** Jira explicitly refused the change; nothing was applied. */
  | { status: "failed"; code: string }
  /** The response was lost or timed out; Jira may or may not have applied it. */
  | { status: "unknown" };

export type DispatchLookup =
  | { found: true; resultId: string; resultKey?: string }
  | { found: false };

/** Jira client bound to one user (Forge asUser). */
export interface JiraUserClient {
  readonly accountId: AccountId;
  /** Null when the target does not exist or the user cannot see it. */
  readTarget(target: TargetRef): Promise<TargetSnapshot | null>;
  /** Null means the permission could not be determined and is treated as denied. */
  hasPermission(kind: ActionKind, target: TargetRef): Promise<boolean | null>;
  /** Thrown errors are treated as an unknown result. */
  write(payload: ActionPayload, marker: DispatchMarker): Promise<WriteResult>;
  /** Searches the target for a change carrying the dispatch marker. Null when not visible. */
  findDispatch(target: TargetRef, dispatchId: string): Promise<DispatchLookup | null>;
}

/** Returns a user-bound client, or null when no user context can be obtained (the action is held). */
export interface JiraUserGateway {
  asUser(user: { installationId: string; accountId: AccountId }): JiraUserClient | null;
}

export type PolicyMode = "automatic" | "require_approval" | "copy_only" | "disabled";

/** Action policy port (built by the action-policy lane). */
export interface PolicyDecider {
  decide(input: {
    installationId: string; accountId: AccountId; kind: ActionKind; target: TargetRef; actionId: string;
  }): Promise<PolicyMode>;
}

export type ApprovalCheck =
  | { valid: true; approvalId: string }
  | { valid: false; reason: "missing" | "expired" | "rejected" | "superseded" | "hash_mismatch" | "not_eligible" };

/** Approval inbox port (built by the approval-inbox lane). Must bind to version and hash. */
export interface ApprovalVerifier {
  verify(input: {
    installationId: string; accountId: AccountId; actionId: string; kind: ActionKind; target: TargetRef;
    draftVersion: number; payloadHash: string; at: string;
  }): Promise<ApprovalCheck>;
}

/** Stop generation and change-volume limits (Track A safety ledger). */
export interface SafetyGate {
  admit(input: {
    installationId: string; accountId: AccountId; actionId: string; kind: ActionKind; target: TargetRef; at: string;
    /** The claimed dispatch about to be sent; a change-volume reservation is keyed by it so a replay is not counted twice. */
    dispatchId?: string;
  }): Promise<{ ok: true } | { ok: false; code: "STOPPED" | "LIMIT_REACHED" }>;
}

export type DispatchStatus = "sending" | "succeeded" | "failed" | "unknown" | "blocked";

export interface DispatchRecord {
  key: string;
  installationId: string;
  accountId: AccountId;
  actionId: string;
  draftVersion: number;
  kind: ActionKind;
  target: TargetRef;
  payloadHash: string;
  /** The reviewed payload, kept so a failed or held draft is preserved. */
  payload: ActionPayload;
  attempt: number;
  dispatchId: string;
  idempotencyKey: string;
  status: DispatchStatus;
  resultId?: string;
  resultKey?: string;
  failure?: string;
  updatedAt: string;
}

export interface IdempotencyRecord {
  requestHash: string;
  dispatchKey: string;
}

/**
 * Versioned compare-and-set store (Forge SQL row with a version column). write() succeeds
 * only when the stored version equals expectedVersion (0 = absent).
 */
export interface DispatchStore {
  read(key: string): Promise<{ version: number; record: DispatchRecord | IdempotencyRecord } | null>;
  write(key: string, expectedVersion: number, record: DispatchRecord | IdempotencyRecord): Promise<boolean>;
  byDispatchId(dispatchId: string): Promise<DispatchRecord | null>;
}

export interface Clock {
  now(): string;
}

/** Server-owned restriction for a single reviewed pilot comment. Never a permission grant. */
export interface CommentPilot {
  installationId:string;
  accountId:string;
  projectId:string;
  issueId:string;
  actionId:string;
  draftVersion:number;
  payloadHash:string;
  expiresAt:number;
  currentProject(issueId:string):Promise<string|null>;
}

export interface ActionDeps {
  draftCurrent?(): Promise<boolean>;
  commentPilot?:Readonly<CommentPilot>;
  jira: JiraUserGateway;
  store: DispatchStore;
  approvals: ApprovalVerifier;
  policy: PolicyDecider;
  safety: SafetyGate;
  clock: Clock;
}

export type ErrorCode =
  | "INVALID_INPUT" | "NOT_AVAILABLE" | "NOT_PERMITTED" | "VERSION_CONFLICT" | "CONFIRMATION_REQUIRED"
  | "APPROVAL_REQUIRED" | "COPY_ONLY" | "STOPPED" | "LIMIT_REACHED" | "IN_PROGRESS" | "WRITE_UNKNOWN"
  | "WRITE_FAILED" | "USER_CONTEXT_REQUIRED" | "IDEMPOTENCY_CONFLICT";

export interface ActionError {
  ok: false;
  code: ErrorCode;
  retryable: boolean;
  safeMessage: string;
  requestId?: string;
}

export interface ActionSuccess {
  ok: true;
  data: {
    actionId: string;
    status: "succeeded";
    resultId: string;
    resultKey?: string;
    dispatchId: string;
    /** True when an earlier write is reported instead of writing again. */
    replayed: boolean;
  };
}

export type ActionResult = ActionSuccess | ActionError;
