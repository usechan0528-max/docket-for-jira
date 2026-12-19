import type { ChangeKind } from "../../domain/requests/views.js";
import type { IssueAssessment, IssueFacts, RequestState, StatusCategory } from "../../domain/requests/types.js";

/** One row of the paged Jira issue listing used for discovery and reconciliation. */
export interface IssueSummary {
  issueId: string;
  issueKey: string;
  projectId: string;
  statusCategory: StatusCategory;
  updatedAt: string;
  labels: readonly string[];
}

export type IssueFetch =
  | { kind: "facts"; facts: IssueFacts; labels: readonly string[] }
  /** Deleted, forbidden and missing are indistinguishable (NOT_AVAILABLE). */
  | { kind: "unavailable" }
  | { kind: "moved"; projectId: string };

/** Read-only Jira port. The runtime never writes to Jira. */
export interface ProjectJiraPort {
  listIssues(projectId: string, cursor: string | null): Promise<{ issues: readonly IssueSummary[]; next: string | null }>;
  getIssue(issueId: string): Promise<IssueFetch>;
}

export interface StoredResult {
  assessment: IssueAssessment;
  sourceVersion: number;
  resultVersion: number;
}

export interface ActivityRow {
  /** requestId@resultVersion: one row per request per confirmed result version. */
  id: string;
  projectId: string;
  issueId: string;
  requestId: string;
  change: ChangeKind;
  from: RequestState | "new";
  to: RequestState | "removed";
  resultVersion: number;
  policyVersion: string;
  at: string;
  actor: "agent";
}

export type CommitResult = { ok: true; resultVersion: number } | { ok: false; reason: "version_conflict" };

/**
 * Result store port. commit writes the result and its activity rows together or not at all,
 * conditional on the expected result version (0 for the first result).
 */
export interface ResultStore {
  get(issueId: string): Promise<StoredResult | null>;
  commit(input: {
    issueId: string;
    expectedResultVersion: number;
    result: { assessment: IssueAssessment; sourceVersion: number };
    activity: ReadonlyArray<Omit<ActivityRow, "id" | "resultVersion">>;
  }): Promise<CommitResult>;
  /** Removes the result and its activity (deleted, moved or no longer readable). */
  remove(issueId: string): Promise<void>;
  /** Purge only the observed version, retaining the source watermark for late workers. */
  withhold?(issueId: string, expectedVersion: number, sourceVersion: number): Promise<boolean>;
  list(): Promise<StoredResult[]>;
  activity(): Promise<ActivityRow[]>;
}

/** Realtime refresh signal. Carries no issue content, quotes or counts. */
export interface RefreshSignals {
  publish(signal: { projectId: string; resultVersion: number }): void;
}

export type IssuePhase = "pending" | "current" | "stale" | "held" | "failed" | "excluded";

export type RuntimeEvent = {
  eventId: string;
  type: "issue_created" | "issue_updated" | "comment_changed" | "issue_deleted" | "issue_moved" | "access_changed";
  issueId: string;
};

export type AnalyzeOutcome =
  | "committed" | "unchanged" | "rejected_stale" | "discarded" | "stopped" | "held" | "failed"
  | "excluded" | "removed" | "conflict";

export type RuntimeState = "disabled" | "paused" | "limit_reached" | "check_failed" | "initializing" | "manual" | "active";

export interface RuntimeStatus {
  state: RuntimeState;
  /** All applicable reasons; pause is listed before the limit. */
  reasons: RuntimeState[];
  discovering: boolean;
  counts: Record<IssuePhase, number>;
  /** current + pending + held + failed + stale. Excluded and unreadable issues are not targets. */
  targetTotal: number;
  /** True only after a full listing pass with nothing pending, stale, held or failed. */
  complete: boolean;
  lastCheckedAt: string | null;
  /** When the latest full check could not list the project; null once a pass completes again. */
  checkFailedAt: string | null;
}
