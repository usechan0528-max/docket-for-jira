import { recurrenceDates } from "./tasks.js";
import { addDays, clockMinutes, daysBetween } from "./time.js";
import type { ClockTime, IsoDate, OccurrenceStatus, Recurrence, TimeBlock } from "./types.js";
import type { BoardStatus, Relation } from "./work-items.js";

/** Fields schedule logic needs; WorkItem satisfies it. */
export interface Schedulable {
  id: string;
  status: BoardStatus;
  issueId?: string | null;
  startDate?: IsoDate | null;
  dueDate?: IsoDate | null;
  dueTime?: ClockTime | null;
  estimateMinutes?: number | null;
  recurrence?: Recurrence | null;
  occurrences?: Record<IsoDate, OccurrenceStatus>;
  block?: TimeBlock | null;
  relations: readonly Relation[];
}

export const DEFAULT_CAPACITY_MINUTES = 480;

/** Open occurrence dates of a repeating item in [from, to]; done or skipped dates are left out. */
export function openOccurrences(item: Schedulable, from: IsoDate, to: IsoDate): IsoDate[] {
  return recurrenceDates(item, from, to).filter(date => !item.occurrences?.[date]);
}

/** Due date used for urgency: the next open occurrence for repeating items, else the due date. */
export function effectiveDue(item: Schedulable, today: IsoDate): IsoDate | null {
  if (item.recurrence) return openOccurrences(item, today, addDays(today, 400))[0] ?? null;
  return item.dueDate ?? null;
}

export function isDueToday(item: Schedulable, today: IsoDate): boolean {
  if (item.status === "done") return false;
  if (item.recurrence) return openOccurrences(item, today, today).length === 1;
  return item.dueDate === today;
}

export function isOverdue(item: Schedulable, today: IsoDate): boolean {
  return item.status !== "done" && !item.recurrence && !!item.dueDate && item.dueDate < today;
}

/** Dates an item occupies in [from, to]: each open occurrence, else its start (or due) date. */
export function itemDates(item: Schedulable, from: IsoDate, to: IsoDate): IsoDate[] {
  if (item.recurrence) return openOccurrences(item, from, to);
  const date = item.startDate ?? item.dueDate ?? null;
  return date && date >= from && date <= to ? [date] : [];
}

export type Conflict =
  | { type: "overlap"; date: IsoDate; start: ClockTime; itemIds: [string, string] }
  | { type: "after_due"; date: IsoDate; itemId: string }
  | { type: "overload"; date: IsoDate; itemIds: string[]; minutes: number; capacityMinutes: number }
  | { type: "dependency_order"; itemId: string; dependsOn: string; dueDate: IsoDate; dependencyDueDate: IsoDate };

export interface ConflictOptions {
  from: IsoDate;
  to: IsoDate;
  capacityMinutes: number;
}

function fmt(minutes: number): ClockTime {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Schedule conflicts in the owner's wall-clock time: overlapping time blocks (including
 * recurring occurrences and blocks crossing midnight), blocks that end after the due time,
 * days whose due work exceeds capacity, and items due before the work they depend on.
 */
export function detectConflicts(items: readonly Schedulable[], options: ConflictOptions): Conflict[] {
  const open = items.filter(i => i.status !== "done");
  const conflicts: Conflict[] = [];
  const origin = options.from;
  const spans: Array<{ id: string; start: number; end: number }> = [];
  for (const item of open) {
    if (!item.block) continue;
    // Look one day back so a block crossing midnight into the range is seen.
    for (const date of itemDates(item, addDays(options.from, -1), options.to)) {
      const start = daysBetween(origin, date) * 1440 + clockMinutes(item.block.time);
      spans.push({ id: item.id, start, end: start + item.block.minutes });
      if (!item.recurrence && item.dueDate === date && item.dueTime && clockMinutes(item.block.time) + item.block.minutes > clockMinutes(item.dueTime)) {
        if (date >= options.from) conflicts.push({ type: "after_due", date, itemId: item.id });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i]!;
      const b = spans[j]!;
      if (b.start >= a.end) break;
      if (a.id === b.id) continue;
      const start = Math.max(a.start, b.start);
      const date = addDays(origin, Math.floor(start / 1440));
      if (date < options.from || date > options.to) continue;
      conflicts.push({ type: "overlap", date, start: fmt(start), itemIds: [a.id, b.id] });
    }
  }
  const load = new Map<IsoDate, { minutes: number; ids: string[] }>();
  for (const item of open) {
    if (!item.estimateMinutes) continue;
    const dates = item.recurrence ? openOccurrences(item, options.from, options.to)
      : item.dueDate && item.dueDate >= options.from && item.dueDate <= options.to ? [item.dueDate] : [];
    for (const date of dates) {
      const entry = load.get(date) ?? { minutes: 0, ids: [] };
      entry.minutes += item.estimateMinutes;
      entry.ids.push(item.id);
      load.set(date, entry);
    }
  }
  for (const [date, entry] of [...load].sort(([a], [b]) => a.localeCompare(b))) {
    if (entry.minutes > options.capacityMinutes) {
      conflicts.push({ type: "overload", date, itemIds: entry.ids, minutes: entry.minutes, capacityMinutes: options.capacityMinutes });
    }
  }
  const byIssue = new Map(open.filter(i => i.issueId).map(i => [i.issueId as string, i]));
  for (const item of open) {
    if (!item.dueDate) continue;
    for (const relation of item.relations) {
      if (relation.type !== "dependency" || !relation.issueId) continue;
      const dependency = byIssue.get(relation.issueId);
      if (dependency?.dueDate && dependency.dueDate > item.dueDate) {
        conflicts.push({ type: "dependency_order", itemId: item.id, dependsOn: dependency.id, dueDate: item.dueDate, dependencyDueDate: dependency.dueDate });
      }
    }
  }
  return conflicts;
}
