import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  createWorkspace,
  type Clock, type JiraWorkPort, type RequestSourcePort, type Result, type RunControl, type TaskFilters, type TeamDirectory,
  type Workspace, type TaskView
} from "../../domain/workspace/index.js";
import type { RevisionStore } from "../storage.js";
import { WorkspaceStore } from "../workspace-store.js";
import { command, fail, guarded, ids, ok, type Caller, type HostResult } from "./common.js";

/**
 * My Tasks host (P12, P13). Private tasks, checklist, recurrence occurrences, manual time
 * entries and the timer, reminders, Quick add and the My Work views. Every call builds a
 * workspace bound to the caller's own personal scope (Track A WorkspaceStore), so another
 * account can neither read nor modify these records. Jira work items are read per call as the
 * caller (asUser) through the injected JiraWorkPort; this host never writes to Jira.
 */
export interface WorkspaceHostDeps {
  revisions: RevisionStore;
  clock: Clock;
  directory: TeamDirectory;
  runs: RunControl;
  /** Fresh asUser Jira reader for this caller. Must not cache access across calls. */
  jira: (caller: Caller) => JiraWorkPort;
  requests: RequestSourcePort;
  /** Jira profile time zone of the caller; UTC is assumed when missing. */
  timeZone?: (caller: Caller) => Promise<string | undefined>;
}

/** Workspace bound to the caller's personal scope. Server-internal; also used by conversion and the task feed. */
export function workspaceFor(deps: Pick<WorkspaceHostDeps, "revisions" | "clock" | "directory" | "runs" | "jira" | "requests">,
  caller: Caller): Workspace {
  const store = new WorkspaceStore(deps.revisions,
    { installationId: caller.installationId, area: "personal", ownerId: caller.accountId });
  return createWorkspace({
    store, ledger: store, clock: deps.clock, directory: deps.directory, runs: deps.runs,
    jira: deps.jira(caller), requests: deps.requests
  });
}

const input = z.record(z.string(), z.unknown());
const key = ids.key;
const version = ids.version;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// A calendar hint only. Identity, authorization and execution clocks remain server-owned.
const timeZoneHint = z.string().trim().min(1).max(100).optional();

const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("get"), taskId: ids.id }),
  z.strictObject({ action: z.literal("create"), idempotencyKey: key, input }),
  z.strictObject({ action: z.literal("quickAdd"), timeZone: timeZoneHint, idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("command"), idempotencyKey: key, expectedVersion: version, taskId: ids.id, command: input }),
  z.strictObject({ action: z.literal("setAccess"), idempotencyKey: key, expectedVersion: version, input }),
  z.strictObject({ action: z.literal("setDefaultTeam"), idempotencyKey: key, expectedVersion: version.optional(),
    teamId: ids.id.nullable() }),
  z.strictObject({
    action: z.literal("myTasks"), timeZone: timeZoneHint, view: z.enum(["list", "board", "calendar", "timeline"]).optional(),
    smartListId: ids.id.optional(), filters: z.record(z.string(), z.array(z.string().max(200)).max(50)).optional(),
    range: z.strictObject({ from: isoDate, to: isoDate }).optional()
  }),
  z.strictObject({ action: z.literal("savePreferences"), idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("saveSmartList"), idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("deleteSmartList"), idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("previewMyDay"), timeZone: timeZoneHint }),
  z.strictObject({ action: z.literal("applyMyDay"), timeZone: timeZoneHint, idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("decideCandidate"), idempotencyKey: key, expectedVersion: version.optional(), input }),
  z.strictObject({ action: z.literal("reminders") })
]);
export type WorkspaceCommand = z.infer<typeof schema>;

/** Domain workspace result to host result. WRITE_UNKNOWN is never retried blindly. */
export function fromWorkspace<T>(result: Result<T>): HostResult<T> {
  if (result.ok) return ok(result.data);
  switch (result.code) {
    case "INVALID_INPUT": return fail("INVALID_INPUT");
    case "VERSION_CONFLICT": return fail("VERSION_CONFLICT");
    case "WRITE_UNKNOWN": return fail("RESULT_UNKNOWN");
    default: return fail("NOT_AVAILABLE");
  }
}

function envelope(c: { idempotencyKey: string; expectedVersion?: number | undefined }, body: Record<string, unknown>) {
  return {
    requestId: randomUUID(), idempotencyKey: c.idempotencyKey,
    ...(c.expectedVersion !== undefined ? { expectedVersion: c.expectedVersion } : {}), input: body
  };
}

export async function workspaceHost(deps: WorkspaceHostDeps, caller: Caller | null, payload: unknown): Promise<HostResult<unknown>> {
  return guarded<unknown>(async () => {
    if (!caller) return fail("NOT_AVAILABLE");
    const c = command(schema, payload);
    if (!c) return fail("INVALID_INPUT");
    const timeZone = await deps.timeZone?.(caller) ?? ("timeZone" in c ? c.timeZone : undefined);
    const ctx = { installationId: caller.installationId, accountId: caller.accountId, ...(timeZone ? { timeZone } : {}) };
    const ws = workspaceFor(deps, caller);
    const requestId = randomUUID();
    // Keep the private task and its conversion record intact. Only project links
    // that are still visible to this viewer in the current request.
    const ctxCaller=caller;
    async function visibleTasks(tasks:TaskView[]) {
      const ids=[...new Set(tasks.flatMap(t=>t.jiraIssueId?[t.jiraIssueId]:[]))];
      const allowed=new Map<string,string|undefined>();
      if(ids.length){
        const jira=deps.jira(ctxCaller);
        if(jira.recheckWorkItems){
          const rows=await jira.recheckWorkItems(ctx,ids).catch(()=>({items:[]}));
          for(const row of rows.items) allowed.set(row.issueId,row.issueKey);
        } else {
          for(const id of ids) if(await jira.canRead(ctx,id).catch(()=>false)) allowed.set(id,undefined);
        }
      }
      return tasks.map(task=>{
        const {jiraIssueId,jiraIssueKey,jiraConversionId,links,...personal}=task;
        if(!jiraIssueId) return {...personal,jiraIssueId:null};
        if(!allowed.has(jiraIssueId)) return {...personal,jiraIssueId:null,jiraLinkUnavailable:true};
        return {...personal,jiraIssueId,jiraIssueKey:allowed.get(jiraIssueId)??jiraIssueKey};
      });
    }
    async function taskResult(result:Result<TaskView>){
      return result.ok ? ok((await visibleTasks([result.data]))[0]) : fromWorkspace(result);
    }
    switch (c.action) {
      case "list": {
        const result=await ws.listTasks(ctx,{requestId});
        if(!result.ok) return fromWorkspace(result);
        return ok({...result.data,items:await visibleTasks(result.data.items)});
      }
      case "get": return taskResult(await ws.getTask(ctx, { requestId, taskId: c.taskId }));
      case "create": return taskResult(await ws.createTask(ctx, envelope(c, c.input)));
      case "quickAdd": return taskResult(await ws.quickAdd(ctx, envelope(c, c.input)));
      case "command":
        return taskResult(await ws.taskCommand(ctx, envelope(c, { taskId: c.taskId, command: c.command })));
      case "setAccess": return taskResult(await ws.setTaskAccess(ctx, envelope(c, c.input)));
      case "setDefaultTeam": return fromWorkspace(await ws.setDefaultTeam(ctx, envelope(c, { teamId: c.teamId })));
      case "myTasks":
        return fromWorkspace(await ws.listMyTasks(ctx, {
          requestId,
          ...(c.view ? { view: c.view } : {}),
          ...(c.smartListId ? { smartListId: c.smartListId } : {}),
          // The domain re-validates every filter key and value.
          ...(c.filters ? { filters: c.filters as TaskFilters } : {}),
          ...(c.range ? { range: c.range } : {})
        }));
      case "savePreferences": return fromWorkspace(await ws.savePreferences(ctx, envelope(c, c.input)));
      case "saveSmartList": return fromWorkspace(await ws.saveSmartList(ctx, envelope(c, c.input)));
      case "deleteSmartList": return fromWorkspace(await ws.deleteSmartList(ctx, envelope(c, c.input)));
      case "previewMyDay": return fromWorkspace(await ws.previewMyDay(ctx, { requestId }));
      case "applyMyDay": return fromWorkspace(await ws.applyMyDay(ctx, envelope(c, c.input)));
      case "decideCandidate": {
        const result=await ws.decideCandidate(ctx,envelope(c,c.input));
        if(!result.ok) return fromWorkspace(result);
        const {candidate,task}=result.data;
        return ok({candidate:{id:candidate.id},...(task?{task:(await visibleTasks([task]))[0]}:{})});
      }
      case "reminders":
        return ok({ items: await ws.dueReminders({ installationId: caller.installationId, area: "personal", ownerId: caller.accountId }) });
    }
  });
}
