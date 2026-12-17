import { actionFor, Guardian, type GuardianDeps } from "./guardian.js";
import { resolvePolicy } from "./policy.js";
import {
  GUARDIAN_MODES, type GuardianMode, type IncidentEvent, type InstallationGuardianPolicy, type Recommendation,
  type SafetyAction
} from "./types.js";

export interface ModeComparison {
  mode: GuardianMode;
  modelCalls: number;
  outcomes: { incidentId: string; kind: string; reason?: string; recommendation?: Recommendation | "none" }[];
  /** Actions submitted to the Safety Engine, in event order. */
  actions: SafetyAction[];
}

/**
 * Replays the same first-integration input under each mode with fresh ports, so call
 * counts and recommended actions can be compared side by side (first integration = Off).
 */
export async function compareModes(events: readonly IncidentEvent[], installation: InstallationGuardianPolicy,
                                   makeDeps: (mode: GuardianMode) => GuardianDeps): Promise<ModeComparison[]> {
  const rows: ModeComparison[] = [];
  for (const mode of GUARDIAN_MODES) {
    const guardian = new Guardian(makeDeps(mode));
    const policy = { ...installation, settings: { ...installation.settings, mode } };
    const row: ModeComparison = { mode, modelCalls: 0, outcomes: [], actions: [] };
    for (const event of events) {
      const { outcome } = await guardian.reviewIncident(event, resolvePolicy(policy, null, event.area));
      if (outcome.kind === "reviewed") {
        row.outcomes.push({ incidentId: event.incidentId, kind: outcome.kind,
          recommendation: outcome.decision.recommendation });
        if (outcome.enforcement.submitted && outcome.decision.recommendation !== "none") {
          row.actions.push(actionFor(outcome.decision.recommendation));
        }
      } else {
        row.outcomes.push({ incidentId: event.incidentId, kind: outcome.kind, reason: outcome.reason });
      }
    }
    row.modelCalls = guardian.stats().modelCalls;
    rows.push(row);
  }
  return rows;
}
