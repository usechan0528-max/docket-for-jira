/**
 * Personal workspace types (P12, P13). Local to Track B until Track A merges shared
 * contracts; see docs/handoff/track-b-workspace-tasks.md for the mapping.
 */

/** Calendar date YYYY-MM-DD, interpreted in the owner's time zone. */
export type IsoDate = string;
/** ISO-8601 instant with an explicit offset or Z. */
export type Instant = string;
/** Wall-clock time HH:MM in the owner's time zone. */
export type ClockTime = string;

/** Server-derived caller context. Never deserialised from the bridge payload. */
export interface CallerContext {
  installationId: string;
  accountId: string;
  /** Jira profile time zone; UTC is assumed (and reported) when missing or invalid. */
  timeZone?: string;
}

/** Mutation envelope (docs/API_SPEC.md). expectedVersion is omitted only on first creation. */
export interface Mutation<I> {
  requestId: string;
  idempotencyKey: string;
  expectedVersion?: number;
  input: I;
}

export type ErrorCode = "INVALID_INPUT" | "NOT_AVAILABLE" | "VERSION_CONFLICT" | "WRITE_UNKNOWN";

export interface Failure {
  ok: false;
  code: ErrorCode;
  requestId: string;
  retryable: boolean;
  safeMessage: string;
}

export type Result<T> = { ok: true; requestId: string; data: T } | Failure;

export type TaskStatus = "open" | "done" | "deleted";
export type PriorityLevel = "highest" | "high" | "medium" | "low" | "lowest";
export type OccurrenceStatus = "open" | "done" | "skipped";

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Recurrence {
  freq: "daily" | "weekly" | "monthly";
  interval: number;
  until?: IsoDate;
  count?: number;
}

export interface TimeEntry {
  id: string;
  /** Timer and manual entries stay distinguishable. */
  source: "manual" | "timer";
  start: Instant;
  end: Instant;
}

/** Ordinary user-set reminder. Independent of AI access and never revoked with it. */
export interface Reminder {
  id: string;
  at: Instant;
}

export interface Attachment {
  id: string;
  name: string;
  objectKey: string;
}

/** Planned time block on the task date (and on each recurrence date). */
export interface TimeBlock {
  time: ClockTime;
  minutes: number;
}

export type AiAccessMode = "none" | "default_team" | "teams" | "agents";

export interface AiAccess {
  mode: AiAccessMode;
  /** Personal teams allowed in default_team / teams modes. */
  teamIds: string[];
  /** Agents allowed in agents mode. */
  agentIds: string[];
  /** Notes and attachments are excluded until separately allowed. */
  fields: { notes: boolean; attachments: boolean };
  /** When each team was granted access; members who joined later need consent. */
  grantedAt: Record<string, Instant>;
  /** "teamId/agentId" pairs consented for members who joined after the grant. */
  consents: string[];
}

export interface PersonalTask {
  id: string;
  installationId: string;
  ownerId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: PriorityLevel | null;
  startDate: IsoDate | null;
  dueDate: IsoDate | null;
  dueTime: ClockTime | null;
  estimateMinutes: number | null;
  tags: string[];
  checklist: ChecklistItem[];
  recurrence: Recurrence | null;
  occurrences: Record<IsoDate, OccurrenceStatus>;
  block: TimeBlock | null;
  notes: string;
  attachments: Attachment[];
  reminders: Reminder[];
  timeEntries: TimeEntry[];
  timer: { startedAt: Instant } | null;
  access: AiAccess;
  /** Bumped on every access change; derived results carry the version they used. */
  accessVersion: number;
  /** Jira issue created from this task (Convert to Jira); merged, never counted twice. */
  jiraIssueId: string | null;
  /** Key of the converted issue and the conversion dispatch ID, set together with jiraIssueId. */
  jiraIssueKey?: string;
  jiraConversionId?: string;
  /** Evidence links from accepted or merged AI candidates. */
  links: { issueIds: string[]; requestIds: string[]; candidateIds: string[] };
  /** Monotonic counter for deterministic child IDs. */
  seq: number;
  createdAt: Instant;
  updatedAt: Instant;
  /**
   * Recorded due values in time order (P15). The first entry is the due state at creation; later entries
   * are actual changes, including removal (null). Absent on tasks written before it was recorded.
   */
  dueHistory?: DueChange[];
  /** True when recording began after creation on an already-edited task: its first due value is unknown. */
  dueHistoryPartial?: boolean;
}

/** One recorded due-date value. */
export interface DueChange {
  at: Instant;
  dueDate: IsoDate | null;
  dueTime: ClockTime | null;
}

/** Owner view returned by handlers. */
export interface TaskView extends PersonalTask {
  version: number;
  trackedMinutes: number;
}

export interface TeamMember {
  agentId: string;
  role: "leader" | "member";
  joinedAt: Instant;
}

export interface TeamInfo {
  teamId: string;
  installationId: string;
  ownerId: string;
  scope: "personal" | "shared";
  active: boolean;
  members: readonly TeamMember[];
}

export interface AiPrincipal {
  agentId: string;
  teamId: string;
}

export type AiDenyReason =
  | "task_unavailable" | "no_ai_access" | "team_unavailable" | "not_a_member"
  | "team_not_allowed" | "agent_not_allowed" | "consent_required" | "field_protected";

export type AiDecision = { allowed: true; reason: "allowed" } | { allowed: false; reason: AiDenyReason };

/** What an allowed agent may see of a task. Notes and attachments only when allowed. */
export interface AiTaskView {
  taskId: string;
  accessVersion: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: PriorityLevel | null;
  startDate: IsoDate | null;
  dueDate: IsoDate | null;
  tags: string[];
  checklist: Array<{ text: string; done: boolean }>;
  estimateMinutes: number | null;
  recurrence: Recurrence | null;
  notes?: string;
  attachments?: Array<{ id: string; name: string }>;
}

export type DerivedKind = "run" | "search" | "report" | "learning" | "guardian" | "cache" | "count";

/** Anything AI produced from personal tasks: run outputs, search hits, reports, learning, Guardian input, caches, counts. */
export interface DerivedRecord {
  id: string;
  kind: DerivedKind;
  consumer: { teamId: string; agentId?: string };
  inputs: Array<{ taskId: string; accessVersion: number }>;
  value: unknown;
  invalidated?: boolean;
}

export interface SmartList {
  id: string;
  name: string;
  /** TaskFilters (see views.ts); validated on save. */
  filters: Record<string, string[]>;
}

/** Owner-only My Tasks preferences. Never shared with teams. */
export interface MyWorkPreferences {
  lastView: "list" | "board" | "calendar" | "timeline";
  sort: "recommended" | "manual";
  manualOrder: string[];
  excludedProjectIds: string[];
  projectImportance: Record<string, number>;
  capacityMinutes: number;
  smartLists: SmartList[];
  /** My Day plan; only valid on its own date in the owner's time zone. */
  myDay: { date: IsoDate; itemIds: string[] } | null;
}

export interface WorkspaceSettings {
  defaultTeamId: string | null;
  preferences?: MyWorkPreferences;
}

export type CandidateStatus = "pending" | "accepted" | "merged" | "ignored";

/** Personal work item proposed by AI with evidence. Not confirmed until the owner accepts or merges it. */
export interface TaskCandidate {
  id: string;
  title: string;
  evidence: Array<{ issueId: string; projectId?: string; requestId?: string; quote: string }>;
  suggestedDueDate?: IsoDate;
  status: CandidateStatus;
  taskId?: string;
  proposedAt: Instant;
}
