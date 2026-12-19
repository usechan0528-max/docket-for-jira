import { sha256Hex } from "../actions/hash.js";
import type { AssessedRequest } from "../requests/types.js";
import type { PersonalScope, Revision } from "./ports.js";
import { createPrivateTasks, SETTINGS, defaultSettings, type PrivateTaskDeps } from "./private-tasks.js";
import { orderedRows } from "./views.js";
import { parseQuickAdd } from "./quick-add.js";
import { fail, parseEnvelope, personalScope, storeFailure, success } from "./result.js";
import { DEFAULT_CAPACITY_MINUTES, detectConflicts, isDueToday, isOverdue, type Conflict } from "./schedule.js";
import { ownerView, parseCreateInput } from "./tasks.js";
import { addDays, calendarDate, daysBetween, digest, isIsoDate, resolveTimeZone } from "./time.js";
import type {
  CallerContext, Instant, IsoDate, MyWorkPreferences, PersonalTask, Result, SmartList, TaskCandidate, TaskView, WorkspaceSettings
} from "./types.js";
import { applyFilters, buildTaskView, parseFilters, VIEW_NAMES, type TaskFilters, type TaskViewModel, type ViewName } from "./views.js";
import { mergeWorkItems, type JiraWorkItem, type WorkItem } from "./work-items.js";

/** Jira adapter port. Reads run as the viewer (asUser); canRead re-checks current access. */
export interface JiraWorkPort {
  workItems(ctx: CallerContext): Promise<{ items: JiraWorkItem[]; complete: boolean }>;
  /** Fresh viewer-scoped rows, including linked targets. Missing IDs are never readable. */
  recheckWorkItems?(ctx: CallerContext, ids: string[]): Promise<{ items: JiraWorkItem[]; complete: boolean }>;
  canRead(ctx: CallerContext, issueId: string): Promise<boolean>;
}

/** Request engine port: confirmed assessments relevant to the viewer (src/domain/requests). */
export interface RequestSourcePort {
  requestsFor(ctx: CallerContext, issues: readonly Pick<JiraWorkItem,"issueId"|"projectId">[]):
    Promise<AssessedRequest[] | { items: AssessedRequest[]; complete: boolean; verifiedOrigins?: readonly string[] }>;
}

export interface MyWorkDeps extends PrivateTaskDeps {
  jira: JiraWorkPort;
  requests: RequestSourcePort;
}

export const CANDIDATES = "candidates";

function candidateKey(item:Pick<TaskCandidate,"title"|"evidence"|"suggestedDueDate">){
  const sources=item.evidence.map(e=>JSON.stringify([e.projectId,e.issueId,e.requestId,e.quote])).sort();
  return digest([item.title.trim(),item.suggestedDueDate??null,sources]);
}

const FOLLOW_UP = "request-follow-up:";
const followUpTitles: Record<AssessedRequest["kind"], string> = {
  approval: "Review an approval request", answer: "Prepare a reply", review: "Prepare review feedback",
  delivery: "Follow up on a requested deliverable", action: "Follow up on a requested action",
  promise: "Check progress on a commitment"
};

interface CandidateBook {
  items: TaskCandidate[];
  reservations?: { id: string; signature: string; key: string }[];
}

export function defaultPreferences(): MyWorkPreferences {
  return {
    lastView: "list", sort: "recommended", manualOrder: [], excludedProjectIds: [], projectImportance: {},
    capacityMinutes: DEFAULT_CAPACITY_MINUTES, smartLists: [], myDay: null
  };
}

export interface CandidateView {
  id: string;
  title: string;
  evidence: TaskCandidate["evidence"];
  sourceIssueKey?: string;
  suggestedDueDate?: IsoDate;
}

export interface MyTasksSummary {
  myDay: number;
  dueToday: number;
  overdue: number;
  waitingOnOthers: number;
  needsReview: number;
  /** Confirmed items only; candidates and excluded projects never count. */
  total: number;
}

export interface MyTasksView extends TaskViewModel {
  projects: { id: string; key: string; included: boolean; importance: number | null }[];
  sort: MyWorkPreferences["sort"];
  defaultTeamId: string | null;
  today: IsoDate;
  timeZone: string;
  assumedUtc: boolean;
  summary: MyTasksSummary;
  myDay: string[];
  dayPreview: MyDayPreview;
  conflicts: Conflict[];
  candidates: CandidateView[];
  smartLists: SmartList[];
  versions: { settings: number; candidates: number };
  coverage: { jiraComplete: boolean; unresolvedRequests: number };
  asOf: Instant;
}

export interface MyDayPreview {
  date: IsoDate;
  suggestions: Array<{ itemId: string; order: number; estimateMinutes: number | null; score: number }>;
  defer: string[];
  missingEstimates: string[];
  totalMinutes: number;
  capacityMinutes: number;
  conflicts: Conflict[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  if (!value.every(v => typeof v === "string" && v.trim().length > 0 && v.length <= 200)) return null;
  return [...new Set(value as string[])];
}

export function createMyWork(deps: MyWorkDeps, tasks: ReturnType<typeof createPrivateTasks>) {
  const { store, clock, jira, requests } = deps;
  const { ownedTasks, readSettings, createTaskWith, internalUpdate, readOwned } = tasks.internal;

  function prefsOf(settings: Revision<WorkspaceSettings> | null): MyWorkPreferences {
    return { ...defaultPreferences(), ...(settings?.value.preferences ?? {}) };
  }

  function readerFor(ctx: CallerContext) {
    const cache = new Map<string, Promise<boolean>>();
    return (issueId: string) => {
      let hit = cache.get(issueId);
      if (!hit) {
        hit = jira.canRead(ctx, issueId).then(v => v === true, () => false);
        cache.set(issueId, hit);
      }
      return hit;
    };
  }

  /** Loads everything for one viewer, re-checking issue access for items, requests and candidates. */
  async function load(ctx: CallerContext, scope: PersonalScope, replayId?: string) {
    const zone = resolveTimeZone(ctx.timeZone);
    const now = clock.now();
    const today = calendarDate(now, zone.timeZone);
    const settings = await readSettings(scope);
    const prefs = prefsOf(settings);
    const canRead = readerFor(ctx);
    const fetched = await jira.workItems(ctx);
    const jiraItems: JiraWorkItem[] = [];
    const sourceIds = new Set(fetched.items.map(item => item.issueId));
    const ids = new Set(sourceIds);
    for (const item of fetched.items) {
      if (item.assigneeId === ctx.accountId) for (const link of item.links ?? []) ids.add(link.issueId);
    }
    const book = await store.read<CandidateBook>(scope, CANDIDATES);
    const pending = book?.value.items.filter(c => !c.id.startsWith(FOLLOW_UP) &&
      (c.status === "pending" || c.id === replayId)) ?? [];
    for (const candidate of pending) for (const evidence of candidate.evidence) ids.add(evidence.issueId);
    const checked = await jira.recheckWorkItems?.(ctx, [...ids]);
    const current = new Map((checked?.items ?? fetched.items).map(item => [item.issueId, item]));
    const projects = new Map<string, MyTasksView["projects"][number]>();
    for (const id of sourceIds) {
      const item = current.get(id);
      if (!item || (!checked && !await canRead(id))) continue;
      const projectId = item.projectId;
      const included = !prefs.excludedProjectIds.includes(projectId);
      projects.set(projectId, {
        id: projectId, key: item.issueKey.replace(/-\d+$/, ""), included,
        importance: Object.hasOwn(prefs.projectImportance, projectId) ? prefs.projectImportance[projectId]! : null
      });
      // Keep the issue-to-project mapping until converted tasks and requests are reconciled.
      if (!included) {
        jiraItems.push({...item, links: []});
        continue;
      }
      const links: NonNullable<JiraWorkItem["links"]>[number][] = [];
      for (const link of item.links ?? []) {
        if (item.assigneeId !== ctx.accountId || link.issueId === id || !ids.has(link.issueId)) continue;
        const target = current.get(link.issueId);
        if (target && prefs.excludedProjectIds.includes(target.projectId)) continue;
        if (checked ? !target : !await canRead(link.issueId)) continue;
        links.push({...link, assigneeId: target ? target.assigneeId : link.assigneeId ?? null});
      }
      jiraItems.push({...item, links});
    }
    const readableRequests: AssessedRequest[] = [];
    const targets = jiraItems.filter(item => !prefs.excludedProjectIds.includes(item.projectId))
      .map(({issueId,projectId}) => ({issueId,projectId}));
    const result = await requests.requestsFor(ctx, targets);
    for (const request of Array.isArray(result) ? result : result.items) {
      if (await canRead(request.issueId)) readableRequests.push(request);
    }
    const owned = (await ownedTasks(scope)).map(rev => rev.value);
    const merged = mergeWorkItems({
      viewerId: scope.ownerId, jiraItems, requests: readableRequests, tasks: owned,
      excludedProjectIds: prefs.excludedProjectIds, now
    });
    const candidates: (TaskCandidate & {sourceIssueKey?: string})[] = [];
    // Derive suggestions on read. Neither an analysis run nor a personal write is needed.
    const verified = new Set(Array.isArray(result) ? [] : result.verifiedOrigins);
    const linked = new Set(owned.flatMap(task => task.links.requestIds));
    const decided = new Map(book?.value.items.map(c => [c.id,c]));
    const seen = new Set<string>();
    for (const request of readableRequests) {
      if (!verified.has(request.id) || seen.has(request.id) || request.state !== "waiting" ||
        request.assignment !== "single" || request.responderIds.length !== 1 ||
        request.responderIds[0] !== scope.ownerId) continue;
      const issue = current.get(request.issueId);
      const origin = request.evidence.find(e => e.relation === "request");
      if (!issue || !sourceIds.has(issue.issueId) || prefs.excludedProjectIds.includes(issue.projectId) ||
        !origin || !origin.quote.trim() || origin.quote.length > 500) continue;
      const due = request.due?.date;
      const id = FOLLOW_UP + sha256Hex(JSON.stringify([issue.projectId, issue.issueId, request.id,
        request.kind, origin.sourceId, origin.revision, origin.quote, due]));
      const prior = decided.get(id);
      if (prior && id !== replayId) continue;
      if (linked.has(request.id) && !prior && !book?.value.reservations?.some(r => r.id === id)) continue;
      seen.add(request.id);
      candidates.push({
        id, sourceIssueKey:issue.issueKey, title: followUpTitles[request.kind], proposedAt: request.requestedAt,
        status: prior?.status ?? "pending", ...(prior?.taskId ? {taskId:prior.taskId} : {}),
        evidence: [{issueId:issue.issueId, projectId:issue.projectId, requestId:request.id, quote:origin.quote}],
        ...(due && isIsoDate(due) ? {suggestedDueDate:due} : {})
      });
    }
    for (const candidate of pending) {
      let visible = true;
      for (const evidence of candidate.evidence) {
        const issue = current.get(evidence.issueId);
        const project = issue?.projectId ?? evidence.projectId;
        // A viewer-scoped issue row proves only its current summary, never a comment or request.
        const readable = checked ? issue && !evidence.requestId && issue.summary === evidence.quote
          : await canRead(evidence.issueId);
        if (!readable || (evidence.projectId && evidence.projectId !== project) ||
          (project && prefs.excludedProjectIds.includes(project))) {
          visible = false;
          break;
        }
      }
      if (visible) candidates.push(candidate);
    }
    return {
      projects: [...projects.values()].sort((a,b) => a.key.localeCompare(b.key)),
      zone, now, today, settings, prefs, items: merged.items, unresolvedRequests: merged.unresolvedRequests,
      jiraComplete: fetched.complete && (checked?.complete ?? true) && (Array.isArray(result) || result.complete), book, candidates, owned
    };
  }

  function summarize(items: readonly WorkItem[], prefs: MyWorkPreferences, today: IsoDate): MyTasksSummary {
    const ids = new Set(items.map(i => i.id));
    const plan = prefs.myDay && prefs.myDay.date === today ? prefs.myDay.itemIds.filter(id => ids.has(id)) : [];
    const has = (item: WorkItem, type: string) => item.relations.some(r => r.type === type);
    return {
      myDay: plan.length,
      dueToday: items.filter(i => isDueToday(i, today)).length,
      overdue: items.filter(i => isOverdue(i, today)).length,
      waitingOnOthers: items.filter(i => has(i, "waiting")).length,
      needsReview: items.filter(i => has(i, "needs_review")).length,
      total: ids.size
    };
  }

  async function commitSettings(
    scope: PersonalScope, env: { requestId: string; idempotencyKey: string; expectedVersion?: number; input: unknown },
    action: string, update: (prefs: MyWorkPreferences, settings: WorkspaceSettings) => MyWorkPreferences | string
  ): Promise<Result<{ preferences: MyWorkPreferences; version: number }>> {
    const current = await readSettings(scope);
    const replay = current?.history.find(h => h.commandId === env.idempotencyKey);
    const signature = digest({ action, input: env.input });
    if (current && replay) {
      if (replay.signature !== signature) return fail("INVALID_INPUT", env.requestId, "This request key was already used with different input.");
      return success(env.requestId, { preferences: prefsOf(current), version: current.version });
    }
    const base = { ...defaultSettings(), ...(current?.value ?? {}) };
    const preferences = update(prefsOf(current), base);
    if (typeof preferences === "string") return fail("INVALID_INPUT", env.requestId, preferences);
    try {
      const rev = await store.commit<WorkspaceSettings>(scope, SETTINGS, env.expectedVersion ?? 0, {
        commandId: env.idempotencyKey, actor: scope.ownerId, action, signature, at: clock.now(), value: { ...base, preferences }
      });
      return success(env.requestId, { preferences: prefsOf(rev), version: rev.version });
    } catch (error) {
      return storeFailure(error, env.requestId);
    }
  }

  function parsePreferencePatch(input: Record<string, unknown>): Partial<MyWorkPreferences> | string {
    const out: Partial<MyWorkPreferences> = {};
    for (const [key, value] of Object.entries(input)) {
      switch (key) {
        case "lastView":
          if (!VIEW_NAMES.includes(value as ViewName)) return "Invalid view.";
          out.lastView = value as ViewName;
          break;
        case "sort":
          if (value !== "recommended" && value !== "manual") return "Invalid sort.";
          out.sort = value;
          break;
        case "manualOrder": {
          const list = idList(value, 500);
          if (!list) return "Invalid manual order.";
          out.manualOrder = list;
          break;
        }
        case "excludedProjectIds": {
          const list = idList(value, 100);
          if (!list) return "Invalid excluded projects.";
          out.excludedProjectIds = list;
          break;
        }
        case "projectImportance": {
          if (!isRecord(value) || Object.keys(value).length > 100 ||
            Object.values(value).some(v => typeof v !== "number" || !(v >= 0 && v <= 1))) return "Project importance must be between 0 and 1.";
          out.projectImportance = value as Record<string, number>;
          break;
        }
        case "capacityMinutes":
          if (typeof value !== "number" || !Number.isInteger(value) || value < 30 || value > 1440) return "Invalid daily capacity.";
          out.capacityMinutes = value;
          break;
        default:
          return `Unknown preference: ${key}.`;
      }
    }
    return out;
  }

  function candidateFailure(code: string, requestId: string) {
    if (code === "NOT_AVAILABLE") return fail("NOT_AVAILABLE", requestId);
    if (code === "VERSION_CONFLICT") return fail("VERSION_CONFLICT", requestId);
    return fail("WRITE_UNKNOWN", requestId);
  }

  function dayPreview(data: Awaited<ReturnType<typeof load>>): MyDayPreview {
    const planned = data.prefs.myDay?.date === data.today ? data.prefs.myDay.itemIds : [];
    const pool = data.items.filter(i => i.status !== "done" &&
      (isDueToday(i, data.today) || isOverdue(i, data.today) || planned.includes(i.id)));
    const rows = orderedRows(pool, {
      today: data.today, sort: "recommended", projectImportance: data.prefs.projectImportance, capacityMinutes: data.prefs.capacityMinutes
    });
    const byId = new Map(pool.map(i => [i.id, i]));
    const suggestions: MyDayPreview["suggestions"] = [];
    const defer: string[] = [];
    const missingEstimates: string[] = [];
    let total = 0;
    for (const row of rows) {
      const estimate = byId.get(row.itemId)?.estimateMinutes ?? null;
      if (estimate === null) missingEstimates.push(row.itemId);
      if (estimate !== null && total + estimate > data.prefs.capacityMinutes && suggestions.length > 0) {
        defer.push(row.itemId);
        continue;
      }
      total += estimate ?? 0;
      suggestions.push({ itemId: row.itemId, order: suggestions.length, estimateMinutes: estimate, score: row.priority.score });
    }
    return {
      date: data.today, suggestions, defer, missingEstimates, totalMinutes: total, capacityMinutes: data.prefs.capacityMinutes,
      conflicts: detectConflicts(pool, { from: data.today, to: data.today, capacityMinutes: data.prefs.capacityMinutes })
    };
  }

  const handlers = {
    /** tasks.list for My Tasks: List, Board, Calendar or Timeline with summary, conflicts and candidates. */
    async listMyTasks(ctx: CallerContext, payload: {
      requestId: string; view?: ViewName; smartListId?: string; filters?: TaskFilters; range?: { from: IsoDate; to: IsoDate };
    }): Promise<Result<MyTasksView>> {
      const requestId = payload?.requestId;
      const scope = personalScope(ctx);
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      if (typeof requestId !== "string" || !requestId) return fail("INVALID_INPUT", requestId, "A request ID is required.");
      if (payload.view !== undefined && !VIEW_NAMES.includes(payload.view)) return fail("INVALID_INPUT", requestId, "Invalid view.");
      const extra = parseFilters(payload.filters);
      if (!extra) return fail("INVALID_INPUT", requestId, "Invalid filters.");
      const range = payload.range;
      if (range !== undefined && (!isRecord(range) || !isIsoDate(range.from) || !isIsoDate(range.to) ||
        range.from > range.to || daysBetween(range.from, range.to) > 61)) return fail("INVALID_INPUT", requestId, "Invalid date range.");
      const data = await load(ctx, scope);
      let filters: TaskFilters = extra;
      if (payload.smartListId !== undefined) {
        const saved = data.prefs.smartLists.find(s => s.id === payload.smartListId);
        if (!saved) return fail("NOT_AVAILABLE", requestId);
        filters = { ...(saved.filters as TaskFilters), ...extra };
      }
      const items = applyFilters(data.items, filters, data.today);
      const view = payload.view ?? data.prefs.lastView;
      const from = range?.from ?? data.today;
      const to = range?.to ?? addDays(from, 6);
      const model = buildTaskView(items, view, {
        today: data.today, sort: data.prefs.sort, manualOrder: data.prefs.manualOrder, range: { from, to },
        projectImportance: data.prefs.projectImportance, capacityMinutes: data.prefs.capacityMinutes
      });
      const ids = new Set(items.map(i => i.id));
      const plan = data.prefs.myDay && data.prefs.myDay.date === data.today ? data.prefs.myDay.itemIds.filter(id => ids.has(id)) : [];
      return success(requestId, {
        ...model,
        projects: data.projects,
        sort: data.prefs.sort,
        defaultTeamId: data.settings?.value.defaultTeamId ?? null,
        today: data.today,
        timeZone: data.zone.timeZone,
        assumedUtc: data.zone.assumedUtc,
        summary: summarize(items, data.prefs, data.today),
        myDay: plan,
        dayPreview: dayPreview({ ...data, items }),
        conflicts: detectConflicts(items, { from, to, capacityMinutes: data.prefs.capacityMinutes }),
        candidates: data.candidates.map(c => ({
          id: c.id, title: c.title, evidence: c.evidence, ...(c.sourceIssueKey ? {sourceIssueKey:c.sourceIssueKey} : {}),
          ...(c.suggestedDueDate ? { suggestedDueDate: c.suggestedDueDate } : {})
        })),
        smartLists: data.prefs.smartLists,
        versions: { settings: data.settings?.version ?? 0, candidates: data.book?.version ?? 0 },
        coverage: { jiraComplete: data.jiraComplete, unresolvedRequests: data.unresolvedRequests },
        asOf: data.now
      });
    },

    /** Quick add: title first, then trailing date/time/repeat words and #tag !priority ~estimate. */
    async quickAdd(ctx: CallerContext, payload: unknown): Promise<Result<TaskView>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, false);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const { text, ...extras } = env.input;
      if (typeof text !== "string" || text.length > 1000) return fail("INVALID_INPUT", env.requestId, "Enter a task title.");
      if (Object.keys(extras).some(k => !["description", "checklist", "notes", "reminders", "attachments"].includes(k))) {
        return fail("INVALID_INPUT", env.requestId, "Unknown Quick add field.");
      }
      const today = calendarDate(clock.now(), resolveTimeZone(ctx.timeZone).timeZone);
      const parsed = parseQuickAdd(text, { today });
      if (!parsed.title) return fail("INVALID_INPUT", env.requestId, "Enter a task title.");
      const { recognized, tags, ...fields } = parsed;
      void recognized;
      const input = parseCreateInput({ ...extras, ...fields, ...(tags.length ? { tags } : {}) });
      if (!input.ok) return fail("INVALID_INPUT", env.requestId, input.message);
      return createTaskWith(ctx, payload, input.value);
    },

    async savePreferences(ctx: CallerContext, payload: unknown): Promise<Result<{ preferences: MyWorkPreferences; version: number }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, false);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const { projectChanges, ...fields } = env.input;
      const patch = parsePreferencePatch(fields);
      if (typeof patch === "string") return fail("INVALID_INPUT", env.requestId, patch);
      return commitSettings(scope, env, "preferences.save", prefs => {
        if (projectChanges === undefined) return { ...prefs, ...patch };
        if (!Array.isArray(projectChanges) || projectChanges.length > 100 ||
          patch.projectImportance || patch.excludedProjectIds) return "Invalid project changes.";
        // An incomplete Jira page must never replace preferences for projects outside that page.
        const excluded = new Set(prefs.excludedProjectIds);
        const weights = new Map(Object.entries(prefs.projectImportance));
        const seen = new Set<string>();
        for (const change of projectChanges) {
          if (!isRecord(change) || Object.keys(change).length !== 3) return "Invalid project change.";
          const { id, included, importance } = change;
          if (typeof id !== "string" || !id.trim() || id.length > 200 || seen.has(id) ||
            typeof included !== "boolean" || (importance !== null &&
              (typeof importance !== "number" || !(importance >= 0 && importance <= 1)))) return "Invalid project change.";
          seen.add(id);
          if (included) excluded.delete(id);
          else excluded.add(id);
          if (importance === null) weights.delete(id);
          else weights.set(id, importance);
        }
        if (excluded.size > 100 || weights.size > 100) return "Too many project settings.";
        return { ...prefs, ...patch, excludedProjectIds: [...excluded], projectImportance: Object.fromEntries(weights) };
      });
    },

    /** Saves (creates or replaces) a Smart List of filter combinations. */
    async saveSmartList(ctx: CallerContext, payload: unknown): Promise<Result<{ smartList: SmartList; version: number }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, false);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const { id, name, filters, ...rest } = env.input;
      const parsedFilters = parseFilters(filters);
      if (Object.keys(rest).length || typeof name !== "string" || !name.trim() || name.length > 100 || !parsedFilters ||
        (id !== undefined && typeof id !== "string")) return fail("INVALID_INPUT", env.requestId, "Invalid Smart List.");
      const current = prefsOf(await readSettings(scope));
      if (id !== undefined && !current.smartLists.some(s => s.id === id)) return fail("NOT_AVAILABLE", env.requestId);
      if (id === undefined && current.smartLists.length >= 50) return fail("INVALID_INPUT", env.requestId, "Too many Smart Lists.");
      const smartList: SmartList = {
        id: (id as string | undefined) ?? `sl-${digest([scope.ownerId, env.idempotencyKey])}`,
        name: name.trim(),
        filters: parsedFilters as Record<string, string[]>
      };
      const result = await commitSettings(scope, env, "smartList.save", prefs => ({
        ...prefs, smartLists: [...prefs.smartLists.filter(s => s.id !== smartList.id), smartList]
      }));
      if (!result.ok) return result;
      return success(env.requestId, { smartList: result.data.preferences.smartLists.find(s => s.id === smartList.id) ?? smartList, version: result.data.version });
    },

    async deleteSmartList(ctx: CallerContext, payload: unknown): Promise<Result<{ version: number }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, true);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const id = env.input.id;
      if (typeof id !== "string") return fail("INVALID_INPUT", env.requestId, "Invalid Smart List.");
      const result = await commitSettings(scope, env, "smartList.delete", prefs => ({
        ...prefs, smartLists: prefs.smartLists.filter(s => s.id !== id)
      }));
      return result.ok ? success(env.requestId, { version: result.data.version }) : result;
    },

    /** Preview of a My Day plan: recommended order, estimates, conflicts and items to defer. Changes nothing. */
    async previewMyDay(ctx: CallerContext, payload: { requestId: string }): Promise<Result<MyDayPreview>> {
      const scope = personalScope(ctx);
      if (!scope) return fail("NOT_AVAILABLE", payload?.requestId);
      const data = await load(ctx, scope);
      return success(payload.requestId, dayPreview(data));
    },

    /** Applies the owner's selection as today's My Day. Never changes Jira due dates or priorities. */
    async applyMyDay(ctx: CallerContext, payload: unknown): Promise<Result<{ preferences: MyWorkPreferences; version: number }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, false);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const itemIds = idList(env.input.itemIds, 100);
      if (!itemIds || Object.keys(env.input).some(k => k !== "itemIds" && k !== "date")) return fail("INVALID_INPUT", env.requestId, "Invalid plan.");
      const data = await load(ctx, scope);
      if (env.input.date !== undefined && env.input.date !== data.today) return fail("VERSION_CONFLICT", env.requestId);
      const known = new Set(data.items.filter(i => i.status !== "done").map(i => i.id));
      if (itemIds.some(id => !known.has(id))) return fail("INVALID_INPUT", env.requestId, "Some items are no longer available.");
      return commitSettings(scope, env, "myDay.apply", prefs => ({ ...prefs, myDay: { date: data.today, itemIds } }));
    },

    /** Accept, merge into an existing task, or ignore an AI-discovered candidate. */
    async decideCandidate(ctx: CallerContext, payload: unknown): Promise<Result<{ candidate: TaskCandidate; task?: TaskView }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, true);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const { candidateId, decision, taskId, settingsVersion } = env.input;
      if (typeof candidateId !== "string" || !["accept", "merge", "ignore"].includes(decision as string) ||
        (decision === "merge" ? typeof taskId !== "string" : taskId !== undefined) ||
        (settingsVersion !== undefined && (decision !== "accept" || !Number.isSafeInteger(settingsVersion))) ||
        Object.keys(env.input).some(k => !["candidateId", "decision", "taskId", "settingsVersion"].includes(k))) {
        return fail("INVALID_INPUT", env.requestId, "Invalid decision.");
      }
      const signature = digest({ action: "candidate.decide", input: env.input });
      const data = await load(ctx, scope, candidateId);
      let book: Revision<CandidateBook> = data.book ?? {version:0,history:[],value:{items:[]}};
      const candidate = data.candidates.find(c => c.id === candidateId);
      if (!candidate) return fail("NOT_AVAILABLE", env.requestId);
      const replay = book.history.find(h => h.commandId === env.idempotencyKey);
      const taskViewOf = async (id?: string) => {
        if (!id) return undefined;
        const rev = await readOwned(scope, id);
        return rev ? ownerView(rev.value, rev.version) : undefined;
      };
      if (replay) {
        if (replay.signature !== signature || replay.action !== `candidate.${decision as string}`) return fail("INVALID_INPUT", env.requestId, "This request key was already used with different input.");
        const task = await taskViewOf(candidate.taskId);
        return success(env.requestId, { candidate, ...(task ? { task } : {}) });
      }
      if (candidate.status !== "pending") return fail("NOT_AVAILABLE", env.requestId);
      const reservations = book.value.reservations ?? [];
      const reserved = reservations.find(r => r.id === candidateId);
      const intent = digest([decision, taskId]);
      if ((reserved && reserved.signature !== intent) ||
        (env.expectedVersion !== book.version && reserved?.key !== env.idempotencyKey) ||
        (settingsVersion !== undefined && settingsVersion !== (data.settings?.version ?? 0))) {
        return fail("VERSION_CONFLICT", env.requestId);
      }
      if (decision === "merge" && !data.owned.some(t => t.id === taskId && t.status === "open")) {
        return fail("NOT_AVAILABLE", env.requestId);
      }
      // Reserve before touching a second record. Retries resume the same effect after a lost response.
      if (!reserved && decision !== "ignore") {
        try {
          book = await store.commit<CandidateBook>(scope, CANDIDATES, book.version, {
            commandId: `reserve:${digest(env.idempotencyKey)}`, actor: scope.ownerId, action: "candidate.reserve",
            signature, at: clock.now(), value: { ...book.value, reservations: [
              ...reservations, { id: candidateId, signature: intent, key: env.idempotencyKey }
            ] }
          });
        } catch (error) { return storeFailure(error, env.requestId); }
      }
      const effectKey = `candidate:${digest(candidateId)}`;
      const links = {
        issueIds: [...new Set(candidate.evidence.map(e => e.issueId))],
        requestIds: [...new Set(candidate.evidence.flatMap(e => e.requestId ? [e.requestId] : []))],
        candidateIds: [candidate.id]
      };
      let task: TaskView | undefined;
      let status: TaskCandidate["status"] = "ignored";
      let linkedTaskId: string | undefined;
      if (decision === "accept") {
        const created = await createTaskWith(ctx, {
          requestId: env.requestId, idempotencyKey: effectKey, expectedVersion: data.settings?.version ?? 0,
          input: { title: candidate.title, ...(candidate.suggestedDueDate ? { dueDate: candidate.suggestedDueDate } : {}) }
        }, null, { links });
        if (!created.ok) return created;
        task = created.data;
        status = "accepted";
        linkedTaskId = task.id;
      } else if (decision === "merge") {
        const updated = await internalUpdate(scope, taskId as string, effectKey, "task.link", (t: PersonalTask) => {
          for (const k of ["issueIds", "requestIds", "candidateIds"] as const) {
            for (const id of links[k]) if (!t.links[k].includes(id)) t.links[k].push(id);
          }
          return t;
        });
        if (typeof updated === "string") return candidateFailure(updated, env.requestId);
        task = ownerView(updated.value, updated.version);
        status = "merged";
        linkedTaskId = updated.value.id;
      }
      const next: TaskCandidate = { ...candidate, status, ...(linkedTaskId ? { taskId: linkedTaskId } : {}) };
      // Store the decision, never a copy of the project comment. Replays rehydrate from the viewer's sources.
      const items = candidate.id.startsWith(FOLLOW_UP)
        ? [...book.value.items, {id:next.id, title:next.title, proposedAt:next.proposedAt, status:next.status,
            ...(next.taskId ? {taskId:next.taskId} : {}), evidence: []}]
        : book.value.items.map(c => c.id === candidate.id ? next : c);
      try {
        const rev = await store.commit<CandidateBook>(scope, CANDIDATES, book.version, {
          commandId: env.idempotencyKey, actor: scope.ownerId, action: `candidate.${decision as string}`, signature, at: clock.now(),
          value: { reservations: reservations.filter(r => r.id !== candidateId), items }
        });
        const stored = rev.value.items.find(c => c.id === candidate.id) ?? next;
        return success(env.requestId, { candidate: { ...next, status: stored.status }, ...(task ? { task } : {}) });
      } catch (error) {
        return storeFailure(error, env.requestId);
      }
    }
  };

  /** Server-internal: AI discovery proposes candidates. Known IDs and already-linked requests are skipped. */
  async function proposeCandidates(
    scope: PersonalScope, proposals: ReadonlyArray<Omit<TaskCandidate, "status" | "proposedAt" | "taskId">>
  ): Promise<number> {
    const valid = proposals.filter(p => typeof p.id === "string" && !p.id.startsWith(FOLLOW_UP) && p.id.length > 0 && p.id.length <= 200 &&
      typeof p.title === "string" && p.title.trim().length > 0 && p.title.length <= 255 &&
      Array.isArray(p.evidence) && p.evidence.length > 0 && p.evidence.length <= 10 &&
      p.evidence.every(e => typeof e.issueId === "string" && typeof e.quote === "string" && e.quote.length <= 500) &&
      (p.suggestedDueDate === undefined || isIsoDate(p.suggestedDueDate)));
    const linkedRequests = new Set((await ownedTasks(scope)).flatMap(rev => rev.value.links.requestIds));
    for (let attempt = 0; attempt < 5; attempt++) {
      const book = await store.read<CandidateBook>(scope, CANDIDATES);
      const known = new Set((book?.value.items ?? []).map(c => c.id));
      const discovered = new Set((book?.value.items ?? []).map(candidateKey));
      const now = clock.now();
      const fresh = valid.filter(p => {
        if (known.has(p.id) || p.evidence.some(e => e.requestId && linkedRequests.has(e.requestId))) return false;
        const key=candidateKey(p);
        if(discovered.has(key)) return false;
        discovered.add(key);
        known.add(p.id);
        return true;
      })
        .map(p => ({
          id: p.id, title: p.title.trim(), evidence: p.evidence.map(e => ({ ...e })),
          ...(p.suggestedDueDate ? { suggestedDueDate: p.suggestedDueDate } : {}), status: "pending" as const, proposedAt: now
        }));
      if (fresh.length === 0) return 0;
      try {
        await store.commit<CandidateBook>(scope, CANDIDATES, book?.version ?? 0, {
          commandId: `propose:${digest([fresh.map(f => f.id), book?.version ?? 0])}`, actor: "ai-discovery", action: "candidate.propose",
          signature: digest(fresh.map(f => f.id)), at: now, value: { ...book?.value, items: [...(book?.value.items ?? []), ...fresh] }
        });
        return fresh.length;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "VERSION_CONFLICT") throw error;
      }
    }
    throw new Error("VERSION_CONFLICT");
  }

  return { handlers, proposeCandidates };
}
