import { addDays, isIsoDate, weekday } from "./time.js";
import type { ClockTime, IsoDate, PriorityLevel, Recurrence } from "./types.js";

export interface QuickAddResult {
  title: string;
  dueDate?: IsoDate;
  dueTime?: ClockTime;
  startDate?: IsoDate;
  recurrence?: Recurrence;
  estimateMinutes?: number;
  priority?: PriorityLevel;
  tags: string[];
  /** Tokens recognised as fields, for the preview chips. */
  recognized: Array<{ token: string; field: string }>;
}

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6
};
const PRIORITIES: readonly PriorityLevel[] = ["highest", "high", "medium", "low", "lowest"];
const UNITS: Record<string, Recurrence["freq"]> = {
  day: "daily", days: "daily", week: "weekly", weeks: "weekly", month: "monthly", months: "monthly"
};

function parseTime(token: string): ClockTime | null {
  const h24 = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(token);
  if (h24) return `${h24[1]!.padStart(2, "0")}:${h24[2]}`;
  const h12 = /^(1[0-2]|0?[1-9])(?::([0-5]\d))?(am|pm)$/.exec(token);
  if (!h12) return null;
  let hour = Number(h12[1]) % 12;
  if (h12[3] === "pm") hour += 12;
  return `${String(hour).padStart(2, "0")}:${h12[2] ?? "00"}`;
}

function parseDate(token: string, today: IsoDate): IsoDate | null {
  if (token === "today") return today;
  if (token === "tomorrow") return addDays(today, 1);
  if (isIsoDate(token)) return token;
  const day = WEEKDAYS[token];
  if (day === undefined) return null;
  return addDays(today, (day - weekday(today) + 7) % 7);
}

function parseEstimate(token: string): number | null {
  const m = /^~(?:(\d{1,3})h)?(?:(\d{1,4})m)?$/.exec(token);
  if (!m || (!m[1] && !m[2])) return null;
  const minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return minutes > 0 && minutes <= 10_080 ? minutes : null;
}

/**
 * Parses Quick add text. Sigils (#tag, !priority, ~estimate) are read anywhere; schedule
 * words (dates, times, repeats) only in the trailing run so titles such as
 * "Review the daily report" stay intact. `today` is the owner's date in their time zone.
 */
export function parseQuickAdd(text: string, options: { today: IsoDate }): QuickAddResult {
  const result: QuickAddResult = { title: "", tags: [], recognized: [] };
  const words: string[] = [];
  for (const raw of text.trim().split(/\s+/).filter(Boolean)) {
    const token = raw.toLowerCase();
    if (/^#[\p{L}\p{N}_-]{1,50}$/u.test(raw)) {
      const tag = raw.slice(1);
      if (!result.tags.includes(tag)) result.tags.push(tag);
      result.recognized.push({ token: raw, field: "tag" });
    } else if (token.startsWith("!") && PRIORITIES.includes(token.slice(1) as PriorityLevel)) {
      result.priority = token.slice(1) as PriorityLevel;
      result.recognized.push({ token: raw, field: "priority" });
    } else if (parseEstimate(token) !== null) {
      result.estimateMinutes = parseEstimate(token) as number;
      result.recognized.push({ token: raw, field: "estimate" });
    } else {
      words.push(raw);
    }
  }
  let end = words.length;
  const lower = (i: number) => words[i]?.toLowerCase() ?? "";
  const take = (count: number, field: string) => {
    result.recognized.push({ token: words.slice(end - count, end).join(" "), field });
    end -= count;
  };
  while (end > 0) {
    const last = lower(end - 1);
    const prev = lower(end - 2);
    const prev2 = lower(end - 3);
    if (result.recurrence === undefined) {
      if (last === "daily" || last === "weekly" || last === "monthly") {
        result.recurrence = { freq: last, interval: 1 };
        take(1, "recurrence");
        continue;
      }
      if (prev === "every" && UNITS[last]) {
        result.recurrence = { freq: UNITS[last]!, interval: 1 };
        take(2, "recurrence");
        continue;
      }
      if (prev2 === "every" && /^\d{1,3}$/.test(prev) && Number(prev) >= 1 && UNITS[last]) {
        result.recurrence = { freq: UNITS[last]!, interval: Number(prev) };
        take(3, "recurrence");
        continue;
      }
    }
    if (result.dueTime === undefined && parseTime(last)) {
      result.dueTime = parseTime(last) as ClockTime;
      take(prev === "at" ? 2 : 1, "time");
      continue;
    }
    if (result.dueDate === undefined && parseDate(last, options.today)) {
      result.dueDate = parseDate(last, options.today) as IsoDate;
      take(prev === "by" || prev === "on" || prev === "due" ? 2 : 1, "date");
      continue;
    }
    break;
  }
  result.title = words.slice(0, end).join(" ").trim();
  if (result.dueTime && !result.dueDate) result.dueDate = options.today;
  if (result.recurrence && !result.dueDate) result.startDate = options.today;
  return result;
}
