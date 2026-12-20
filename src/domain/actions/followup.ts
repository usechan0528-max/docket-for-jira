import type { AccountId, AssessedRequest, IssueAssessment, IssueFacts } from "../requests/index.js";
import { hashPayload } from "./payload.js";
import type { ActionDraft, PolicyMode } from "./types.js";

/**
 * Follow-up drafts (FUNCTIONAL_SPEC §4). Built from the request engine's AssessedRequest.
 * Copy writes only to the clipboard; Post goes through executeAction as a comment.
 */
export interface FollowUpDraft {
  draftId: string;
  installationId: string;
  ownerAccountId: AccountId;
  requestId: string;
  issueId: string;
  issueKey: string;
  version: number;
  body: string;
  /** hashPayload of the comment this draft would post. */
  payloadHash: string;
  /** The user changed the generated text; kept for review only once the basis changes. */
  edited: boolean;
  basis: {
    fingerprint: string;
    policyVersion: string;
    issueVersion: string;
    evidence: readonly { sourceId: string; revision: string }[];
  };
}

export type FollowUpIneligible =
  | "not_requester" | "self_request" | "uncertain_target" | "not_waiting" | "restricted_evidence";

export type FollowUpEligibility = { eligible: true } | { eligible: false; reason: FollowUpIneligible };

export type FollowUpCheck =
  | { status: "current" }
  | { status: "stale"; keepForReview: boolean }
  | { status: "withdrawn"; reason: "fulfilled" | "not_waiting" | "not_found" }
  | { status: "hidden" };

export interface FollowUpView {
  canCopy: boolean;
  canPost: boolean;
  text: string | null;
  status: FollowUpCheck["status"];
}

const publicAt = (facts: IssueFacts, sourceId: string) =>
  facts.sources.find(s => s.id === sourceId && s.visibility === "public");

/**
 * Only the requester of a single waiting request with a different, known responder gets a
 * follow-up, and only while every piece of its evidence is public at the same revision.
 */
export function followUpEligibility(request: AssessedRequest, viewer: AccountId, facts: IssueFacts): FollowUpEligibility {
  if (request.requesterId !== viewer) return { eligible: false, reason: "not_requester" };
  if (request.responderIds.includes(viewer)) return { eligible: false, reason: "self_request" };
  if (!(request.assignment === "single" || request.assignment === "all") || request.responderIds.length !== 1) {
    return { eligible: false, reason: "uncertain_target" };
  }
  if (request.state !== "waiting") return { eligible: false, reason: "not_waiting" };
  if (request.issueId !== facts.issueId) return { eligible: false, reason: "restricted_evidence" };
  const visible = request.evidence.every(e => publicAt(facts, e.sourceId)?.revision === e.revision);
  if (!visible) return { eligible: false, reason: "restricted_evidence" };
  return { eligible: true };
}

/** Plain text only: no mention markup, links, quotes or wiki formatting from model labels. */
function clean(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f@[\]{}|<>`*_~#^\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

export function followUpBody(request: AssessedRequest, issueKey: string, recipientName?: string): string {
  const name = recipientName ? clean(recipientName, 60) : "";
  const greeting = name || "Hi";
  const deliverable = clean(request.deliverable, 80);
  const lower = deliverable ? deliverable.charAt(0).toLowerCase() + deliverable.slice(1) : "requested result";
  const subject = request.target?.subject ? clean(request.target.subject, 80) : "";
  const about = (what: string) => (what.includes(issueKey) ? what : `${what} for ${issueKey}`);
  switch (request.kind) {
    case "approval":
      return `${greeting}, could you confirm whether you approve the ${about(subject || lower)}? ` +
        "If approval is pending, what still needs to happen?";
    case "review":
      return `${greeting}, could you share your review of the ${about(subject || lower)}? ` +
        "If it isn't done yet, what still needs to happen?";
    default:
      return `${greeting}, could you share the ${about(lower)}? If it isn't ready yet, what still needs to happen?`;
  }
}

export function followUpDraftId(requestId: string): string {
  return `followup:${requestId}`;
}

export function createFollowUpDraft(input: {
  request: AssessedRequest;
  assessment: IssueAssessment;
  facts: IssueFacts;
  viewer: AccountId;
  installationId: string;
  issueVersion: string;
  recipientName?: string;
}): FollowUpDraft | null {
  const { request, assessment, facts, viewer } = input;
  if (assessment.status !== "current" || assessment.issueId !== facts.issueId) return null;
  if (assessment.installationId !== input.installationId || facts.installationId !== input.installationId) return null;
  if (!assessment.requests.some(r => r.id === request.id)) return null;
  if (!followUpEligibility(request, viewer, facts).eligible) return null;
  const body = followUpBody(request, assessment.issueKey, input.recipientName);
  return {
    draftId: followUpDraftId(request.id),
    installationId: input.installationId,
    ownerAccountId: viewer,
    requestId: request.id,
    issueId: request.issueId,
    issueKey: assessment.issueKey,
    version: 1,
    body,
    payloadHash: hashPayload({ kind: "comment", issueId: request.issueId, body }),
    edited: false,
    basis: {
      fingerprint: assessment.fingerprint,
      policyVersion: assessment.policyVersion,
      issueVersion: input.issueVersion,
      evidence: request.evidence.map(e => ({ sourceId: e.sourceId, revision: e.revision }))
    }
  };
}

/** A user edit is preserved verbatim (no re-translation) and invalidates earlier approvals via the new hash. */
export function editFollowUpDraft(draft: FollowUpDraft, body: string): FollowUpDraft {
  return {
    ...draft,
    version: draft.version + 1,
    body,
    edited: true,
    payloadHash: hashPayload({ kind: "comment", issueId: draft.issueId, body })
  };
}

/** Re-checks a draft against the latest facts and assessment before showing, copying or posting it. */
export function checkFollowUp(
  draft: FollowUpDraft,
  latest: { facts: IssueFacts; assessment: IssueAssessment; viewer: AccountId; issueVersion: string }
): FollowUpCheck {
  const { facts, assessment, viewer } = latest;
  if (viewer !== draft.ownerAccountId || facts.issueId !== draft.issueId || assessment.issueId !== draft.issueId) {
    return { status: "hidden" };
  }
  if (facts.installationId !== draft.installationId || assessment.installationId !== draft.installationId) {
    return { status: "hidden" };
  }
  // Evidence that is gone or restricted hides the draft, including the user's own edits (A16).
  if (draft.basis.evidence.some(e => !publicAt(facts, e.sourceId))) return { status: "hidden" };
  const stale: FollowUpCheck = { status: "stale", keepForReview: draft.edited };
  if (assessment.status !== "current") return stale;

  const request = assessment.requests.find(r => r.id === draft.requestId);
  if (!request) return { status: "withdrawn", reason: "not_found" };
  if (request.state === "fulfilled") return { status: "withdrawn", reason: "fulfilled" };
  const eligibility = followUpEligibility(request, viewer, facts);
  if (!eligibility.eligible) {
    if (eligibility.reason === "not_requester" || eligibility.reason === "restricted_evidence") return { status: "hidden" };
    return { status: "withdrawn", reason: "not_waiting" };
  }
  const sameEvidence = request.evidence.length === draft.basis.evidence.length
    && request.evidence.every((e, i) => draft.basis.evidence[i]?.sourceId === e.sourceId
      && draft.basis.evidence[i]?.revision === e.revision);
  if (assessment.fingerprint !== draft.basis.fingerprint || assessment.policyVersion !== draft.basis.policyVersion
    || latest.issueVersion !== draft.basis.issueVersion || !sameEvidence) {
    return stale;
  }
  return { status: "current" };
}

/** What the panel may show. Copy-only and disabled configurations never offer Post (A20). */
export function followUpView(draft: FollowUpDraft, check: FollowUpCheck, mode: PolicyMode): FollowUpView {
  if (check.status === "current") {
    return {
      canCopy: draft.body.trim().length > 0,
      canPost: draft.body.trim().length > 0 && (mode === "automatic" || mode === "require_approval"),
      text: draft.body,
      status: "current"
    };
  }
  if (check.status === "stale") {
    return { canCopy: false, canPost: false, text: check.keepForReview ? draft.body : null, status: "stale" };
  }
  return { canCopy: false, canPost: false, text: null, status: check.status };
}

/** The comment action a current follow-up draft would execute. */
export function followUpActionDraft(draft: FollowUpDraft): ActionDraft {
  return {
    actionId: draft.draftId,
    installationId: draft.installationId,
    ownerAccountId: draft.ownerAccountId,
    draftVersion: draft.version,
    payload: { kind: "comment", issueId: draft.issueId, body: draft.body },
    payloadHash: draft.payloadHash,
    sourceVersion: draft.basis.issueVersion,
    proposedBy: "agent"
  };
}
