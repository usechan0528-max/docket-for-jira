import { assessRequests } from "./evaluate.js";
import { estimateUnits, fingerprint, modelSources, shareableSources } from "./sources.js";
import { validateInterpretation } from "./validate.js";
import type {
  AnalysisResult, BudgetPort, HeldReason, Interpretation, Interpreter, IssueAssessment, IssueFacts,
  RequestPolicy, RoleDirectory, ValidationError
} from "./types.js";

export interface AnalyzeDeps {
  interpreter: Interpreter;
  budget: BudgetPort;
  /** Root task ID shared by every call this analysis makes (P16). */
  rootTaskId: string;
  roles?: RoleDirectory;
  /** Interpretation reuse keyed by fingerprint (P19). Only validated output is stored. */
  cache?: Map<string, Interpretation>;
  /** Model call timeout; the reservation is released when it fires. Default 60 s. */
  timeoutMs?: number;
}

/**
 * Analyses one issue for the shared project team (P14, P16, P17, P19).
 *
 * Code decides everything it can: scope, visibility, ordering, identity, citations and
 * state. The model is asked only to interpret changed shareable text, under a budget
 * reservation, and its output is validated before use. Any failure holds the new result
 * and keeps the previous confirmed requests. Nothing here can write to Jira.
 */
export async function analyzeIssue(
  facts: IssueFacts,
  policy: RequestPolicy,
  deps: AnalyzeDeps,
  previous?: IssueAssessment
): Promise<AnalysisResult> {
  const { interpreter, budget } = deps;
  const sources = shareableSources(facts);
  const inputs = modelSources(sources);
  let meta = { role: interpreter.role, modelVersion: interpreter.modelVersion };
  // A rules-only invocation can replay a validated interpretation without reviving its model grant.
  // Keep the original interpreter identity in the resulting fingerprint, never in the dispatch port.
  if (meta.modelVersion === "disabled" && facts.complete && inputs.length && previous?.status === "current"
      && previous.issueKey === facts.issueKey && previous.interpreter.role === meta.role
      && previous.fingerprint === fingerprint(facts, inputs, previous.policyVersion, previous.interpreter)) {
    const priorKey = fingerprint(facts, inputs, "instructions:" + (policy.instructionsVersion ?? policy.version),
      previous.interpreter);
    const prior = deps.cache?.get(priorKey);
    if (prior && validateInterpretation(inputs, prior).length === 0) meta = previous.interpreter;
  }
  const key = fingerprint(facts, inputs, policy.version, meta);
  // Interpretations depend only on sources and the free-text instructions, not on structured rules.
  const cacheKey = fingerprint(facts, inputs, "instructions:" + (policy.instructionsVersion ?? policy.version), meta);
  const usage = { role: interpreter.role, calls: 0, units: 0 };

  const base: IssueAssessment = {
    installationId: facts.installationId,
    projectId: facts.projectId,
    issueId: facts.issueId,
    issueKey: facts.issueKey,
    jiraStatus: { ...facts.status },
    status: "current",
    errors: [],
    fingerprint: key,
    policyVersion: policy.version,
    interpreter: meta,
    requests: [],
    dropped: []
  };
  // Previous results may only be shown while every cited source is still shareable
  // at the same revision; otherwise their quotes and counts are withheld (A07, A24).
  const current = new Map(sources.map(source => [source.id, source.revision]));
  const stillShareable = (request: IssueAssessment["requests"][number]) =>
    request.evidence.every(e => current.get(e.sourceId) === e.revision);
  const held = (reason: HeldReason, errors: ValidationError[] = []): AnalysisResult => {
    const sameScope = previous && previous.issueId === facts.issueId
      && previous.installationId === facts.installationId && previous.projectId === facts.projectId;
    const kept = sameScope ? previous.requests.filter(stillShareable) : null;
    return {
      assessment: {
        ...base,
        status: "held",
        heldReason: reason,
        errors,
        ...(facts.failedStage ? { failedStage: facts.failedStage } : {}),
        requests: kept ? kept.map(r => ({ ...r })) : [],
        dropped: []
      },
      usage,
      reused: false
    };
  };
  const assess = (interpretation: Interpretation, reused: boolean): AnalysisResult => {
    const { requests, dropped } = assessRequests(facts, sources, interpretation, policy, deps.roles);
    return { assessment: { ...base, requests, dropped }, usage, reused };
  };

  if (!facts.complete) return held("incomplete_collection");
  if (inputs.length === 0) return assess({ candidates: [], claims: [] }, false);

  const cached = deps.cache?.get(cacheKey);
  if (cached && (!interpreter.acceptsCached || interpreter.acceptsCached(cached))) return assess(cached, true);

  const estimate = estimateUnits(inputs);
  const reservation = budget.reserve({ rootTaskId: deps.rootTaskId, role: interpreter.role, estimateUnits: estimate });
  if (!reservation.ok) return held("budget_unavailable");

  let interpretation: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    usage.calls = 1;
    // The model gets a frozen copy; validation uses our own copy, so tampering cannot help it.
    const request = interpreter.interpret(deepFreeze(structuredClone({
      issueKey: facts.issueKey, policyVersion: policy.version, sources: inputs,
      ...(policy.instructionsText ? { instructions: policy.instructionsText } : {})
    })));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("model timeout")), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    });
    interpretation = await Promise.race([request, timeout]);
  } catch {
    budget.release(reservation.reservationId);
    return held("model_error");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  // Settled with the reserved estimate until the run engine reports metered usage.
  budget.settle(reservation.reservationId, estimate);
  usage.units = estimate;

  const shaped = normalise(interpretation);
  if (!shaped) return held("invalid_interpretation", [{ code: "malformed_output", sourceId: "" }]);
  const errors = validateInterpretation(inputs, shaped);
  if (errors.length > 0) return held("invalid_interpretation", errors);

  let result: AnalysisResult;
  try {
    result = assess(shaped, false);
  } catch {
    return held("invalid_interpretation", [{ code: "malformed_output", sourceId: "" }]);
  }
  deps.cache?.set(cacheKey, shaped);
  return result;
}

const DEFAULT_TIMEOUT_MS = 60_000;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Rejects structurally broken model output and detaches it from the model's objects. */
function normalise(value: unknown): Interpretation | null {
  if (!value || typeof value !== "object") return null;
  const { candidates, claims } = value as Partial<Interpretation>;
  if (!Array.isArray(candidates) || !Array.isArray(claims)) return null;
  try {
    return deepFreeze(structuredClone({ candidates: [...candidates], claims: [...claims] }));
  } catch {
    return null;
  }
}
