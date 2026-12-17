/** A Jira transition or a linked reply alone cannot establish fulfillment. */
export type RequestState = "waiting" | "fulfilled" | "needs_review" | "excluded";
export type RequestType = "approval" | "delivery" | "answer";
export interface Evidence {
  sourceId: string;
  revision: string;
  authorId: string;
  relation: "request" | "acknowledgement" | "promise" | "fulfillment" | "withdrawal";
}
export interface TrackedRequest {
  id: string;
  issueId: string;
  requesterId: string;
  responderId: string | null;
  type: RequestType;
  state: RequestState;
  evidence: readonly Evidence[];
  due: string | null;
}
