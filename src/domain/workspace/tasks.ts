import { addDays, isClockTime, isInstant, isIsoDate, trackedMinutes } from "./time.js";
import type {
  AiAccess, Attachment, Instant, IsoDate, OccurrenceStatus, PersonalTask, PriorityLevel,
  Recurrence, Reminder, TaskView, TimeBlock
} from "./types.js";

export const PRIORITY_LEVELS: readonly PriorityLevel[] = ["highest", "high", "medium", "low", "lowest"];

/** Editable task fields accepted from the client. */
export interface TaskFields {
  title?: string;
  description?: string;
  priority?: PriorityLevel | null;
  startDate?: IsoDate | null;
  dueDate?: IsoDate | null;
  dueTime?: string | null;
  estimateMinutes?: number | null;
  tags?: string[];
  recurrence?: Recurrence | null;
  block?: TimeBlock | null;
  notes?: string;
  attachments?: Attachment[];
  reminders?: Reminder[];
}

export interface CreateTaskInput extends TaskFields {
  title: string;
  checklist?: string[];
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const FIELD_KEYS = new Set([
  "title", "description", "priority", "startDate", "dueDate", "dueTime", "estimateMinutes",
  "tags", "recurrence", "block", "notes", "attachments", "reminders"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number, required: boolean): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (required && !trimmed) return null;
  return trimmed.length <= max ? trimmed : null;
}

function int(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function parseRecurrence(value: unknown): Recurrence | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.some(k => !["freq", "interval", "until", "count"].includes(k))) return undefined;
  if (value.freq !== "daily" && value.freq !== "weekly" && value.freq !== "monthly") return undefined;
  const interval = int(value.interval ?? 1, 1, 365);
  if (interval === null) return undefined;
  const out: Recurrence = { freq: value.freq, interval };
  if (value.until !== undefined) {
    if (!isIsoDate(value.until)) return undefined;
    out.until = value.until;
  }
  if (value.count !== undefined) {
    const count = int(value.count, 1, 1000);
    if (count === null) return undefined;
    out.count = count;
  }
  return out;
}

function parseList<T>(value: unknown, max: number, item: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const out: T[] = [];
  for (const v of value) {
    const parsed = item(v);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseIdObject<K extends string>(v: unknown, keys: readonly K[], check: (o: Record<string, unknown>) => boolean): Record<K, string> | null {
  if (!isRecord(v) || Object.keys(v).some(k => !keys.includes(k as K)) || !check(v)) return null;
  return v as Record<K, string>;
}

/** Strict validation of editable fields. Unknown keys are rejected. */
export function parseTaskFields(input: unknown, extraKeys: readonly string[] = []): Parsed<TaskFields> {
  if (!isRecord(input)) return { ok: false, message: "Task fields are required." };
  for (const k of Object.keys(input)) {
    if (!FIELD_KEYS.has(k) && !extraKeys.includes(k)) return { ok: false, message: `Unknown field: ${k}.` };
  }
  const out: TaskFields = {};
  const fail = (field: string): Parsed<TaskFields> => ({ ok: false, message: `Invalid ${field}.` });
  if (input.title !== undefined) {
    const v = text(input.title, 255, true);
    if (v === null) return fail("title");
    out.title = v;
  }
  if (input.description !== undefined) {
    const v = text(input.description, 10_000, false);
    if (v === null) return fail("description");
    out.description = v;
  }
  if (input.notes !== undefined) {
    const v = text(input.notes, 20_000, false);
    if (v === null) return fail("notes");
    out.notes = v;
  }
  if (input.priority !== undefined) {
    if (input.priority !== null && !PRIORITY_LEVELS.includes(input.priority as PriorityLevel)) return fail("priority");
    out.priority = input.priority as PriorityLevel | null;
  }
  for (const field of ["startDate", "dueDate"] as const) {
    if (input[field] !== undefined) {
      if (input[field] !== null && !isIsoDate(input[field])) return fail(field);
      out[field] = input[field] as IsoDate | null;
    }
  }
  if (input.dueTime !== undefined) {
    if (input.dueTime !== null && !isClockTime(input.dueTime)) return fail("dueTime");
    out.dueTime = input.dueTime as string | null;
  }
  if (input.estimateMinutes !== undefined) {
    if (input.estimateMinutes !== null && int(input.estimateMinutes, 1, 10_080) === null) return fail("estimateMinutes");
    out.estimateMinutes = input.estimateMinutes as number | null;
  }
  if (input.tags !== undefined) {
    const tags = parseList(input.tags, 20, v => text(v, 50, true));
    if (!tags) return fail("tags");
    out.tags = [...new Set(tags)];
  }
  if (input.recurrence !== undefined) {
    const recurrence = parseRecurrence(input.recurrence);
    if (recurrence === undefined) return fail("recurrence");
    out.recurrence = recurrence;
  }
  if (input.block !== undefined) {
    if (input.block === null) out.block = null;
    else if (isRecord(input.block) && isClockTime(input.block.time) && int(input.block.minutes, 1, 1440) !== null &&
      Object.keys(input.block).every(k => k === "time" || k === "minutes")) {
      out.block = { time: input.block.time, minutes: input.block.minutes as number };
    } else return fail("block");
  }
  if (input.attachments !== undefined) {
    const list = parseList(input.attachments, 20, v => parseIdObject(v, ["id", "name", "objectKey"] as const,
      o => text(o.id, 100, true) !== null && text(o.name, 255, true) !== null && text(o.objectKey, 255, true) !== null));
    if (!list) return fail("attachments");
    out.attachments = list.map(a => ({ id: a.id, name: a.name, objectKey: a.objectKey }));
  }
  if (input.reminders !== undefined) {
    const list = parseList(input.reminders, 20, v => parseIdObject(v, ["id", "at"] as const,
      o => text(o.id, 100, true) !== null && isInstant(o.at)));
    if (!list) return fail("reminders");
    out.reminders = list.map(r => ({ id: r.id, at: r.at }));
  }
  return { ok: true, value: out };
}

export function parseCreateInput(input: unknown): Parsed<CreateTaskInput> {
  const fields = parseTaskFields(input, ["checklist"]);
  if (!fields.ok) return fields;
  if (fields.value.title === undefined) return { ok: false, message: "Invalid title." };
  const raw = (input as Record<string, unknown>).checklist;
  let checklist: string[] | undefined;
  if (raw !== undefined) {
    const list = parseList(raw, 100, v => text(v, 500, true));
    if (!list) return { ok: false, message: "Invalid checklist." };
    checklist = list;
  }
  return { ok: true, value: { ...fields.value, title: fields.value.title, ...(checklist ? { checklist } : {}) } };
}

/** Cross-field rules on the resulting task. */
export function checkTaskInvariants(task: PersonalTask): string | null {
  if (task.startDate && task.dueDate && task.startDate > task.dueDate) return "The start date is after the due date.";
  if (task.recurrence && !task.startDate && !task.dueDate) return "A repeating task needs a start or due date.";
  if (task.dueTime && !task.dueDate) return "A due time needs a due date.";
  return null;
}

export function noAiAccess(): AiAccess {
  return { mode: "none", teamIds: [], agentIds: [], fields: { notes: false, attachments: false }, grantedAt: {}, consents: [] };
}

export function newTask(base: {
  id: string; installationId: string; ownerId: string; now: Instant; access: AiAccess; input: CreateTaskInput;
}): PersonalTask {
  const { input } = base;
  const task: PersonalTask = {
    id: base.id,
    installationId: base.installationId,
    ownerId: base.ownerId,
    title: input.title,
    description: input.description ?? "",
    status: "open",
    priority: input.priority ?? null,
    startDate: input.startDate ?? null,
    dueDate: input.dueDate ?? null,
    dueTime: input.dueTime ?? null,
    estimateMinutes: input.estimateMinutes ?? null,
    tags: input.tags ?? [],
    checklist: [],
    recurrence: input.recurrence ?? null,
    occurrences: {},
    block: input.block ?? null,
    notes: input.notes ?? "",
    attachments: input.attachments ?? [],
    reminders: input.reminders ?? [],
    timeEntries: [],
    timer: null,
    access: base.access,
    accessVersion: 1,
    jiraIssueId: null,
    links: { issueIds: [], requestIds: [], candidateIds: [] },
    seq: 0,
    createdAt: base.now,
    updatedAt: base.now,
    dueHistory: [{ at: base.now, dueDate: input.dueDate ?? null, dueTime: input.dueTime ?? null }]
  };
  for (const item of input.checklist ?? []) {
    task.seq += 1;
    task.checklist.push({ id: `${task.id}-c${task.seq}`, text: item, done: false });
  }
  return task;
}

function nextId(task: PersonalTask, prefix: string): string {
  task.seq += 1;
  return `${task.id}-${prefix}${task.seq}`;
}

function monthDate(anchor: IsoDate, months: number): IsoDate | null {
  const year = Number(anchor.slice(0, 4));
  const month = Number(anchor.slice(5, 7)) - 1 + months;
  const day = anchor.slice(8, 10);
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12 + 1;
  const date = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${day}`;
  return isIsoDate(date) ? date : null;
}

/**
 * Occurrence dates of a repeating task within [from, to]. The anchor is the start date,
 * else the due date. Months without the anchor day are skipped and do not use up `count`.
 */
export function recurrenceDates(
  task: { startDate?: IsoDate | null; dueDate?: IsoDate | null; recurrence?: Recurrence | null },
  from: IsoDate,
  to: IsoDate
): IsoDate[] {
  const rule = task.recurrence;
  const anchor = task.startDate ?? task.dueDate ?? null;
  if (!rule || !anchor) return [];
  const out: IsoDate[] = [];
  let produced = 0;
  for (let n = 0; n < 20_000; n++) {
    const date = rule.freq === "monthly" ? monthDate(anchor, n * rule.interval)
      : addDays(anchor, n * rule.interval * (rule.freq === "weekly" ? 7 : 1));
    if (date === null) continue;
    if (date > to || (rule.until && date > rule.until)) break;
    produced += 1;
    if (rule.count !== undefined && produced > rule.count) break;
    if (date >= from) out.push(date);
  }
  return out;
}

export function isOccurrenceDate(task: PersonalTask, date: IsoDate): boolean {
  return recurrenceDates(task, date, date).length === 1;
}

export type TaskCommand =
  | { type: "update"; patch: TaskFields }
  | { type: "complete" }
  | { type: "reopen" }
  | { type: "delete" }
  | { type: "checklist.add"; text: string }
  | { type: "checklist.toggle"; itemId: string; done: boolean }
  | { type: "checklist.remove"; itemId: string }
  | { type: "occurrence.set"; date: IsoDate; status: OccurrenceStatus }
  | { type: "time.add"; start: Instant; end: Instant }
  | { type: "time.remove"; entryId: string }
  | { type: "timer.start" }
  | { type: "timer.stop" }
  | { type: "consent.grant"; teamId: string; agentId: string }
  | { type: "link"; issueIds?: string[]; requestIds?: string[]; candidateIds?: string[] };

const ID = (v: unknown) => text(v, 200, true);

export function parseCommand(value: unknown): Parsed<TaskCommand> {
  if (!isRecord(value) || typeof value.type !== "string") return { ok: false, message: "Invalid command." };
  const bad: Parsed<TaskCommand> = { ok: false, message: `Invalid ${value.type} command.` };
  const only = (...keys: string[]) => Object.keys(value).every(k => k === "type" || keys.includes(k));
  switch (value.type) {
    case "update": {
      if (!only("patch")) return bad;
      const patch = parseTaskFields(value.patch);
      return patch.ok ? { ok: true, value: { type: "update", patch: patch.value } } : patch;
    }
    case "complete": case "reopen": case "delete": case "timer.start": case "timer.stop":
      return only() ? { ok: true, value: { type: value.type } } : bad;
    case "checklist.add": {
      const t = text(value.text, 500, true);
      return only("text") && t !== null ? { ok: true, value: { type: "checklist.add", text: t } } : bad;
    }
    case "checklist.toggle":
      return only("itemId", "done") && ID(value.itemId) !== null && typeof value.done === "boolean"
        ? { ok: true, value: { type: "checklist.toggle", itemId: value.itemId as string, done: value.done } } : bad;
    case "checklist.remove":
      return only("itemId") && ID(value.itemId) !== null
        ? { ok: true, value: { type: "checklist.remove", itemId: value.itemId as string } } : bad;
    case "occurrence.set":
      return only("date", "status") && isIsoDate(value.date) &&
        (value.status === "open" || value.status === "done" || value.status === "skipped")
        ? { ok: true, value: { type: "occurrence.set", date: value.date, status: value.status } } : bad;
    case "time.add":
      return only("start", "end") && isInstant(value.start) && isInstant(value.end) &&
        Date.parse(value.end) > Date.parse(value.start) &&
        Date.parse(value.end) - Date.parse(value.start) <= 24 * 3_600_000
        ? { ok: true, value: { type: "time.add", start: value.start, end: value.end } } : bad;
    case "time.remove":
      return only("entryId") && ID(value.entryId) !== null
        ? { ok: true, value: { type: "time.remove", entryId: value.entryId as string } } : bad;
    case "consent.grant":
      return only("teamId", "agentId") && ID(value.teamId) !== null && ID(value.agentId) !== null
        ? { ok: true, value: { type: "consent.grant", teamId: value.teamId as string, agentId: value.agentId as string } } : bad;
    case "link": {
      if (!only("issueIds", "requestIds", "candidateIds")) return bad;
      const lists: Record<string, string[]> = {};
      for (const k of ["issueIds", "requestIds", "candidateIds"]) {
        if (value[k] === undefined) continue;
        const list = parseList(value[k], 50, ID);
        if (!list) return bad;
        lists[k] = list;
      }
      return { ok: true, value: { type: "link", ...lists } };
    }
    default:
      return { ok: false, message: "Unknown command." };
  }
}

/**
 * Applies a validated command to a copy of the task. Returns an error message when the
 * command does not fit the current state. Authorisation is checked by the caller.
 */
export function applyCommand(current: PersonalTask, command: TaskCommand, now: Instant): Parsed<PersonalTask> {
  const task = JSON.parse(JSON.stringify(current)) as PersonalTask;
  const fail = (message: string): Parsed<PersonalTask> => ({ ok: false, message });
  switch (command.type) {
    case "update":
      Object.assign(task, command.patch);
      break;
    case "complete":
      task.status = "done";
      break;
    case "reopen":
      task.status = "open";
      break;
    case "delete":
      task.status = "deleted";
      task.timer = null;
      break;
    case "checklist.add":
      if (task.checklist.length >= 100) return fail("The checklist is full.");
      task.checklist.push({ id: nextId(task, "c"), text: command.text, done: false });
      break;
    case "checklist.toggle": {
      const item = task.checklist.find(i => i.id === command.itemId);
      if (!item) return fail("Checklist item not found.");
      item.done = command.done;
      break;
    }
    case "checklist.remove": {
      const before = task.checklist.length;
      task.checklist = task.checklist.filter(i => i.id !== command.itemId);
      if (task.checklist.length === before) return fail("Checklist item not found.");
      break;
    }
    case "occurrence.set":
      if (!isOccurrenceDate(task, command.date)) return fail("The date is not an occurrence of this task.");
      if (command.status === "open") delete task.occurrences[command.date];
      else task.occurrences[command.date] = command.status;
      break;
    case "time.add":
      if (task.timeEntries.length >= 1000) return fail("Too many time entries.");
      task.timeEntries.push({ id: nextId(task, "t"), source: "manual", start: command.start, end: command.end });
      break;
    case "time.remove": {
      const before = task.timeEntries.length;
      task.timeEntries = task.timeEntries.filter(e => e.id !== command.entryId);
      if (task.timeEntries.length === before) return fail("Time entry not found.");
      break;
    }
    case "timer.start":
      if (task.timer) return fail("The timer is already running.");
      task.timer = { startedAt: now };
      break;
    case "timer.stop":
      if (!task.timer) return fail("The timer is not running.");
      if (Date.parse(now) > Date.parse(task.timer.startedAt)) {
        task.timeEntries.push({ id: nextId(task, "t"), source: "timer", start: task.timer.startedAt, end: now });
      }
      task.timer = null;
      break;
    case "consent.grant": {
      const pair = `${command.teamId}/${command.agentId}`;
      if (!task.access.consents.includes(pair)) task.access.consents.push(pair);
      break;
    }
    case "link":
      for (const k of ["issueIds", "requestIds", "candidateIds"] as const) {
        for (const id of command[k] ?? []) if (!task.links[k].includes(id)) task.links[k].push(id);
      }
      break;
  }
  const invariant = checkTaskInvariants(task);
  if (invariant) return fail(invariant);
  recordDueChange(current, task, now);
  task.updatedAt = now;
  return { ok: true, value: task };
}

/** Most due values kept per task. The first (earliest known) entry is always kept. */
export const MAX_DUE_HISTORY = 50;

/**
 * Appends the new due state when it actually changed. A task written before due history existed
 * gets its creation value only when it was never edited (so that value is known); otherwise the
 * history is marked partial and nothing earlier is invented.
 */
export function recordDueChange(before: PersonalTask, after: PersonalTask, now: Instant): void {
  if (before.dueDate === after.dueDate && before.dueTime === after.dueTime) return;
  let history = Array.isArray(before.dueHistory) ? before.dueHistory.map(e => ({ ...e })) : null;
  if (!history) {
    const untouched = before.updatedAt === before.createdAt;
    history = untouched ? [{ at: before.createdAt, dueDate: before.dueDate, dueTime: before.dueTime }] : [];
    if (!untouched) after.dueHistoryPartial = true;
  }
  const last = history.at(-1);
  // A retried or repeated edit to the same value adds nothing.
  if (!last || last.dueDate !== after.dueDate || last.dueTime !== after.dueTime)
    history.push({ at: now, dueDate: after.dueDate, dueTime: after.dueTime });
  if (history.length > MAX_DUE_HISTORY) history = [history[0]!, ...history.slice(history.length - (MAX_DUE_HISTORY - 1))];
  after.dueHistory = history;
}

export function ownerView(task: PersonalTask, version: number): TaskView {
  return { ...task, version, trackedMinutes: trackedMinutes(task.timeEntries) };
}
