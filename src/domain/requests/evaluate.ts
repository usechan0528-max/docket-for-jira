import { compareSources } from "./sources.js";
import type {
  AccountId, AssessedRequest, ClaimEvidence, DroppedClaim, Evaluation, EvidenceRef, Interpretation,
  IssueFacts, Outcome, RequestBase, RequestCandidate, RequestPolicy, RiskReason, RoleDirectory,
  SourceRecord, StateReason
} from "./types.js";

export interface EvaluateOptions {
  roles?: RoleDirectory;
}

/** Whether an author may answer for the request at the given time. */
export function isEligibleResponder(
  request: Pick<RequestBase, "assignment" | "responderIds" | "role">,
  authorId: AccountId,
  at: string,
  roles?: RoleDirectory
): boolean {
  switch (request.assignment) {
    case "single":
    case "any":
    case "all":
      return request.responderIds.includes(authorId);
    case "role": {
      // A role unresolved when the request was made stays in review; later holders cannot close it.
      if (!request.role || !roles || request.responderIds.length === 0) return false;
      return roles.holders(request.role, at)?.includes(authorId) ?? false;
    }
    case "unknown":
      return false;
  }
}

/** A claim can only be linked when it is strictly later than the request source. */
export function followsRequest(request: Pick<RequestBase, "sourceId" | "requestedAt">, claim: { sourceId: string; createdAt: string }): boolean {
  return claim.sourceId !== request.sourceId && Date.parse(claim.createdAt) > Date.parse(request.requestedAt);
}

function initial(request: RequestBase): { state: Evaluation["state"]; reasons: StateReason[] } {
  if (request.assignment === "unknown") return { state: "needs_review", reasons: ["responder_unknown"] };
  if (request.assignment === "role" && request.responderIds.length === 0) {
    return { state: "needs_review", reasons: ["role_unresolved"] };
  }
  if (request.assignment === "any") return { state: "needs_review", reasons: ["shared_assignment"] };
  return { state: "waiting", reasons: [] };
}

/** Policy rule: some answer/review requests also need a real link or attachment. */
export function requiresLink(policy: RequestPolicy, request: Pick<RequestBase, "kind" | "deliverable">): boolean {
  if (request.kind !== "answer" && request.kind !== "review") return false;
  const deliverable = request.deliverable.toLowerCase();
  return (policy.rules?.requireLinkFor ?? []).some(word => word.trim() !== "" && deliverable.includes(word.toLowerCase()));
}

function hasValidReference(item: ClaimEvidence): boolean {
  return item.reference !== undefined && item.references.includes(item.reference);
}

function defaultOutcome(kind: RequestBase["kind"]): Outcome {
  return kind === "approval" ? "approved" : kind === "delivery" ? "provided" : "answered";
}

/**
 * Applies evidence to one request in time order (FUNCTIONAL_SPEC §2.1 step 4).
 * Jira status is not an input. Ineligible or earlier evidence is ignored.
 * Pure: the same request, policy and evidence always give the same evaluation.
 */
export function evaluateRequest(
  request: RequestBase,
  policy: RequestPolicy,
  evidence: readonly ClaimEvidence[],
  options: EvaluateOptions = {}
): Evaluation {
  const start = initial(request);
  let state = start.state;
  let reasons = new Set<StateReason>(start.reasons);
  const risks = new Set<RiskReason>();
  let replyLinked = false;
  let outcome: Outcome | null = null;
  let fulfilledBy: AccountId | null = null;
  let promisedDate: string | null = null;
  const applied: EvidenceRef[] = [request.origin];

  const fulfil = (item: ClaimEvidence, result: Outcome) => {
    const reopened = reasons.has("approval_withdrawn") || reasons.has("conflicting_evidence");
    state = "fulfilled";
    reasons = new Set(reopened ? ["reapproved"] : []);
    risks.delete("approval_withdrawn");
    risks.delete("conflicting_evidence");
    risks.delete("rejected");
    outcome = result;
    fulfilledBy = item.authorId;
    if (result === "fail") risks.add("quality_failed");
    else risks.delete("quality_failed");
  };
  const note = (reason: StateReason) => {
    if (state !== "fulfilled") reasons.add(reason);
  };

  // Only a strictly later approval can resolve conflicting evidence. At equal
  // times apply approvals first so rejection or withdrawal leaves review open.
  const approves = (item: ClaimEvidence) => item.relation === "fulfillment" && item.outcome === "approved";
  const ordered = [...evidence].sort((a, b) => {
    if (request.kind === "approval" && Date.parse(a.createdAt) === Date.parse(b.createdAt)) {
      const priority = Number(approves(b)) - Number(approves(a));
      if (priority !== 0) return priority;
    }
    return compareSources({ createdAt: a.createdAt, id: a.sourceId }, { createdAt: b.createdAt, id: b.sourceId });
  });
  for (const item of ordered) {
    if (!followsRequest(request, item)) continue;
    const thirdParty = item.relation === "third_party_claim";
    if (!thirdParty && !isEligibleResponder(request, item.authorId, item.createdAt, options.roles)) continue;
    applied.push(stripClaim(item));
    if (!thirdParty) replyLinked = true;

    switch (item.relation) {
      case "fulfillment": {
        if (request.kind === "approval") {
          if (item.outcome === "rejected") { reject(); break; }
          // Only an explicit "approved" outcome counts; "QA passed" or a missing outcome is not approval.
          if (item.outcome !== "approved") { note("acknowledged"); break; }
          // The approved version must be the requested one and must be cited in the reply itself.
          const wanted = request.target?.version;
          if (wanted !== undefined && (item.targetVersion !== wanted || !item.quote.includes(wanted))) {
            note("version_mismatch");
            break;
          }
          fulfil(item, "approved");
        } else if (request.kind === "delivery") {
          const ref = item.reference;
          if (ref === undefined || !item.references.includes(ref)) { note("missing_reference"); break; }
          fulfil(item, item.outcome ?? "provided");
        } else {
          if (requiresLink(policy, request) && !hasValidReference(item)) { note("missing_reference"); break; }
          fulfil(item, item.outcome ?? defaultOutcome(request.kind));
        }
        break;
      }
      case "acknowledgement":
        note("acknowledged");
        break;
      case "promise":
        if (item.scheduledDate !== undefined) promisedDate = item.scheduledDate;
        note("promised");
        break;
      case "conditional":
        note("conditional");
        break;
      case "rejection":
        if (request.kind === "approval") reject();
        else fulfil(item, "rejected");
        break;
      case "withdrawal":
        if (state === "fulfilled") {
          const reason = request.kind === "approval" ? "approval_withdrawn" : "conflicting_evidence";
          state = "needs_review";
          reasons = new Set([reason]);
          risks.add(reason);
          outcome = null;
          fulfilledBy = null;
        }
        break;
      case "third_party_claim":
        if (state !== "fulfilled") {
          state = "needs_review";
          reasons.add("third_party_claim");
        }
        break;
    }
  }

  function reject() {
    risks.add("rejected");
    if (state === "fulfilled") {
      state = "needs_review";
      reasons = new Set(["conflicting_evidence"]);
      risks.add("conflicting_evidence");
      outcome = "rejected";
      fulfilledBy = null;
      return;
    }
    reasons.add("rejected");
    outcome = "rejected";
  }

  return {
    state,
    reasons: [...reasons],
    risks: [...risks],
    replyLinked,
    outcome,
    fulfilledBy,
    promisedDate,
    evidence: applied
  };
}

function stripClaim(item: ClaimEvidence): EvidenceRef {
  const ref: EvidenceRef = {
    sourceId: item.sourceId, revision: item.revision, authorId: item.authorId,
    createdAt: item.createdAt, quote: item.quote, relation: item.relation
  };
  if (item.outcome !== undefined) ref.outcome = item.outcome;
  if (item.reference !== undefined) ref.reference = item.reference;
  return ref;
}

/** Builds request facts from validated candidates. IDs are stable per source unit. */
export function buildRequests(
  facts: IssueFacts,
  sources: readonly SourceRecord[],
  candidates: readonly RequestCandidate[],
  roles?: RoleDirectory
): { requests: RequestBase[]; dropped: DroppedClaim[] } {
  const byId = new Map(sources.map(source => [source.id, source]));
  const seen = new Set<string>();
  const requests: RequestBase[] = [];
  const dropped: DroppedClaim[] = [];
  const ordered = [...candidates].sort((a, b) => {
    const sa = byId.get(a.sourceId);
    const sb = byId.get(b.sourceId);
    const bySource = sa && sb ? compareSources(sa, sb) : 0;
    return bySource !== 0 ? bySource : a.unit - b.unit;
  });
  for (const candidate of ordered) {
    const source = byId.get(candidate.sourceId);
    if (!source) continue;
    if (source.appAuthored) {
      dropped.push({ sourceId: source.id, reason: "app_authored" });
      continue;
    }
    const baseId = `${facts.issueId}/${source.id}#${candidate.unit}`;
    if (seen.has(baseId)) continue;
    seen.add(baseId);

    const origin: EvidenceRef = {
      sourceId: source.id, revision: source.revision, authorId: source.authorId,
      createdAt: source.createdAt, quote: candidate.quote, relation: "request"
    };
    const requesterId = candidate.kind === "promise"
      ? (source.mentions.length === 1 ? source.mentions[0]! : source.authorId)
      : source.authorId;
    let responderIds: AccountId[] = candidate.kind === "promise" ? [source.authorId] : [...candidate.responderIds];
    if (candidate.assignment === "role" && candidate.role) {
      responderIds = [...(roles?.holders(candidate.role, source.createdAt) ?? [])];
    }
    const common = {
      issueId: facts.issueId,
      sourceId: source.id,
      unit: candidate.unit,
      requesterId,
      assignment: candidate.assignment,
      kind: candidate.kind,
      deliverable: candidate.deliverable,
      requestedAt: source.createdAt,
      due: candidate.dueDate ? { date: candidate.dueDate, kind: "explicit" as const } : null,
      origin,
      ...(candidate.role ? { role: candidate.role } : {}),
      ...(candidate.target ? { target: { ...candidate.target } } : {})
    };
    if (candidate.assignment === "all") {
      for (const responder of responderIds) {
        requests.push({ ...common, id: `${baseId}:${responder}`, responderIds: [responder] });
      }
    } else {
      requests.push({ ...common, id: baseId, responderIds });
    }
  }
  return { requests, dropped };
}

/**
 * Validated interpretation → assessed requests. Claims are routed to their request,
 * checked for order and responder eligibility, and deduplicated per request.
 */
export function assessRequests(
  facts: IssueFacts,
  sources: readonly SourceRecord[],
  interpretation: Interpretation,
  policy: RequestPolicy,
  roles?: RoleDirectory
): { requests: AssessedRequest[]; dropped: DroppedClaim[] } {
  const built = buildRequests(facts, sources, interpretation.candidates, roles);
  const dropped = [...built.dropped];
  const byId = new Map(sources.map(source => [source.id, source]));
  const evidence = new Map<string, ClaimEvidence[]>(built.requests.map(r => [r.id, []]));
  const linked = new Set<string>();

  for (const claim of interpretation.claims) {
    if (claim.relation === "unrelated") continue;
    const source = byId.get(claim.sourceId);
    if (!source) continue;
    if (source.appAuthored) {
      dropped.push({ sourceId: source.id, reason: "app_authored" });
      continue;
    }
    const targets = built.requests.filter(r => r.sourceId === claim.request.sourceId && r.unit === claim.request.unit);
    if (targets.length === 0) {
      dropped.push({ sourceId: source.id, reason: "unknown_request" });
      continue;
    }
    const item: ClaimEvidence = {
      sourceId: source.id, revision: source.revision, authorId: source.authorId, createdAt: source.createdAt,
      quote: claim.quote, relation: claim.relation, references: source.references,
      ...(claim.outcome !== undefined ? { outcome: claim.outcome } : {}),
      ...(claim.reference !== undefined ? { reference: claim.reference } : {}),
      ...(claim.targetVersion !== undefined ? { targetVersion: claim.targetVersion } : {}),
      ...(claim.scheduledDate !== undefined ? { scheduledDate: claim.scheduledDate } : {})
    } as ClaimEvidence;
    const thirdParty = claim.relation === "third_party_claim";
    const eligible = thirdParty ? targets : targets.filter(r => isEligibleResponder(r, source.authorId, source.createdAt, roles));
    if (eligible.length === 0) {
      dropped.push({ sourceId: source.id, requestId: targets[0]!.id, reason: "author_not_responder" });
      continue;
    }
    for (const request of eligible) {
      if (!followsRequest(request, { sourceId: source.id, createdAt: source.createdAt })) {
        dropped.push({ sourceId: source.id, requestId: request.id, reason: "precedes_request" });
        continue;
      }
      // The model may encode both approval and rejection as fulfillment.
      const decision = request.kind === "approval" && claim.relation === "fulfillment" ? claim.outcome : undefined;
      const key = JSON.stringify([request.id, source.id, claim.relation, decision]);
      if (linked.has(key)) continue;
      linked.add(key);
      evidence.get(request.id)!.push(item);
    }
  }

  const requests = built.requests.map(request => {
    const { origin: _origin, ...rest } = request;
    return { ...rest, ...evaluateRequest(request, policy, evidence.get(request.id) ?? [], roles ? { roles } : {}) };
  });
  return { requests, dropped };
}
