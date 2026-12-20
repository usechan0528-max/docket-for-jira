/**
 * Personal task feed for Track C (Knowledge, Memory, Insights, Coach, Overview).
 *
 * Contract
 * - Read-only. Server-internal: call it from a Track C host with the server-derived Caller; never
 *   expose it to the bridge with a client-chosen account.
 * - Owner-only: returns only the caller's own personal tasks and time entries.
 * - AI consent per task: a task appears only while its owner shares it with AI
 *   (`access.mode !== "none"`). With `principal`, the stricter per-agent decision
 *   (team membership, grant time, consent) applies. Notes and attachments appear only when
 *   the owner allowed those fields. Deleted tasks never appear.
 * - Revocation is immediate: every call re-reads the tasks, so a revoked task disappears and
 *   `counts` and `fingerprint` are recomputed from the items still shared. Nothing is cached.
 *   Consumers must drop any data for a task that is no longer returned and must re-key
 *   derived results on `fingerprint` (it changes on any edit, access change or removal).
 * - `counts` cover every shared task (not just the page or `since` window).
 * - Paging: items sorted by (updatedAt, taskId); `cursor` is opaque. `since` (ISO instant)
 *   keeps items updated at or after it.
 * - Jira links of converted tasks are not included; read Jira data through Jira with the
 *   viewer's live access instead.
 */
import { createHash } from "node:crypto";
import {
  aiTaskView, decideAiAccess,
  type AiPrincipal, type AiTaskView, type Clock, type RunControl, type TaskView, type TeamDirectory
} from "../../domain/workspace/index.js";
import type { RevisionStore } from "../storage.js";
import { fail, ok, type Caller, type HostResult } from "./common.js";
import { workspaceFor } from "./workspace.js";

export interface PersonalTimeEntry {
  id: string;
  source: "manual" | "timer";
  start: string;
  end: string;
  minutes: number;
}

export type PersonalTaskFeedItem = AiTaskView & {
  /** Storage version of the task; changes on every edit. */
  version: number;
  updatedAt: string;
  createdAt: string;
  dueTime: string | null;
  planned: boolean;
  /** Overlap-merged minutes from manual and timer entries. */
  trackedMinutes: number;
  timeEntries: PersonalTimeEntry[];
  /** Owner analytics only (`ownerAnalytics`, never with a principal). Facts for Work Insights. */
  analytics?: PersonalTaskAnalytics;
};

/** One recorded due-date value. Backward-compatible contract: tasks written before it carry none. */
export type DueChange = { at: string; dueDate: string | null; dueTime: string | null };

export interface PersonalTaskAnalytics {
  /** Requests this task was linked to from accepted evidence. Their facts are read with live access. */
  requestIds: string[];
  /** Recorded due values in time order, or null when the task store has not recorded them. */
  dueHistory: DueChange[] | null;
  /** True once the task changed after creation; without dueHistory its first due date is then unknown. */
  edited: boolean;
  /** True when recording began after the task had already been edited: the first recorded value is not the original. */
  dueHistoryPartial?: boolean;
}

export interface PersonalTaskFeedCounts {
  tasks: number;
  open: number;
  done: number;
  timeEntries: number;
  trackedMinutes: number;
}

export interface PersonalTaskFeedPage {
  items: PersonalTaskFeedItem[];
  nextCursor: string | null;
  counts: PersonalTaskFeedCounts;
  /** Hash over (taskId, version, accessVersion) of every shared task. */
  fingerprint: string;
  asOf: string;
}

export interface PersonalTaskFeedQuery {
  since?: string;
  cursor?: string;
  /** 1–100, default 50. */
  limit?: number;
  /** Apply the per-agent decision for this personal-team agent. */
  principal?: AiPrincipal;
  /** For owner analytics, require at least one currently authorized recipient. */
  requireActiveGrant?: boolean;
  /** Add owner-only analytics facts. Refused together with a principal: agents never see them. */
  ownerAnalytics?: boolean;
}

function dueHistoryOf(task: TaskView): DueChange[] | null {
  const raw = (task as TaskView & { dueHistory?: unknown }).dueHistory;
  if (!Array.isArray(raw)) return null;
  const valid = raw.filter((e): e is DueChange => !!e && typeof e === "object" && typeof e.at === "string" &&
    Number.isFinite(Date.parse(e.at)) && (e.dueDate === null || typeof e.dueDate === "string") &&
    (e.dueTime === null || e.dueTime === undefined || typeof e.dueTime === "string"))
    .map(e => ({ at: e.at, dueDate: e.dueDate, dueTime: e.dueTime ?? null }));
  return valid.length === raw.length ? valid.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) : null;
}

function analyticsOf(task: TaskView): PersonalTaskAnalytics {
  return { requestIds: [...new Set(task.links?.requestIds ?? [])], dueHistory: dueHistoryOf(task),
    edited: task.version > 1 || task.updatedAt !== task.createdAt, dueHistoryPartial: task.dueHistoryPartial === true };
}

export interface PersonalTaskFeedDeps {
  revisions: RevisionStore;
  clock: Clock;
  directory: TeamDirectory;
  runs?: RunControl;
}

const encode = (key: [string, string]) => Buffer.from(JSON.stringify(key)).toString("base64url");
function decode(cursor: string): [string, string] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Array.isArray(value) && value.length === 2 && value.every(v => typeof v === "string") ? value as [string, string] : null;
  } catch { return null; }
}

const order = (a: { updatedAt: string; taskId: string }, b: { updatedAt: string; taskId: string }) =>
  a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0;

function toItem(task: TaskView): PersonalTaskFeedItem {
  return {
    ...aiTaskView(task),
    version: task.version,
    updatedAt: task.updatedAt,
    createdAt: task.createdAt, dueTime: task.dueTime, planned: task.block!==null || task.startDate!==null,
    trackedMinutes: task.trackedMinutes,
    timeEntries: task.timeEntries.map(e => ({
      id: e.id, source: e.source, start: e.start, end: e.end,
      minutes: Math.max(0, Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60_000))
    }))
  };
}

const NO_JIRA = {
  async workItems() { return { items: [], complete: false }; },
  async canRead() { return false; }
};

export async function personalTaskFeed(deps: PersonalTaskFeedDeps, caller: Caller | null,
  query: PersonalTaskFeedQuery = {}): Promise<HostResult<PersonalTaskFeedPage>> {
  try {
    if (!caller) return fail("NOT_AVAILABLE");
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return fail("INVALID_INPUT");
    if (query.since !== undefined && !Number.isFinite(Date.parse(query.since))) return fail("INVALID_INPUT");
    if (query.ownerAnalytics && query.principal) return fail("INVALID_INPUT");
    const after = query.cursor === undefined ? null : decode(query.cursor);
    if (query.cursor !== undefined && !after) return fail("INVALID_INPUT");

    const ws = workspaceFor({
      revisions: deps.revisions, clock: deps.clock, directory: deps.directory,
      runs: deps.runs ?? { async stopTask() {} }, jira: () => NO_JIRA, requests: { async requestsFor() { return []; } }
    }, caller);
    const listed = await ws.listTasks({ installationId: caller.installationId, accountId: caller.accountId }, { requestId: "task-feed" });
    if (!listed.ok) return fail(listed.code === "INVALID_INPUT" ? "INVALID_INPUT" : "NOT_AVAILABLE");

    const team = query.principal ? await deps.directory.team(caller.installationId, query.principal.teamId) : null;
    const teams = query.requireActiveGrant
      ? await deps.directory.personalTeams(caller.installationId,caller.accountId) : [];
    const shared = listed.data.items.filter(task =>
      task.ownerId === caller.accountId && task.installationId === caller.installationId && task.status !== "deleted" &&
      (query.principal ? decideAiAccess(task, query.principal, team).allowed :
        query.requireActiveGrant ? teams.some(t=>t.members.some(m=>decideAiAccess(task,
          {teamId:t.teamId,agentId:m.agentId},t).allowed)) : task.access.mode !== "none"));

    const all = shared.map(task => query.ownerAnalytics ? { ...toItem(task), analytics: analyticsOf(task) } : toItem(task)).sort(order);
    const counts: PersonalTaskFeedCounts = {
      tasks: all.length,
      open: all.filter(i => i.status === "open").length,
      done: all.filter(i => i.status === "done").length,
      timeEntries: all.reduce((n, i) => n + i.timeEntries.length, 0),
      trackedMinutes: all.reduce((n, i) => n + i.trackedMinutes, 0)
    };
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(all.map(i => [i.taskId, i.version, i.accessVersion]).sort())).digest("hex");

    const since = query.since !== undefined ? Date.parse(query.since) : null;
    const window = all.filter(i => (since === null || Date.parse(i.updatedAt) >= since) &&
      (!after || order(i, { updatedAt: after[0], taskId: after[1] }) > 0));
    const items = window.slice(0, limit);
    const last = items.at(-1);
    return ok({
      items, counts, fingerprint, asOf: listed.data.asOf,
      nextCursor: window.length > limit && last ? encode([last.updatedAt, last.taskId]) : null
    });
  } catch {
    return fail("NOT_AVAILABLE");
  }
}
