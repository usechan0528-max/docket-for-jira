import { recommendPriority, type PriorityContext, type PriorityScore } from "./priority.js";
import { effectiveDue, isDueToday, isOverdue, itemDates } from "./schedule.js";
import { addDays, daysBetween } from "./time.js";
import type { IsoDate, PriorityLevel } from "./types.js";
import type { BoardStatus, RelationType, WorkItem } from "./work-items.js";

export type ViewName = "list" | "board" | "calendar" | "timeline";
export const VIEW_NAMES: readonly ViewName[] = ["list", "board", "calendar", "timeline"];
export type DueFilter = "overdue" | "today" | "week" | "later" | "none";
export type SortMode = "recommended" | "manual";

export interface TaskFilters {
  projectIds?: string[];
  sources?: Array<"personal" | "jira">;
  relations?: RelationType[];
  assigneeIds?: string[];
  due?: DueFilter[];
  statuses?: BoardStatus[];
  priorities?: PriorityLevel[];
  teamIds?: string[];
}

const RELATIONS: readonly RelationType[] =
  ["assigned", "requested", "promised", "waiting", "blocking_others", "dependency", "watching", "needs_review"];
const DUE: readonly DueFilter[] = ["overdue", "today", "week", "later", "none"];
const STATUSES: readonly BoardStatus[] = ["todo", "in_progress", "done"];
const LEVELS: readonly PriorityLevel[] = ["highest", "high", "medium", "low", "lowest"];

function stringList(value: unknown, allowed?: readonly string[]): string[] | null {
  if (!Array.isArray(value) || value.length > 50) return null;
  for (const v of value) {
    if (typeof v !== "string" || !v.trim() || v.length > 200) return null;
    if (allowed && !allowed.includes(v)) return null;
  }
  return [...new Set(value as string[])];
}

/** Strict filter validation; unknown keys or values are rejected. */
export function parseFilters(value: unknown): TaskFilters | null {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const allowed: Record<string, readonly string[] | undefined> = {
    projectIds: undefined, sources: ["personal", "jira"], relations: RELATIONS, assigneeIds: undefined,
    due: DUE, statuses: STATUSES, priorities: LEVELS, teamIds: undefined
  };
  const out: Record<string, string[]> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (!(key in allowed)) return null;
    const list = stringList(v, allowed[key]);
    if (!list) return null;
    out[key] = list;
  }
  return out as TaskFilters;
}

export function dueClass(item: WorkItem, today: IsoDate): DueFilter {
  if (isOverdue(item, today)) return "overdue";
  if (isDueToday(item, today)) return "today";
  const due = effectiveDue(item, today);
  if (!due) return "none";
  return daysBetween(today, due) <= 7 ? "week" : "later";
}

/** All non-empty filter groups must match; values within a group are alternatives. Done items are hidden unless asked for. */
export function applyFilters(items: readonly WorkItem[], filters: TaskFilters, today: IsoDate): WorkItem[] {
  return items.filter(item => {
    if (filters.statuses?.length ? !filters.statuses.includes(item.status) : item.status === "done") return false;
    if (filters.projectIds?.length && !(item.projectId && filters.projectIds.includes(item.projectId))) return false;
    if (filters.sources?.length && !filters.sources.includes(item.kind)) return false;
    if (filters.relations?.length && !item.relations.some(r => filters.relations!.includes(r.type))) return false;
    if (filters.assigneeIds?.length && !(item.assigneeId && filters.assigneeIds.includes(item.assigneeId))) return false;
    if (filters.due?.length && !filters.due.includes(dueClass(item, today))) return false;
    if (filters.priorities?.length && !(item.priority && filters.priorities.includes(item.priority))) return false;
    if (filters.teamIds?.length && !item.teamIds.some(t => filters.teamIds!.includes(t))) return false;
    return true;
  });
}

export interface Row {
  itemId: string;
  kind: WorkItem["kind"];
  title: string;
  issueKey: string | null;
  projectId: string | null;
  taskId: string | null;
  status: BoardStatus;
  jiraStatus: WorkItem["jiraStatus"];
  priorityLevel: PriorityLevel | null;
  startDate: IsoDate | null;
  dueDate: IsoDate | null;
  due: DueFilter;
  relations: WorkItem["relations"];
  priority: PriorityScore;
  /** Position in the owner's manual order, or null. */
  manualRank: number | null;
}

export interface ViewOptions {
  today: IsoDate;
  sort?: SortMode;
  manualOrder?: readonly string[];
  range?: { from: IsoDate; to: IsoDate };
  projectImportance?: Readonly<Record<string, number>>;
  capacityMinutes?: number;
}

export interface TaskViewModel {
  view: ViewName;
  /** Unique items in this view; the same in every view for the same filters. */
  total: number;
  itemIds: string[];
  list?: { rows: Row[] };
  board?: { columns: Array<{ id: BoardStatus; itemIds: string[] }> };
  calendar?: {
    from: IsoDate;
    to: IsoDate;
    days: Array<{ date: IsoDate; entries: Array<{ itemId: string; occurrence: boolean }> }>;
    /** Dated items with no date inside the range. */
    outside: string[];
    unscheduled: string[];
  };
  timeline?: { bars: Array<{ itemId: string; start: IsoDate; end: IsoDate }>; unscheduled: string[] };
}

/** Rows in recommended or manual order. Manual order wins for listed items; the rest follow by score. */
export function orderedRows(items: readonly WorkItem[], options: ViewOptions): Row[] {
  const context: PriorityContext = {
    today: options.today, items, capacityMinutes: options.capacityMinutes ?? 480,
    ...(options.projectImportance ? { projectImportance: options.projectImportance } : {})
  };
  const manual = options.manualOrder ?? [];
  const rows: Row[] = items.map(item => ({
    itemId: item.id,
    kind: item.kind,
    title: item.title,
    issueKey: item.issueKey,
    projectId: item.projectId,
    taskId: item.taskId,
    status: item.status,
    jiraStatus: item.jiraStatus,
    priorityLevel: item.priority,
    startDate: item.startDate,
    dueDate: item.dueDate,
    due: dueClass(item, options.today),
    relations: item.relations,
    priority: recommendPriority(item, context),
    manualRank: manual.includes(item.id) ? manual.indexOf(item.id) : null
  }));
  const byScore = (a: Row, b: Row) =>
    b.priority.score - a.priority.score ||
    (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
    (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
  return rows.sort((a, b) => {
    if (options.sort === "manual") {
      if (a.manualRank !== null && b.manualRank !== null) return a.manualRank - b.manualRank;
      if (a.manualRank !== null) return -1;
      if (b.manualRank !== null) return 1;
    }
    return byScore(a, b);
  });
}

/** buildTaskView(items, view, options): one view model whose total counts each item once. */
export function buildTaskView(items: readonly WorkItem[], view: ViewName, options: ViewOptions): TaskViewModel {
  const rows = orderedRows(items, options);
  const itemIds = rows.map(r => r.itemId);
  const model: TaskViewModel = { view, total: new Set(itemIds).size, itemIds };
  const byId = new Map(items.map(i => [i.id, i]));
  // Resolve every layout's IDs from this same permission-checked snapshot.
  model.list = { rows };
  if (view === "board") {
    model.board = { columns: STATUSES.map(id => ({ id, itemIds: itemIds.filter(x => byId.get(x)?.status === id) })) };
  }
  if (view === "calendar") {
    const from = options.range?.from ?? options.today;
    const to = options.range?.to ?? addDays(from, 6);
    const days: NonNullable<TaskViewModel["calendar"]>["days"] = [];
    for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) days.push({ date: d, entries: [] });
    const outside: string[] = [];
    const unscheduled: string[] = [];
    for (const id of itemIds) {
      const item = byId.get(id)!;
      const dates = itemDates(item, from, to);
      if (dates.length === 0) {
        (item.recurrence || item.startDate || item.dueDate ? outside : unscheduled).push(id);
        continue;
      }
      for (const date of dates) days.find(day => day.date === date)?.entries.push({ itemId: id, occurrence: !!item.recurrence });
    }
    model.calendar = { from, to, days, outside, unscheduled };
  }
  if (view === "timeline") {
    const bars: Array<{ itemId: string; start: IsoDate; end: IsoDate }> = [];
    const unscheduled: string[] = [];
    for (const id of itemIds) {
      const item = byId.get(id)!;
      const start = item.startDate ?? item.dueDate;
      const end = item.dueDate ?? item.startDate;
      if (start && end) bars.push({ itemId: id, start, end });
      else unscheduled.push(id);
    }
    model.timeline = { bars, unscheduled };
  }
  return model;
}
