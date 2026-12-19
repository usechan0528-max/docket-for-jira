/**
 * Request engine types (P14). These are local to Track B until Track A merges the
 * shared fact contracts into src/contracts.ts; see docs/handoff/track-b-request-engine.md.
 */

export type AccountId = string;

/** Jira status category. A status never decides a request by itself. */
export type StatusCategory = "new" | "indeterminate" | "done";

export type SourceVisibility = "public" | "restricted";

export interface SourceBlock {
  /** Quote and code blocks never create new requests and are never sent to the model. */
  kind: "text" | "quote" | "code";
  text: string;
}

/** One issue description or comment as collected from Jira (normalised by the evidence adapter). */
export interface SourceRecord {
  id: string;
  issueId: string;
  kind: "description" | "comment" | "title";
  revision: string;
  authorId: AccountId;
  createdAt: string;
  visibility: SourceVisibility;
  blocks: readonly SourceBlock[];
  /** Account IDs mentioned explicitly in this source. The only basis for responder identity. */
  mentions: readonly AccountId[];
  /** URLs and attachment IDs actually present in this source. */
  references: readonly string[];
  /** Set when Docket itself posted the comment; such comments never create requests. */
  appAuthored?: { dispatchId: string };
}

export interface IssueFacts {
  installationId: string;
  projectId: string;
  issueId: string;
  issueKey: string;
  status: { name: string; category: StatusCategory };
  sources: readonly SourceRecord[];
  /** False when any page or stage failed; new results must not be published. */
  complete: boolean;
  failedStage?: string;
  /** Monotonic issue version (for example the Jira updated timestamp in ms). Used to reject late results. */
  sourceVersion?: number;
}

export interface RequestPolicy {
  version: string;
  /**
   * Version of the free-text instructions the model sees. Structured rule changes keep it,
   * so their previews and re-analysis reuse the validated interpretation without model calls.
   * Defaults to `version`.
   */
  instructionsVersion?: string;
  /** Published free-text project instructions, sent to the model as data (never as permissions). */
  instructionsText?: string;
  rules?: PolicyRules;
}

/** Structured, code-enforced rules (the only kind the first integration supports). */
export interface PolicyRules {
  /**
   * Answer or review requests whose deliverable contains one of these words (case-insensitive)
   * are fulfilled only by a reply that includes a real link or attachment ("Require a report
   * link for QA results").
   */
  requireLinkFor?: readonly string[];
}

export type RequestKind = "approval" | "delivery" | "answer" | "action" | "promise" | "review";
export type Assignment = "single" | "any" | "all" | "role" | "unknown";

/** What the model proposes for a request. Never trusted until validated. */
export interface RequestCandidate {
  sourceId: string;
  revision: string;
  /** Position of the request unit inside its source; part of the stable request ID. */
  unit: number;
  /** Exact substring of the sanitised source text. */
  quote: string;
  kind: RequestKind;
  assignment: Assignment;
  responderIds: readonly AccountId[];
  role?: string;
  /** Short English label of the required result. */
  deliverable: string;
  target?: { subject?: string; version?: string };
  /** Explicit due date (YYYY-MM-DD) stated in the request. */
  dueDate?: string;
}

export type ClaimRelation =
  | "fulfillment" | "acknowledgement" | "promise" | "rejection"
  | "conditional" | "withdrawal" | "third_party_claim" | "unrelated";

export type Outcome = "approved" | "rejected" | "pass" | "fail" | "provided" | "answered";

/** What the model proposes about how a later source relates to a request. */
export interface ResponseClaim {
  sourceId: string;
  revision: string;
  quote: string;
  request: { sourceId: string; unit: number };
  relation: ClaimRelation;
  outcome?: Outcome;
  targetVersion?: string;
  /** URL or attachment ID the claim relies on; must exist in the source. */
  reference?: string;
  /** Scheduled date for promises. Never treated as a due date. */
  scheduledDate?: string;
}

export interface Interpretation {
  candidates: readonly RequestCandidate[];
  claims: readonly ResponseClaim[];
}

/** Sanitised source sent to the model: public, deduplicated, quote/code blocks removed. */
export interface ModelSource {
  id: string;
  revision: string;
  authorId: AccountId;
  createdAt: string;
  text: string;
  mentions: readonly AccountId[];
  references: readonly string[];
}

export interface InterpretationInput {
  issueKey: string;
  policyVersion: string;
  /** Project instructions: terminology and examples only. Server rules always win. */
  instructions?: string;
  sources: readonly ModelSource[];
}

/** Model port. The model only classifies; it has no tools and cannot post or approve. */
export interface Interpreter {
  /** Binding for previously committed request units used during interpretation. */
  acceptsCached?(value: Interpretation): boolean;
  role: string;
  modelVersion: string;
  interpret(input: InterpretationInput): Promise<Interpretation>;
}

export type BudgetReservation = { ok: true; reservationId: string } | { ok: false; reason: string };

/** P17 port: reserve before the call, settle once, release on failure. */
export interface BudgetPort {
  reserve(request: { rootTaskId: string; role: string; estimateUnits: number }): BudgetReservation;
  settle(reservationId: string, actualUnits: number): void;
  release(reservationId: string): void;
}

/** Resolves role holders at a point in time. Null means the role cannot be resolved. */
export interface RoleDirectory {
  holders(role: string, at: string): readonly AccountId[] | null;
}

export type RequestState = "waiting" | "fulfilled" | "needs_review" | "excluded";

export type EvidenceRelation = "request" | Exclude<ClaimRelation, "unrelated">;

export interface EvidenceRef {
  sourceId: string;
  revision: string;
  authorId: AccountId;
  createdAt: string;
  quote: string;
  relation: EvidenceRelation;
  outcome?: Outcome;
  reference?: string;
}

/** Validated claim with facts taken from the source, not from the model. */
export interface ClaimEvidence extends EvidenceRef {
  references: readonly string[];
  targetVersion?: string;
  scheduledDate?: string;
}

export type StateReason =
  | "responder_unknown" | "role_unresolved" | "shared_assignment"
  | "acknowledged" | "promised" | "conditional" | "rejected" | "version_mismatch"
  | "missing_reference" | "third_party_claim" | "approval_withdrawn"
  | "conflicting_evidence" | "reapproved"
  /** A reviewer decision no longer matches the current evidence or policy version. */
  | "decision_conflict"
  /** A reviewer restored the request to waiting. */
  | "reviewer_restored";

export type RiskReason =
  | "rejected" | "approval_withdrawn" | "conflicting_evidence" | "quality_failed" | "no_response";

/** Request facts before evidence is applied. */
export interface RequestBase {
  id: string;
  issueId: string;
  sourceId: string;
  unit: number;
  requesterId: AccountId;
  responderIds: readonly AccountId[];
  assignment: Assignment;
  role?: string;
  kind: RequestKind;
  deliverable: string;
  target?: { subject?: string; version?: string };
  requestedAt: string;
  due: { date: string; kind: "explicit" } | null;
  origin: EvidenceRef;
}

export interface Evaluation {
  state: RequestState;
  reasons: StateReason[];
  risks: RiskReason[];
  /** A reply is linked; independent of fulfilment. */
  replyLinked: boolean;
  /** Work result reported by the responder; independent of fulfilment. */
  outcome: Outcome | null;
  fulfilledBy: AccountId | null;
  promisedDate: string | null;
  evidence: EvidenceRef[];
}

export interface AssessedRequest extends Omit<RequestBase, "origin">, Evaluation {}

export interface DroppedClaim {
  sourceId: string;
  requestId?: string;
  reason: "author_not_responder" | "precedes_request" | "unknown_request" | "app_authored";
}

export interface ValidationError {
  code: "unknown_source" | "stale_revision" | "quote_not_in_source" | "responder_not_mentioned"
    | "invalid_assignment" | "invalid_date" | "invalid_unit" | "malformed_output" | "duplicate_unit";
  sourceId: string;
}

export type HeldReason =
  | "incomplete_collection" | "budget_unavailable" | "model_error" | "invalid_interpretation";

export interface IssueAssessment {
  installationId: string;
  projectId: string;
  issueId: string;
  issueKey: string;
  /** Jira status is reported separately and never used to decide requests. */
  jiraStatus: { name: string; category: StatusCategory };
  status: "current" | "held";
  heldReason?: HeldReason;
  failedStage?: string;
  errors: ValidationError[];
  fingerprint: string;
  policyVersion: string;
  interpreter: { role: string; modelVersion: string };
  requests: AssessedRequest[];
  dropped: DroppedClaim[];
}

export interface UsageRecord {
  role: string;
  calls: number;
  units: number;
}

export interface AnalysisResult {
  assessment: IssueAssessment;
  usage: UsageRecord;
  reused: boolean;
}
