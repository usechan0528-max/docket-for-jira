import type { Area, CallerContext, HandlerResult } from "../guardian/types.js";

export type { Area, CallerContext, HandlerResult };

/** A control target. The installation scope is the Emergency Stop. */
export type ControlTarget =
  | { kind: "task"; taskId: string }
  | { kind: "agent"; agentId: string }
  | { kind: "team"; teamId: string }
  | { kind: "area"; area: Area }
  | { kind: "installation" };

export type ControlCommand = "pause" | "resume" | "terminate" | "emergency_stop" | "emergency_resume";
export type CallKind = "model" | "tool" | "write" | "notify" | "guardian";

/** Snapshot of open work supplied by the run engine (P16 execution ledger). */
export interface WorkItem {
  taskId: string;
  rootTaskId: string;
  agentId: string;
  teamId: string;
  area: Area;
  ownerAccountId: string;
  origin: "user" | "schedule" | "event";
  enqueuedAt: number;
  state: "queued" | "running" | "waiting";
  approval: { approvalId: string; expiresAt: number } | null;
  inFlight: { callId: string; kind: CallKind } | null;
}

export interface ScopeControl {
  /** Optional area binding for controls over non-global job identifiers. */
  area?: Area;
  target: ControlTarget;
  state: "active" | "paused" | "terminated";
  version: number;
  /** Work enqueued at or before this time is never replayed after a resume. */
  stoppedAt: number | null;
  changedAt: number;
  changedBy: string;
}

export interface ControlState {
  installationId: string;
  /** Document version for compare-and-set writes. */
  revision: number;
  /** Increments on every control transition; carried by queued work (P16). */
  stopEpoch: number;
  scopes: Record<string, ScopeControl>;
}

export interface Reconciliation {
  callId: string;
  taskId: string;
  cancellation: "cancelled" | "completed" | "unknown";
  billing: "reserved" | "unknown" | "settled" | "none";
  /** check_jira: a write or notice may have reached Jira; compare before any retry. */
  externalEffect: "none" | "check_jira";
}

/** Run-engine port. Cancellation is best effort; resubmission is explicit only. */
export interface ExecutionPort {
  openWork(installationId: string): WorkItem[];
  cancel(callIds: string[]): Record<string, "cancelled" | "completed" | "unknown">;
  resubmit(taskId: string, at: number): void;
}

export interface DirectoryPort {
  teamArea(teamId: string): Area | null;
  agentArea(agentId: string): Area | null;
}

/** Current policy check on resume. Null work means the whole installation. */
export interface ControlPolicyPort {
  allows(work: WorkItem | null): { ok: boolean; reason?: string };
}

/** P17 port used on resume and for reconciliation. */
export interface ControlBudgetPort {
  canResume(work: WorkItem | null): { ok: boolean; reason?: string };
  billingStatus(callId: string): Reconciliation["billing"];
}

export interface ControlStore {
  get(installationId: string): Promise<ControlState>;
  /** Compare-and-set on revision. */
  put(state: ControlState, expectedRevision: number): Promise<boolean>;
  getReplay(key: string): Promise<{ signature: string; data: unknown } | undefined>;
  putReplay(key: string, value: { signature: string; data: unknown }): Promise<void>;
}

/** Safety Engine incident as stored for Agent Activity and Safety Center. */
export interface IncidentRecord {
  incidentId: string;
  version: number;
  area: Area;
  rootTaskId: string;
  taskId: string;
  agentId: string;
  teamId: string;
  causePath: string[];
  ruleId: string;
  source: "rule" | "guardian";
  action: "denied" | "held" | "paused" | "isolated" | "alerted" | "recorded";
  recoveryActor: "owner" | "project_admin" | "jira_admin" | "approver" | "none";
  status: "open" | "resolved";
  occurredAt: number;
  taskAiAccess: "allowed" | "blocked";
  guardianCost: number | null;
  evidence: { sourceId: string; visibility: "shared" | "restricted" }[];
}

export interface IncidentPort {
  list(installationId: string): IncidentRecord[];
}

/** Rechecks the viewer's current access to the incident's issue and task at read time. */
export interface IncidentAccessPort {
  canView(ctx: CallerContext, incident: IncidentRecord): boolean;
}

export interface UsageEntry {
  callId: string;
  area: Area;
  rootTaskId: string;
  kind: "model" | "tool" | "guardian";
  model: string | null;
  startedAt: number;
  endedAt: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  status: "reserved" | "unknown" | "settled";
  reservedCost: number;
  /** Metered cost recorded at settlement. */
  settledCost: number | null;
  /** Cost confirmed by provider billing. Null until known; never shown as 0. */
  confirmedCost: number | null;
}

export interface PriceEntry {
  model: string;
  inputRate: number;
  outputRate: number;
  currency: string;
  asOf: string;
}

export interface UsageLimit {
  scope: string;
  period: "day" | "week" | "month";
  calls?: number;
  cost?: number;
}

export interface UsagePort {
  currency: string;
  entries(installationId: string): UsageEntry[];
  prices(installationId: string): PriceEntry[];
  limits(installationId: string): UsageLimit[];
}
