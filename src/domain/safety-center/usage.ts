import type { PriceEntry, UsageEntry, UsageLimit } from "./types.js";

const HOUR = 3_600_000;
type Kind = UsageEntry["kind"];

export interface PeriodUsage {
  from: string;
  calls: { model: number; tool: number; guardian: number; total: number };
  runs: number;
  tokens: { input: number; output: number; unmeasuredCalls: number };
  durationMs: number;
  peakConcurrency: number;
  cost: { reserved: number; estimated: number; confirmed: number; unmeasuredCalls: number; unconfirmedCalls: number };
  /** Guardian share. Already included in the totals above; never added again. */
  guardian: { calls: number; estimated: number; reserved: number };
  byKind: Record<Kind, { calls: number; estimated: number }>;
}

export interface Threshold {
  scope: string;
  period: UsageLimit["period"];
  measure: "calls" | "cost";
  used: number;
  limit: number;
  percent: number;
  level: 0 | 70 | 90 | 100;
  effect: "none" | "notify" | "limit_low_priority" | "stop_new_paid_calls";
}

export interface UsageView {
  currency: string;
  asOf: string;
  prices: PriceEntry[];
  periods: { day: PeriodUsage; week: PeriodUsage; month: PeriodUsage };
  forecast: { monthEnd: number | null; basis: "estimated" };
  thresholds: Threshold[];
  byArea: { label: string; calls: number; reserved: number; estimated: number }[];
}

export interface UsageInput {
  entries: UsageEntry[];
  prices: PriceEntry[];
  limits: UsageLimit[];
  currency: string;
  now: number;
  /** Include the per-area breakdown (admin view). Personal areas are always aggregated. */
  byArea?: boolean;
}

/** Same UTC windows as the budget ledger: day, ISO week from Monday, calendar month. */
export function windowStart(period: UsageLimit["period"], now: number): number {
  const date = new Date(now);
  if (period === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (period === "month") date.setUTCDate(1);
  return date.setUTCHours(0, 0, 0, 0);
}

function priceOf(prices: readonly PriceEntry[], currency: string, model: string | null, at:number): PriceEntry | null {
  return prices.filter(p => p.model === model && p.currency === currency && Date.parse(p.asOf)<=at &&
    [p.inputRate,p.outputRate].every(rate=>Number.isSafeInteger(rate) && rate>=0))
    .sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf))[0] ?? null;
}

/**
 * The app's own cost estimate for a settled call: measured tokens times the unit price,
 * or the metered settlement. Null means unmeasured; it is never shown as zero.
 */
export function estimateOf(entry: UsageEntry, prices: readonly PriceEntry[], currency: string): number | null {
  if (entry.status !== "settled") return null;
  const price = priceOf(prices, currency, entry.model, entry.startedAt);
  if (price && entry.inputTokens !== null && entry.outputTokens !== null) {
    return entry.inputTokens * price.inputRate + entry.outputTokens * price.outputRate;
  }
  return entry.settledCost;
}

function peak(entries: readonly UsageEntry[], now: number): number {
  const points: [number, number][] = [];
  for (const e of entries) {
    points.push([e.startedAt, 1], [Math.max(e.startedAt, e.endedAt ?? now), -1]);
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let max = 0;
  for (const [, delta] of points) {
    current += delta;
    max = Math.max(max, current);
  }
  return max;
}

function summarise(entries: readonly UsageEntry[], input: UsageInput, from: number): PeriodUsage {
  const inWindow = entries.filter(e => e.startedAt >= from && e.startedAt <= input.now);
  const byKind: PeriodUsage["byKind"] = {
    model: { calls: 0, estimated: 0 }, tool: { calls: 0, estimated: 0 }, guardian: { calls: 0, estimated: 0 }
  };
  const out: PeriodUsage = {
    from: new Date(from).toISOString(),
    calls: { model: 0, tool: 0, guardian: 0, total: 0 },
    runs: new Set(inWindow.map(e => e.rootTaskId)).size,
    tokens: { input: 0, output: 0, unmeasuredCalls: 0 },
    durationMs: 0,
    peakConcurrency: peak(inWindow, input.now),
    cost: { reserved: 0, estimated: 0, confirmed: 0, unmeasuredCalls: 0, unconfirmedCalls: 0 },
    guardian: { calls: 0, estimated: 0, reserved: 0 },
    byKind
  };
  for (const e of inWindow) {
    out.calls[e.kind] += 1;
    out.calls.total += 1;
    byKind[e.kind].calls += 1;
    if (e.kind !== "tool" && e.status !== "reserved") {
      if (e.inputTokens === null || e.outputTokens === null) out.tokens.unmeasuredCalls += 1;
      else {
        out.tokens.input += e.inputTokens;
        out.tokens.output += e.outputTokens;
      }
    }
    if (e.endedAt !== null) out.durationMs += Math.max(0, e.endedAt - e.startedAt);
    const reserved = e.status === "settled" ? 0 : e.reservedCost;
    const estimated = estimateOf(e, input.prices, input.currency);
    out.cost.reserved += reserved;
    if (estimated !== null) {
      out.cost.estimated += estimated;
      byKind[e.kind].estimated += estimated;
    } else if (e.status !== "reserved") {
      out.cost.unmeasuredCalls += 1;
    }
    if (e.confirmedCost !== null) out.cost.confirmed += e.confirmedCost;
    else if (e.status === "settled") out.cost.unconfirmedCalls += 1;
    if (e.kind === "guardian") {
      out.guardian.calls += 1;
      out.guardian.reserved += reserved;
      out.guardian.estimated += estimated ?? 0;
    }
  }
  return out;
}

function inLimitScope(scope: string, entry: UsageEntry): boolean {
  if (scope === "installation") return true;
  if (scope === "guardian") return entry.kind === "guardian";
  if (scope.startsWith("project:")) return entry.area.kind === "project" && entry.area.projectId === scope.slice(8);
  if (scope.startsWith("personal:")) {
    return entry.area.kind === "personal" && entry.area.ownerAccountId === scope.slice(9);
  }
  return false;
}

const EFFECT: Record<Threshold["level"], Threshold["effect"]> = {
  0: "none", 70: "notify", 90: "limit_low_priority", 100: "stop_new_paid_calls"
};

/** P17 thresholds: reservations count as used, so the limit stops calls before overrun. */
export function thresholds(input: UsageInput): Threshold[] {
  const out: Threshold[] = [];
  for (const limit of input.limits) {
    const from = windowStart(limit.period, input.now);
    const scoped = input.entries.filter(e => e.startedAt >= from && e.startedAt <= input.now && inLimitScope(limit.scope, e));
    const measures: [Threshold["measure"], number | undefined, number][] = [
      ["calls", limit.calls, scoped.length],
      ["cost", limit.cost, scoped.reduce((sum, e) =>
        sum + (e.status === "settled" ? 0 : e.reservedCost) + (estimateOf(e, input.prices, input.currency) ?? 0), 0)]
    ];
    for (const [measure, ceiling, used] of measures) {
      if (ceiling === undefined || !Number.isSafeInteger(ceiling) || ceiling < 0) continue;
      const percent = ceiling === 0 ? (used > 0 ? 100 : 0) : Math.floor((used * 100) / ceiling);
      const level: Threshold["level"] = percent >= 100 ? 100 : percent >= 90 ? 90 : percent >= 70 ? 70 : 0;
      out.push({ scope: limit.scope, period: limit.period, measure, used, limit: ceiling, percent, level,
        effect: EFFECT[level] });
    }
  }
  return out;
}

export function buildUsageView(input: UsageInput): UsageView {
  const { entries, now } = input;
  const monthFrom = windowStart("month", now);
  const month = summarise(entries, input, monthFrom);
  const elapsed = now - monthFrom;
  const next = new Date(monthFrom);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const monthLength = next.getTime() - monthFrom;
  const monthEnd = elapsed >= HOUR && month.cost.estimated > 0
    ? Math.round((month.cost.estimated * monthLength) / elapsed) : null;

  const byArea: UsageView["byArea"] = [];
  if (input.byArea) {
    const groups = new Map<string, UsageView["byArea"][number]>();
    for (const e of entries.filter(x => x.startedAt >= monthFrom && x.startedAt <= now)) {
      const label = e.area.kind === "project" ? "project:" + e.area.projectId : "personal (aggregated)";
      const group = groups.get(label) ?? { label, calls: 0, reserved: 0, estimated: 0 };
      group.calls += 1;
      group.reserved += e.status === "settled" ? 0 : e.reservedCost;
      group.estimated += estimateOf(e, input.prices, input.currency) ?? 0;
      groups.set(label, group);
    }
    const labels = [...groups.keys()].sort((a, b) =>
      (a.startsWith("personal") ? 1 : 0) - (b.startsWith("personal") ? 1 : 0) || (a < b ? -1 : a > b ? 1 : 0));
    for (const label of labels) byArea.push(groups.get(label)!);
  }

  return {
    currency: input.currency,
    asOf: new Date(now).toISOString(),
    prices: input.prices.map(p => ({ model: p.model, inputRate: p.inputRate, outputRate: p.outputRate,
      currency: p.currency, asOf: p.asOf })),
    periods: {
      day: summarise(entries, input, windowStart("day", now)),
      week: summarise(entries, input, windowStart("week", now)),
      month
    },
    forecast: { monthEnd, basis: "estimated" },
    thresholds: thresholds(input),
    byArea
  };
}
