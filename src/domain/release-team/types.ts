/**
 * Personal Release Review Team (M01, M02 · P01, P03, P04, P06, P07, P16, P17, P19).
 *
 * A per-user, per-project preset with a PM leader and a QA Engineer. It is independent of
 * the formal team templates (Track C) and of the shared project team: nothing here reads
 * or writes shared-team results, and nothing stored here is visible to another account.
 */
import type {
  AccountId, BudgetPort, Interpreter, IssueFacts, Outcome, RequestKind, RequestPolicy, RequestState, StateReason
} from "../requests/index.js";

export type TeamRole = "pm" | "qa";
export type ReportFormat = "brief" | "detailed";

/** Derived by the resolver from the Forge invocation context. Never taken from the payload. */
export interface CallerContext {
  installationId: string;
  accountId: AccountId;
}

export interface TeamMember {
  role: TeamRole;
  title: string;
  leader: boolean;
}

export interface ReleaseTeam {
  teamId: string;
  installationId: string;
  ownerAccountId: AccountId;
  projectId: string;
  templateId: "release-review-preset";
  name: string;
  normalizedName: string;
  reportFormat: ReportFormat;
  members: TeamMember[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type StageStatus = "pending" | "running" | "done" | "failed" | "blocked";
export type StageFailure =
  | "source_incomplete" | "not_available" | "budget_held" | "model_error" | "invalid_output" | "call_limit"
  /** The worker running the stage stopped before recording a result (lease expired). */
  | "interrupted";

export interface StageState {
  status: StageStatus;
  attempts: number;
  failure?: StageFailure;
  retryable?: boolean;
}

export type TaskState = "working" | "done" | "partial";

export interface Citation {
  sourceId: string;
  revision: string;
  authorId: AccountId;
  createdAt: string;
  quote: string;
  relation: string;
  reference?: string;
  link: string;
}

/** One tracked request as the team reports it. State and reasons come from evaluateRequest. */
export interface ReportItem {
  itemId: string;
  kind: RequestKind;
  deliverable: string;
  state: RequestState | "unknown";
  reasons: StateReason[];
  outcome: Outcome | null;
  requesterId: AccountId;
  owners: AccountId[];
  link: string;
  references: string[];
  citations: Citation[];
  question: string | null;
}

export type QaVerdict = "pass" | "fail" | "unverified";

/** Structured QA return: test results and presence of materials, each with citations. */
export interface QaResult {
  verdict: QaVerdict;
  tests: ReportItem[];
  materials: ReportItem[];
}

export interface SourceBasis {
  policyVersion: string;
  sources: { sourceId: string; revision: string }[];
}

/** Everything the QA stage hands to the PM. Stored on the task so a PM retry needs no Jira read. */
export interface QaStageOutput {
  result: QaResult;
  items: ReportItem[];
  basis: SourceBasis;
  modelVersion: string;
}

export interface ReleaseTask {
  taskId: string;
  rootTaskId: string;
  parentTaskId: null;
  installationId: string;
  ownerAccountId: AccountId;
  teamId: string;
  projectId: string;
  issueId: string;
  issueKey: string;
  origin: "chat" | "shortcut";
  inputVersion: string;
  state: TaskState;
  stages: { qa: StageState; pm: StageState };
  delegationPath: TeamRole[];
  /** External model calls made under this root task, retries included. */
  modelCalls: number;
  qa?: QaStageOutput;
  reportId?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type Readiness = "ready" | "not_ready" | "cannot_verify";
export type ReadinessReason =
  | "qa_unavailable" | "qa_failed" | "qa_unverified" | "unresolved_requests" | "no_release_approval";

/** Creation-time record. Opening it re-checks access and source versions. */
export interface ReleaseReport {
  reportId: string;
  installationId: string;
  ownerAccountId: AccountId;
  teamId: string;
  taskId: string;
  rootTaskId: string;
  projectId: string;
  issueId: string;
  issueKey: string;
  format: ReportFormat;
  readiness: Readiness;
  reasons: ReadinessReason[];
  summary: string | null;
  author: { role: "pm"; modelVersion: string | null };
  qa: QaResult | null;
  qaFailure?: StageFailure;
  items: ReportItem[];
  basis: SourceBasis | null;
  createdAt: string;
}

export interface RoomMessage {
  messageId: string;
  installationId: string;
  teamId: string;
  sequence?: number;
  sender: "user" | TeamRole;
  kind: "instruction" | "reply" | "progress" | "result" | "report";
  text: string;
  /** Set on messages derived from Jira content; used to re-check access on read. */
  issueId?: string;
  taskId?: string;
  reportId?: string;
  createdAt: string;
}

/** Unique claim used for idempotency keys and same-target de-duplication. */
export interface ClaimRecord {
  installationId: string;
  ownerAccountId: AccountId;
  key: string;
  body: string;
  taskId?: string;
  teamId?: string;
  messageId?: string;
  replyId?: string;
  createdAt: string;
}

// --- Ports ---------------------------------------------------------------------------------------

/** Persistence port. Every put is a conditional write on `version` (null = must not exist). */
export interface ReleaseTeamStore {
  getTeamById(installationId: string, teamId: string): Promise<ReleaseTeam | null>;
  getTeam(installationId: string, ownerAccountId: AccountId, projectId: string): Promise<ReleaseTeam | null>;
  listTeams(installationId: string, ownerAccountId: AccountId): Promise<ReleaseTeam[]>;
  putTeam(team: ReleaseTeam, expectedVersion: number | null): Promise<boolean>;
  getTask(installationId: string, taskId: string): Promise<ReleaseTask | null>;
  putTask(task: ReleaseTask, expectedVersion: number | null): Promise<boolean>;
  listTasks(installationId: string, teamId: string): Promise<ReleaseTask[]>;
  /** Atomically creates the claim; false when the key already exists. */
  claim(record: ClaimRecord): Promise<boolean>;
  getClaim(installationId: string, ownerAccountId: AccountId, key: string): Promise<ClaimRecord | null>;
  appendMessage(message: RoomMessage): Promise<RoomMessage>;
  listMessages(installationId: string, teamId: string): Promise<RoomMessage[]>;
  getReport(installationId: string, reportId: string): Promise<ReleaseReport | null>;
  putReport(report: ReleaseReport): Promise<boolean>;
}

/** Jira read port, always evaluated as the given account. Null means not available. */
export interface JiraReader {
  canBrowseProject(accountId: AccountId, installationId: string, projectId: string): Promise<boolean>;
  canViewIssue(accountId: AccountId, installationId: string, issueId: string): Promise<boolean>;
  readIssue(accountId: AccountId, ref: { installationId: string; issueKey: string }): Promise<IssueFacts | null>;
  /** The admin-published policy version shared with the project team (MVP §6). */
  effectivePolicy(installationId: string, projectId: string): Promise<RequestPolicy>;
}

export interface PmOpenItem {
  itemId: string;
  kind: RequestKind;
  deliverable: string;
  state: ReportItem["state"];
  reasons: StateReason[];
  owners: AccountId[];
}

export interface PmQaSummary {
  itemId: string;
  deliverable: string;
  state: ReportItem["state"];
  outcome: Outcome | null;
}

export interface PmInput {
  issueKey: string;
  format: ReportFormat;
  /** Decided by code. The PM model writes prose and questions only. */
  readiness: Readiness;
  reasons: ReadinessReason[];
  qa: { verdict: QaVerdict; tests: PmQaSummary[]; materials: PmQaSummary[] };
  open: PmOpenItem[];
}

export interface PmOutput {
  summary: string;
  questions: { itemId: string; text: string }[];
}

/** PM model port. Output is untrusted and validated; it has no tools and cannot delegate. */
export interface PmSynthesizer {
  role: string;
  modelVersion: string;
  synthesize(input: PmInput): Promise<unknown>;
}

export interface Clock {
  now(): string;
}

export interface IdSource {
  next(prefix: string): string;
}

export interface ReleaseReviewJob {
  installationId: string;
  taskId: string;
  rootTaskId: string;
}

/** Run-engine port: queues background work (Forge async events in production). */
export interface RunEnginePort {
  enqueue(job: ReleaseReviewJob): Promise<void>;
}

export interface ReleaseReviewLimits {
  /** External model calls per root task, retries included. */
  maxModelCalls: number;
  /** Attempts per stage, the first run included. */
  maxStageAttempts: number;
  maxDelegationDepth: number;
  timeoutMs: number;
}

export interface ReleaseTeamDeps {
  store: ReleaseTeamStore;
  reader: JiraReader;
  qa: Interpreter;
  pm: PmSynthesizer;
  budget: BudgetPort;
  clock: Clock;
  ids: IdSource;
  runs: RunEnginePort;
  limits?: Partial<ReleaseReviewLimits>;
  /**
   * Why the most recent model call was refused before dispatch (access lost or the shared
   * budget commit failed), or null. Lets the worker record a precise, non-model failure.
   */
  refusal?: () => "not_available" | "budget_held" | null;
}

export type ErrorCode =
  | "INVALID_INPUT" | "NOT_AVAILABLE" | "VERSION_CONFLICT" | "BUDGET_HELD" | "SOURCE_INCOMPLETE";

export type HandlerResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ErrorCode; retryable: boolean; safeMessage: string };
