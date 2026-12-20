/**
 * Guardian (P18) contracts. Guardian is an optional, event-driven reviewer for ambiguous
 * incidents. It never executes work, approves, changes permissions or writes to Jira:
 * it only returns recommendations that the Safety Engine (P16) may enforce.
 */

export const GUARDIAN_MODES = ["off", "observe", "alert", "intervene", "protect"] as const;
export type GuardianMode = (typeof GUARDIAN_MODES)[number];
export type Recommendation = Exclude<GuardianMode, "off">;
export type Sensitivity = "low" | "standard" | "high";
export type ReportChannel = "activity" | "owner" | "leader";

/** Isolation boundary: the shared project team area or one person's private area. */
export type Area =
  | { installationId: string; kind: "project"; projectId: string }
  | { installationId: string; kind: "personal"; ownerAccountId: string };

export interface GuardianLimits {
  /** Ceiling for one review, in integer micro-units of the ledger currency. */
  maxCostPerReview: number;
  maxConcurrent: number;
  timeoutMs: number;
  /** Consecutive failures before Guardian alone is isolated. */
  isolateAfterFailures: number;
  /** Warnings (alert and above) per area per hour before Guardian is isolated. */
  isolateAfterAlerts: number;
}

export interface GuardianSettings {
  mode: GuardianMode;
  sensitivity: Sensitivity;
  extraRules: string[];
  reporting: ReportChannel;
  limits: GuardianLimits;
}

export type AdjustableField = "mode" | "sensitivity" | "extraRules" | "reporting" | "limits";
export type OverrideLevel = "project" | "personal";

/** Managed by the Jira administrator; applies to every existing and future team. */
export interface InstallationGuardianPolicy {
  version: number;
  settings: GuardianSettings;
  adjustable: Record<OverrideLevel, AdjustableField[]>;
}

export interface GuardianOverrideSettings {
  mode?: GuardianMode;
  sensitivity?: Sensitivity;
  extraRules?: string[];
  reporting?: ReportChannel;
  limits?: Partial<GuardianLimits>;
}

/** A project administrator's or an individual's adjustment inside the installation ceiling. */
export interface GuardianOverride {
  version: number;
  settings: GuardianOverrideSettings;
}

export interface EffectiveGuardianPolicy extends GuardianSettings {
  /** Composite version, e.g. "i3" or "i3.o2". Part of the review reuse key. */
  version: string;
  area: Area;
}

export type IncidentSignal = "purpose_drift" | "unsupported_agreement" | "decision_conflict";
export type IncidentOrigin = "user" | "schedule" | "jira" | "app" | "guardian";

export interface IncidentEvidence {
  sourceId: string;
  revision: string;
  visibility: "shared" | "restricted";
  /** Minimal excerpt; only shared excerpts ever reach the reviewer. */
  excerpt: string;
}

/** One incident version produced by the Safety Engine and the common analysis (P16, P19). */
export interface IncidentEvent {
  incidentId: string;
  version: number;
  area: Area;
  teamId: string;
  agentId: string;
  taskId: string;
  rootTaskId: string;
  origin: IncidentOrigin;
  /** The P16 rule verdict. Guardian never changes it. */
  ruleOutcome: "allowed" | "denied" | "ambiguous";
  ruleId?: string;
  signals: IncidentSignal[];
  /** How many times the same decision conflict has repeated. */
  conflictRepeats?: number;
  taskAiAccess: "allowed" | "blocked";
  evidence: IncidentEvidence[];
  evidenceVersion: string;
  /** Account that explicitly asked for a Guardian review. */
  reviewRequestedBy?: string;
}

export type SkipReason = "guardian_off" | "self_event" | "ai_blocked" | "normal" | "rule_denied" | "not_ambiguous";
export type HoldReason =
  | "policy_mismatch" | "emergency_stop" | "guardian_isolated" | "access_unavailable"
  | "no_shareable_evidence" | "review_limit" | "concurrency_limit" | "unpriced" | "over_review_cap"
  | "budget_unavailable" | "timeout" | "model_error" | "invalid_output";

/** Actions the Safety Engine may take on Guardian's recommendation. */
export type SafetyAction = "record" | "alert" | "request_stop" | "request_isolation";

export interface GuardianDecision {
  reviewId: string;
  key: string;
  incidentId: string;
  incidentVersion: number;
  recommendation: Recommendation | "none";
  /** What the model proposed before the mode ceiling was applied. */
  proposed: Recommendation | "none";
  reason: string;
  sourceIds: string[];
  policyVersion: string;
  permissionVersion: string;
  modelVersion: string;
  trigger: "auto" | "explicit";
  decidedAt: number;
  cost: number | null;
}

export interface Enforcement {
  submitted: boolean;
  accepted: boolean;
  reason?: string;
}

export type GuardianOutcome =
  | { kind: "skipped"; reason: SkipReason }
  | { kind: "human_review"; reason: HoldReason }
  | { kind: "reviewed"; reused: boolean; decision: GuardianDecision; enforcement: Enforcement };

export interface GuardianResult {
  ruleOutcome: IncidentEvent["ruleOutcome"];
  outcome: GuardianOutcome;
}

/** Activity entry kept per area. Holds IDs, versions and model reasons only, no excerpts. */
export interface GuardianRecord {
  area: Area;
  incidentId: string;
  incidentVersion: number;
  rootTaskId: string;
  at: number;
  kind: "reviewed" | "human_review";
  reason: HoldReason | null;
  recommendation: Recommendation | "none" | null;
  cost: number | null;
}

export interface ReviewerInput {
  incidentId: string;
  incidentVersion: number;
  ruleId: string | null;
  signals: IncidentSignal[];
  policy: { mode: GuardianMode; sensitivity: Sensitivity; extraRules: string[] };
  evidence: { sourceId: string; revision: string; excerpt: string }[];
}

/** Model port. The output is untrusted and validated before use. */
export interface GuardianReviewer {
  readonly modelVersion: string;
  /** Maximum cost for this input in micro-units, or null when it cannot be priced. */
  quote(input: ReviewerInput): number | null;
  review(input: ReviewerInput): Promise<{ output: unknown; actualCost: number | null }>;
}

/**
 * P17 port for the Guardian sub-limit. Must reserve every applicable scope at once. A
 * persistent ledger may answer asynchronously; the reservation is committed before the call.
 */
export interface GuardianBudgetPort {
  reserve(request: {
    callId: string; rootTaskId: string; area: Area; maxCost: number; now: number; guardian: true;
  }): GuardianReservation | Promise<GuardianReservation>;
  /** Settle once; null keeps the reservation as unknown until reconciled. */
  settle(callId: string, actualCost: number | null): void | Promise<void>;
  /** Return a reservation for a call that was never dispatched. */
  release(callId: string): void | Promise<void>;
}
export type GuardianReservation = { ok: true } | { ok: false; reason: string };

export interface SafetyRecommendation {
  reviewId: string;
  incidentId: string;
  incidentVersion: number;
  area: Area;
  teamId: string;
  agentId: string;
  taskId: string;
  rootTaskId: string;
  action: SafetyAction;
  reason: string;
  sourceIds: string[];
}

/** P16 port. Only the Safety Engine enforces; it may refuse any recommendation. */
export interface SafetyEnginePort {
  isStopped(area: Area): boolean;
  submit(recommendation: SafetyRecommendation): { accepted: boolean; reason?: string };
}

/** Current permission version for the incident's task, or null when unknown or revoked. */
export interface GuardianAccessPort {
  permissionVersion(area: Area, event: IncidentEvent): string | null;
}

export interface Clock {
  now(): number;
}

export interface GuardianHealth {
  consecutiveFailures: number;
  isolated: boolean;
  isolatedAt: number | null;
}

/** Storage port. Every read and write is scoped to one area. */
export interface GuardianStore {
  /** Persistent hosts must arbitrate across workers before reserving a review. */
  acquireSlot?(callId:string, limit:number):Promise<null | (()=>Promise<void>)>;
  getDecision(area: Area, key: string): Promise<GuardianDecision | undefined>;
  putDecision(area: Area, key: string, decision: GuardianDecision): Promise<void>;
  attempts(area: Area, incidentId: string, version: number, trigger: "auto" | "explicit"): Promise<number>;
  addAttempt(area: Area, incidentId: string, version: number, trigger: "auto" | "explicit"): Promise<void>;
  appendRecord(record: GuardianRecord): Promise<void>;
  listRecords(area: Area): Promise<GuardianRecord[]>;
  updateHealth?(reduce:(current:GuardianHealth)=>GuardianHealth):Promise<GuardianHealth>;
  health(): Promise<GuardianHealth>;
  setHealth(health: GuardianHealth): Promise<void>;
}

/** Server-derived caller context. Never taken from the client payload. */
export interface CallerContext {
  installationId: string;
  accountId: string;
  jiraAdmin: boolean;
  projectAdminOf: readonly string[];
}

export type ErrorCode =
  | "INVALID_INPUT" | "NOT_AVAILABLE" | "VERSION_CONFLICT" | "APPROVAL_REQUIRED"
  | "BUDGET_HELD" | "STOPPED" | "SOURCE_INCOMPLETE" | "WRITE_UNKNOWN";

export type HandlerResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ErrorCode; requestId: string; retryable: boolean; safeMessage: string };

export function areaKey(area: Area): string {
  return area.kind === "project"
    ? JSON.stringify([area.installationId, "project", area.projectId])
    : JSON.stringify([area.installationId, "personal", area.ownerAccountId]);
}

export function failure(code: ErrorCode, requestId: string, safeMessage: string, retryable = false):
    HandlerResult<never> {
  return { ok: false, code, requestId, retryable, safeMessage };
}
