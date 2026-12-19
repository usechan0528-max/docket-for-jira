import type { AssessedRequest, EvidenceRelation } from "./types.js";

/**
 * Timing facts of one assessed request for Work Insights (P15). Taken only from validated evidence:
 * the request's own source time, the first reply from an eligible responder and the evidence that
 * fulfilled it. An acknowledgement or promise is a response, never a fulfilment. A third-party claim
 * or a withdrawal is neither. Anything that cannot be shown stays null (unknown), never zero.
 */
export interface RequestTimeline {
  readonly requestId: string;
  readonly requestedAtMs: number | null;
  readonly firstResponseAtMs: number | null;
  readonly fulfilledAtMs: number | null;
  /** Who the request waits on, for recurring-bottleneck grouping. Null when nobody can be named. */
  readonly dependencyKey: string | null;
}

const RESPONSES: ReadonlySet<EvidenceRelation> = new Set(["acknowledgement", "promise", "rejection", "conditional", "fulfillment"]);
const time = (value: string) => { const ms = Date.parse(value); return Number.isFinite(ms) ? ms : null; };

export function requestTimeline(request: AssessedRequest): RequestTimeline {
  const requestedAtMs = time(request.requestedAt);
  const responders = new Set(request.responderIds);
  const after = (ms: number | null): ms is number => ms !== null && requestedAtMs !== null && ms > requestedAtMs;
  const replies = request.evidence
    .filter(e => RESPONSES.has(e.relation) && (responders.size === 0 || responders.has(e.authorId)))
    .map(e => ({ relation: e.relation, author: e.authorId, at: time(e.createdAt) }))
    .filter((e): e is { relation: EvidenceRelation; author: string; at: number } => after(e.at))
    .sort((a, b) => a.at - b.at);
  const firstResponseAtMs = replies[0]?.at ?? null;
  // Fulfilled only in the evaluated state, and at the time of evidence from whoever fulfilled it.
  const fulfilment = request.state === "fulfilled"
    ? replies.filter(r => r.relation === "fulfillment" && (!request.fulfilledBy || r.author === request.fulfilledBy)).at(-1) : undefined;
  const dependencyKey = request.responderIds.length
    ? "responder:" + [...new Set(request.responderIds)].sort().join(",")
    : request.role ? "role:" + request.role : null;
  return { requestId: request.id, requestedAtMs, firstResponseAtMs, fulfilledAtMs: fulfilment?.at ?? null, dependencyKey };
}

/**
 * One task can link several requests. The task waits from the earliest request, is first answered
 * when its earliest request is, and is fulfilled only once every linked request is.
 */
export function combineTimelines(timelines: readonly RequestTimeline[]): Omit<RequestTimeline, "requestId"> | null {
  const known = timelines.filter(t => t.requestedAtMs !== null);
  if (!known.length) return null;
  const first = [...known].sort((a, b) => a.requestedAtMs! - b.requestedAtMs!)[0]!;
  const allFulfilled = known.every(t => t.fulfilledAtMs !== null);
  const keys = [...new Set(known.map(t => t.dependencyKey).filter((k): k is string => !!k))].sort();
  return {
    requestedAtMs: first.requestedAtMs,
    firstResponseAtMs: first.firstResponseAtMs,
    fulfilledAtMs: allFulfilled ? Math.max(...known.map(t => t.fulfilledAtMs!)) : null,
    dependencyKey: keys.length === 1 ? keys[0]! : keys.length ? keys.join("|") : null
  };
}
