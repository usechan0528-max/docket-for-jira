import type { Interpretation, ModelSource, RequestCandidate, ResponseClaim, ValidationError } from "./types.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = new Set(["approval", "delivery", "answer", "action", "promise", "review"]);
const ASSIGNMENTS = new Set(["single", "any", "all", "role", "unknown"]);
const RELATIONS = new Set(["fulfillment", "acknowledgement", "promise", "rejection", "conditional",
  "withdrawal", "third_party_claim", "unrelated"]);
const OUTCOMES = new Set(["approved", "rejected", "pass", "fail", "provided", "answered"]);

const isString = (value: unknown): value is string => typeof value === "string";
const optionalString = (value: unknown) => value === undefined || isString(value);

function candidateShape(value: unknown): value is RequestCandidate {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  const target = c.target as Record<string, unknown> | undefined;
  return isString(c.sourceId) && isString(c.revision) && isString(c.quote) && isString(c.deliverable)
    && Number.isInteger(c.unit) && (c.unit as number) >= 0
    && KINDS.has(c.kind as string) && ASSIGNMENTS.has(c.assignment as string)
    && Array.isArray(c.responderIds) && c.responderIds.every(isString)
    && optionalString(c.role) && optionalString(c.dueDate)
    && (target === undefined || (typeof target === "object" && target !== null
      && optionalString(target.subject) && optionalString(target.version)));
}

function claimShape(value: unknown): value is ResponseClaim {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  const request = c.request as Record<string, unknown> | undefined;
  return isString(c.sourceId) && isString(c.revision) && isString(c.quote)
    && typeof request === "object" && request !== null && isString(request.sourceId)
    && Number.isInteger(request.unit)
    && RELATIONS.has(c.relation as string)
    && (c.outcome === undefined || OUTCOMES.has(c.outcome as string))
    && optionalString(c.targetVersion) && optionalString(c.reference) && optionalString(c.scheduledDate);
}

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Checks the model output against the exact input it was given. Any error holds the
 * whole new result for the issue (FUNCTIONAL_SPEC §1 "시간"): unknown source IDs,
 * stale revisions, quotes that do not occur in the source, and responders that are
 * not explicit mentions of the request source.
 */
export function validateInterpretation(
  sources: readonly ModelSource[],
  interpretation: Interpretation
): ValidationError[] {
  const byId = new Map(sources.map(source => [source.id, source]));
  const errors: ValidationError[] = [];
  const checkQuoted = (sourceId: string, revision: string, quote: string): ModelSource | null => {
    const source = byId.get(sourceId);
    if (!source) {
      errors.push({ code: "unknown_source", sourceId });
      return null;
    }
    if (source.revision !== revision) {
      errors.push({ code: "stale_revision", sourceId });
      return null;
    }
    if (typeof quote !== "string" || quote.trim().length === 0 || !source.text.includes(quote)) {
      errors.push({ code: "quote_not_in_source", sourceId });
      return null;
    }
    return source;
  };

  const units = new Set<string>();
  for (const candidate of interpretation.candidates) {
    if (!candidateShape(candidate)) {
      errors.push({ code: "malformed_output", sourceId: String((candidate as { sourceId?: unknown })?.sourceId ?? "") });
      continue;
    }
    const source = checkQuoted(candidate.sourceId, candidate.revision, candidate.quote);
    if (!source) continue;
    const unitKey = source.id + "#" + candidate.unit;
    if (units.has(unitKey)) errors.push({ code: "duplicate_unit", sourceId: source.id });
    units.add(unitKey);
    if (!Number.isInteger(candidate.unit) || candidate.unit < 0) {
      errors.push({ code: "invalid_unit", sourceId: source.id });
    }
    if (candidate.dueDate !== undefined && !isIsoDate(candidate.dueDate)) {
      errors.push({ code: "invalid_date", sourceId: source.id });
    }
    const responders = candidate.responderIds ?? [];
    const count = new Set(responders).size;
    const shapeOk =
      candidate.assignment === "single" ? count === 1 && responders.length === 1 :
      candidate.assignment === "any" || candidate.assignment === "all" ? count >= 2 && count === responders.length :
      candidate.assignment === "role" ? count === 0 && typeof candidate.role === "string" && candidate.role.trim() !== "" :
      candidate.assignment === "unknown" ? count === 0 : false;
    if (!shapeOk) errors.push({ code: "invalid_assignment", sourceId: source.id });
    if (candidate.kind === "promise") {
      // A promise is made by its author; the author is the responder.
      if (responders.some(id => id !== source.authorId)) errors.push({ code: "responder_not_mentioned", sourceId: source.id });
    } else if (responders.some(id => !source.mentions.includes(id))) {
      errors.push({ code: "responder_not_mentioned", sourceId: source.id });
    }
  }

  for (const claim of interpretation.claims) {
    if (!claimShape(claim)) {
      errors.push({ code: "malformed_output", sourceId: String((claim as { sourceId?: unknown })?.sourceId ?? "") });
      continue;
    }
    const source = checkQuoted(claim.sourceId, claim.revision, claim.quote);
    if (!source) continue;
    if (claim.scheduledDate !== undefined && !isIsoDate(claim.scheduledDate)) {
      errors.push({ code: "invalid_date", sourceId: source.id });
    }
  }
  return errors;
}
