import type { EffectiveGuardianPolicy, IncidentEvent, IncidentSignal, Sensitivity, SkipReason } from "./types.js";

export type Triage =
  | { route: "skip"; reason: SkipReason }
  | { route: "review"; trigger: "auto" | "explicit"; signals: IncidentSignal[] };

/** Repeats of the same decision conflict needed before it counts as ambiguous. */
const CONFLICT_REPEATS: Record<Sensitivity, number> = { low: 3, standard: 2, high: 1 };

/**
 * Code-only routing; no model is involved. Self-generated and monitoring events, AI-blocked
 * tasks and clear rule violations never reach Guardian. Normal processing is skipped unless
 * someone explicitly asks for a review. Only incidents code cannot settle are reviewed.
 */
export function triage(event: IncidentEvent, policy: EffectiveGuardianPolicy): Triage {
  if (event.origin === "app" || event.origin === "guardian") return { route: "skip", reason: "self_event" };
  if (event.taskAiAccess !== "allowed") return { route: "skip", reason: "ai_blocked" };
  if (event.ruleOutcome === "denied") return { route: "skip", reason: "rule_denied" };
  if (policy.mode === "off") return { route: "skip", reason: "guardian_off" };

  const signals = qualifyingSignals(event, policy.sensitivity);
  if (typeof event.reviewRequestedBy === "string" && event.reviewRequestedBy.trim()) {
    return { route: "review", trigger: "explicit", signals };
  }
  if (event.ruleOutcome === "allowed" && event.signals.length === 0) return { route: "skip", reason: "normal" };
  if (signals.length === 0) return { route: "skip", reason: "not_ambiguous" };
  return { route: "review", trigger: "auto", signals };
}

function qualifyingSignals(event: IncidentEvent, sensitivity: Sensitivity): IncidentSignal[] {
  const out = new Set<IncidentSignal>();
  for (const signal of Array.isArray(event.signals) ? event.signals : []) {
    if (signal === "purpose_drift" || signal === "unsupported_agreement") out.add(signal);
    if (signal === "decision_conflict" && (event.conflictRepeats ?? 1) >= CONFLICT_REPEATS[sensitivity]) out.add(signal);
  }
  return [...out].sort();
}
