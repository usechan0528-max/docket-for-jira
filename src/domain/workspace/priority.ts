import { effectiveDue, type Schedulable } from "./schedule.js";
import { daysBetween } from "./time.js";
import type { IsoDate, PriorityLevel } from "./types.js";

/** docs/WORKSPACE.md: urgency 30, manual priority 20, blocking others 15, project importance 10, dependency 10, promise 10, delay risk 5. */
export const PRIORITY_WEIGHTS = Object.freeze({
  urgency: 30,
  manualPriority: 20,
  blockingOthers: 15,
  projectImportance: 10,
  dependency: 10,
  promise: 10,
  delayRisk: 5
});

export type PriorityFactor = keyof typeof PRIORITY_WEIGHTS;

export const FACTOR_ORDER: readonly PriorityFactor[] =
  ["urgency", "manualPriority", "blockingOthers", "projectImportance", "dependency", "promise", "delayRisk"];

const LEVEL_VALUE: Record<PriorityLevel, number> = { highest: 1, high: 0.75, medium: 0.5, low: 0.25, lowest: 0 };

/** Days over which urgency decays from 1 (due today or overdue) to 0. */
export const URGENCY_HORIZON_DAYS = 14;

export interface PriorityItem extends Schedulable {
  priority?: PriorityLevel | null;
  projectId?: string | null;
}

export interface PriorityContext {
  today: IsoDate;
  /** All items in the list; used to count dependents. */
  items: readonly PriorityItem[];
  /** Owner-set importance per project, 0–1. */
  projectImportance?: Readonly<Record<string, number>>;
  capacityMinutes: number;
}

export interface FactorScore {
  factor: PriorityFactor;
  /** Normalised 0–1, or null when the data is missing. */
  value: number | null;
  weight: number;
  contribution: number;
}

export interface PriorityScore {
  /** 0–100. A planning aid for the owner, never a performance score for people. */
  score: number;
  factors: FactorScore[];
  missing: PriorityFactor[];
}

const round = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Recommended priority: each factor normalised to 0–1 and weighted. Missing data contributes 0 and is reported. */
export function recommendPriority(item: PriorityItem, context: PriorityContext): PriorityScore {
  const due = effectiveDue(item, context.today);
  const daysLeft = due ? daysBetween(context.today, due) : null;
  const count = (types: string[]) => item.relations.filter(r => types.includes(r.type)).length;
  const dependents = item.issueId
    ? context.items.filter(other => other.id !== item.id && other.status !== "done" &&
      other.relations.some(r => r.type === "dependency" && r.issueId === item.issueId)).length
    : 0;
  const importance = item.projectId ? context.projectImportance?.[item.projectId] : undefined;
  let delayRisk: number | null = null;
  if (item.estimateMinutes && daysLeft !== null) {
    delayRisk = daysLeft < 0 ? 1 : clamp(item.estimateMinutes / ((daysLeft + 1) * Math.max(1, context.capacityMinutes)));
  }
  const values: Record<PriorityFactor, number | null> = {
    urgency: daysLeft === null ? null : daysLeft <= 0 ? 1 : clamp(1 - daysLeft / URGENCY_HORIZON_DAYS),
    manualPriority: item.priority ? LEVEL_VALUE[item.priority] : null,
    blockingOthers: clamp(count(["requested", "blocking_others"]) / 2),
    projectImportance: typeof importance === "number" ? clamp(importance) : null,
    dependency: clamp(dependents / 2),
    promise: count(["promised"]) > 0 ? 1 : 0,
    delayRisk
  };
  const factors = FACTOR_ORDER.map(factor => {
    const value = values[factor] === null ? null : round(values[factor] as number);
    const weight = PRIORITY_WEIGHTS[factor];
    return { factor, value, weight, contribution: value === null ? 0 : round(value * weight) };
  });
  return {
    score: round(factors.reduce((sum, f) => sum + f.contribution, 0)),
    factors,
    missing: factors.filter(f => f.value === null).map(f => f.factor)
  };
}
