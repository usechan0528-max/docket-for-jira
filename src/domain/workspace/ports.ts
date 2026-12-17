import type { DerivedRecord, Instant, TeamInfo } from "./types.js";

/** Personal storage area. Shaped like Track A's forge/storage Scope with area "personal". */
export interface PersonalScope {
  installationId: string;
  area: "personal";
  ownerId: string;
}

export interface ActivityEntry {
  commandId: string;
  actor: string;
  action: string;
  /** Hash of the request body; a replay with another body is rejected. */
  signature: string;
  version: number;
  at: Instant;
}

/** Versioned record whose value and activity entry are committed together. */
export interface Revision<T> {
  version: number;
  value: T;
  history: ActivityEntry[];
}

export interface Change<T> {
  commandId: string;
  actor: string;
  action: string;
  signature: string;
  at: Instant;
  value: T;
}

/**
 * Compare-and-set record store. commit throws Error("VERSION_CONFLICT") or
 * Error("IDEMPOTENCY_CONFLICT"); any other error is treated as WRITE_UNKNOWN.
 * A commit whose commandId is already in history returns the stored revision.
 */
export interface RecordStore {
  read<T>(scope: PersonalScope, resource: string): Promise<Revision<T> | null>;
  commit<T>(scope: PersonalScope, resource: string, expectedVersion: number, change: Change<T>): Promise<Revision<T>>;
}

export interface Clock {
  now(): Instant;
}

/** Fresh, server-side team facts. Never taken from the client. */
export interface TeamDirectory {
  team(installationId: string, teamId: string): Promise<TeamInfo | null>;
  personalTeams(installationId: string, ownerId: string): Promise<readonly TeamInfo[]>;
}

/** Stops in-flight runs, scheduled AI jobs and pending reports that use a task. */
export interface RunControl {
  stopTask(scope: PersonalScope, taskId: string, reason: "access_revoked" | "task_deleted"): Promise<void>;
}

/** Store of AI-derived results with a reverse index from task to result. */
export interface DerivedLedger {
  put(scope: PersonalScope, record: DerivedRecord): Promise<void>;
  /** Marks every result that used the task as invalidated; returns how many changed. */
  invalidateTask(scope: PersonalScope, taskId: string): Promise<number>;
  list(scope: PersonalScope): Promise<DerivedRecord[]>;
}
