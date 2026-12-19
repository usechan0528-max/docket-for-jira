import { settleCall } from "../domain/budget";
import { createHash } from "node:crypto";
import type { BudgetLimit } from "../domain/budget.js";
import type {
  Area, GuardianBudgetPort, IncidentEvent, IncidentEvidence, IncidentSignal
} from "../domain/guardian/index.js";
import type { ValidationError } from "../domain/requests/types.js";
import { advanceRun, initialLedger, type Gate, type Job, type Ledger } from "../domain/runs.js";
import { guardianSubmit, type GuardianHostDeps } from "./hosts/guardian.js";
import type { StoredResult } from "./project/types.js";
import type { RevisionStore } from "./storage.js";

/**
 * Guardian (P18) event wiring for Track B paths.
 *
 * - analysisIncident turns one committed shared-analysis result version into an incident.
 *   Code settles everything it can: a normal result has no signals, a model claim the
 *   validator rejected is a clear violation (denied), a change limited to Docket's own comment
 *   is a self event. Only conflicting decisions and third-party agreements stay ambiguous.
 * - ledgerGuardianBudget reserves and settles a Guardian call through Track A's run engine
 *   (advanceRun, Job.kind "guardian") on the execution ledger, so the call counts against the
 *   incident's root task, the installation and the guardian scope, and appears in usage views.
 * - guardianEvents is the port event paths call. It never throws into the reporting path.
 *
 * The release gate stays in guardianSubmit: while it is closed nothing is reviewed or reserved.
 */

const hash = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

/** Validation failures that mean code rejected a model claim outright. */
const CLEAR_VIOLATIONS = new Set<ValidationError["code"]>([
  "unknown_source", "stale_revision", "quote_not_in_source", "responder_not_mentioned"
]);
const MAX_EVIDENCE = 20;

export function analysisIncident(input: { installationId: string; projectId: string; result: StoredResult }):
    IncidentEvent | null {
  const { installationId, projectId, result } = input;
  const assessment = result.assessment;
  if (assessment.status !== "current" || assessment.projectId !== projectId ||
      assessment.installationId !== installationId) return null;
  const signals = new Set<IncidentSignal>();
  let conflictRepeats = 0;
  const flagged = assessment.requests.filter(request => {
    const conflict = request.reasons.includes("conflicting_evidence") || request.reasons.includes("decision_conflict");
    const thirdParty = request.reasons.includes("third_party_claim");
    if (conflict) {
      signals.add("decision_conflict");
      conflictRepeats = Math.max(conflictRepeats,
        request.evidence.filter(e => e.outcome === "approved" || e.outcome === "rejected").length);
    }
    if (thirdParty) signals.add("unsupported_agreement");
    return conflict || thirdParty;
  });
  const denied = assessment.errors.some(error => CLEAR_VIOLATIONS.has(error.code));
  const selfOnly = signals.size === 0 && assessment.dropped.length > 0 &&
    assessment.dropped.every(drop => drop.reason === "app_authored");
  // Shared analysis never holds restricted comments, so every cited source is shareable.
  const seen = new Set<string>();
  const evidence: IncidentEvidence[] = [];
  for (const ref of (flagged.length ? flagged : assessment.requests).flatMap(r => r.evidence)) {
    if (seen.has(ref.sourceId) || evidence.length >= MAX_EVIDENCE) continue;
    seen.add(ref.sourceId);
    evidence.push({ sourceId: ref.sourceId, revision: ref.revision, visibility: "shared", excerpt: ref.quote });
  }
  const issue = assessment.issueId;
  return {
    incidentId: `analysis:${projectId}:${issue}`,
    version: result.resultVersion,
    area: { installationId, kind: "project", projectId },
    teamId: `project:${projectId}`,
    agentId: assessment.interpreter.role || "interpreter",
    // Keep each version distinct within the original project interpreter budget.
    taskId: `analysis:${projectId}:${issue}@${result.resultVersion}`,
    rootTaskId: "project:"+projectId+":"+issue,
    origin: selfOnly ? "app" : "jira",
    ruleOutcome: denied ? "denied" : signals.size ? "ambiguous" : "allowed",
    signals: [...signals].sort(),
    ...(signals.has("decision_conflict") ? { conflictRepeats } : {}),
    taskAiAccess: "allowed",
    evidence,
    evidenceVersion: assessment.fingerprint
  };
}

export interface GuardianLedgerOptions {
  userId?: string;
  version?: string;
  /** Server-derived limits for a root task: must include installation, root:<id> and guardian. */
  limits(rootTaskId: string): Promise<BudgetLimit[]>;
  now(): number;
  /** Upper bound for one review, used as the job deadline. */
  deadlineMs?: number;
}

const GUARDIAN_TARGET = "guardian";
const SETTLED_RESULT = {
  conclusion: "Guardian review recorded", uncertainty: "The recommendation is kept in Guardian activity",
  nextAction: "none", sourceIds: [GUARDIAN_TARGET]
};

/** GuardianBudgetPort over Track A's execution ledger, one CAS per transition. */
export function ledgerGuardianBudget(store: RevisionStore, installationId: string,
                                     options: GuardianLedgerOptions): GuardianBudgetPort {
  const scope = { installationId, area: "execution" as const };
  const ledgerId = (callId: string) => "guardian-" + hash(callId, 40);
  const areas = new Map<string, Area>();
  const inputVersion = options.version ? hash(options.version) : GUARDIAN_TARGET;
  const gate = (area: Area, now: number, limits: BudgetLimit[], maxCost: number | null): Gate => ({
    now, area, userId: options.userId, authorized: true, approvalValid: true, inputVersion, limits, maxCost
  });
  const apply = (callId: string, step: (state: Ledger, id: string) => Ledger) =>
    store.transition<Ledger, void>(scope, "ledger", initialLedger(), state => ({ state: step(state, ledgerId(callId)), result: undefined }));
  const finish = async (callId: string, cost: number | null, failure: "unknown" | "permanent" | null) => {
    const area = areas.get(callId);
    if (!area) throw Error("NOT_AVAILABLE");
    await apply(callId, (state, id) => {
      // A late receipt changes accounting only. Never restart a failed review.
      if (failure === null && cost !== null && state.budget.calls.some(c => c.id === id && c.status === "unknown")) {
        const settled = settleCall(state.budget, id, cost, options.now());
        if (!settled.ok) throw Error("INVALID_SETTLEMENT");
        return { ...state, budget: settled.state };
      }
      return advanceRun(state,
      failure === null ? { type: "finish", callId: id, cost, result: SETTLED_RESULT }
        : { type: "fail", callId: id, cost, reason: failure },
      gate(area, options.now(), [], null));
    });
    if (failure !== "unknown") areas.delete(callId);
  };
  return {
    async reserve(request) {
      if (request.area.installationId !== installationId || request.guardian !== true) {
        return { ok: false, reason: "INVALID_REQUEST" };
      }
      try {
        const limits = await options.limits(request.rootTaskId);
        const now = options.now();
        await apply(request.callId, (state, id) => {
          const parent = state.jobs.find(j => j.rootTaskId === request.rootTaskId);
          const deadline = now + (options.deadlineMs ?? 10 * 60_000);
          const job: Job = {
            rootTaskId: request.rootTaskId, taskId: request.rootTaskId, runId: id, agentRunId: id,
            skillRunId: GUARDIAN_TARGET, teamId: parent?.teamId ?? GUARDIAN_TARGET, callId: id, action: "guardian.review",
            target: GUARDIAN_TARGET, inputVersion, path: [GUARDIAN_TARGET],
            sourceRefs: [GUARDIAN_TARGET], deadline: Math.min(deadline, parent?.deadline ?? deadline),
            stopEpoch: state.safety.stopEpoch, kind: "guardian"
          };
          const at = gate(request.area, now, limits, request.maxCost);
          return advanceRun(advanceRun(state, { type: "enqueue", job }, at), { type: "start", callId: id }, at);
        });
        areas.set(request.callId, structuredClone(request.area));
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "BUDGET_UNAVAILABLE" };
      }
    },
    // Settles exactly once: the run engine refuses a second settlement of a finished job.
    settle(callId, actualCost) {
      return actualCost === null ? finish(callId, null, "unknown") : finish(callId, actualCost, null);
    },
    // Nothing was dispatched: close the reservation at zero cost.
    release(callId) {
      return finish(callId, 0, "permanent");
    }
  };
}

export interface GuardianEventPort {
  submit(incident: IncidentEvent, remainingMs?: () => number): Promise<void>;
}

/** The port event paths use. Guardian outcomes are recorded by Guardian; failures stay local. */
export function guardianEvents(deps: GuardianHostDeps): GuardianEventPort {
  return {
    async submit(incident, remainingMs) {
      try {
        const {result:{outcome}}=await guardianSubmit(deps, incident, remainingMs);
        console.info("Docket guardian outcome",outcome.kind,"reason" in outcome && (outcome.kind==="human_review" || outcome.kind==="skipped") ? outcome.reason:"recorded");
      } catch { console.warn("Docket guardian unavailable"); }
    }
  };
}

/** Incidents for result versions committed since `before` (issueId → resultVersion). */
export function changedIncidents(installationId: string, projectId: string, before: ReadonlyMap<string, number>,
                                 after: readonly StoredResult[]): IncidentEvent[] {
  return after.flatMap(result => {
    if ((before.get(result.assessment.issueId) ?? 0) >= result.resultVersion) return [];
    const incident = analysisIncident({ installationId, projectId, result });
    return incident ? [incident] : [];
  });
}
