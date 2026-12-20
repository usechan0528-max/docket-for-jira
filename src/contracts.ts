import type { AssessedRequest, EvidenceRef, RequestKind } from "./domain/requests/types.js";

export type {
  RequestState, Assignment, Outcome, EvidenceRelation, IssueFacts, SourceBlock, SourceRecord,
  StateReason, RiskReason, AssessedRequest
} from "./domain/requests/types.js";

export type RequestType = RequestKind;
export type Evidence = EvidenceRef;

/** Transport spelling for the request engine's kind and explicit date. */
export interface TrackedRequest extends Pick<AssessedRequest,
  "id" | "issueId" | "requesterId" | "responderIds" | "assignment" | "role" | "state" |
  "replyLinked" | "outcome" | "reasons" | "risks" | "promisedDate"> {
  type: RequestType;
  evidence: readonly Evidence[];
  due: string | null;
}

export function toTrackedRequest(request: AssessedRequest): TrackedRequest {
  const { id, issueId, requesterId, responderIds, assignment, role, kind, state,
    replyLinked, outcome, reasons, risks, promisedDate, evidence, due } = request;
  return { id, issueId, requesterId, responderIds, assignment, role, type: kind, state,
    replyLinked, outcome, reasons, risks, promisedDate, evidence, due: due?.date ?? null };
}
