import { shareableSources } from "../requests/index.js";
import type { AssessedRequest, IssueAssessment, IssueFacts } from "../requests/index.js";
import type {
  Citation, QaResult, QaStageOutput, QaVerdict, Readiness, ReadinessReason, ReportItem, SourceBasis
} from "./types.js";

const TEST_WORDS = /\b(qa|test|tests|testing|security|verification|regression)\b/i;

/** Jira link to the issue or to one comment, relative to the site so it opens in Jira. */
export function sourceLink(issueKey: string, sourceId?: string, kind?: "description" | "comment" | "title"): string {
  const base = `/browse/${encodeURIComponent(issueKey)}`;
  return sourceId && kind === "comment" ? `${base}?focusedCommentId=${encodeURIComponent(sourceId)}` : base;
}

export function sourceBasis(facts: IssueFacts, policyVersion: string): SourceBasis {
  return {
    policyVersion,
    sources: shareableSources(facts).map(source => ({ sourceId: source.id, revision: source.revision }))
  };
}

function toItem(request: AssessedRequest, facts: IssueFacts): ReportItem {
  const kinds = new Map(facts.sources.map(source => [source.id, source.kind]));
  const citations: Citation[] = request.evidence.map(e => ({
    sourceId: e.sourceId,
    revision: e.revision,
    authorId: e.authorId,
    createdAt: e.createdAt,
    quote: e.quote,
    relation: e.relation,
    ...(e.reference ? { reference: e.reference } : {}),
    link: sourceLink(facts.issueKey, e.sourceId, kinds.get(e.sourceId))
  }));
  return {
    itemId: request.id,
    kind: request.kind,
    deliverable: request.deliverable,
    state: request.state,
    reasons: [...request.reasons],
    outcome: request.outcome,
    requesterId: request.requesterId,
    owners: [...request.responderIds],
    link: sourceLink(facts.issueKey, request.sourceId, kinds.get(request.sourceId)),
    references: referencesOf(citations),
    citations,
    question: null
  };
}

export function referencesOf(citations: readonly Citation[]): string[] {
  return [...new Set(citations.flatMap(c => (c.reference ? [c.reference] : [])))];
}

export const isTest = (item: ReportItem) =>
  item.kind !== "approval" && item.kind !== "delivery"
  && (item.outcome === "pass" || item.outcome === "fail" || TEST_WORDS.test(item.deliverable));

export const isMaterial = (item: ReportItem) => item.kind === "delivery";

export function qaVerdict(tests: readonly ReportItem[], materials: readonly ReportItem[]): QaVerdict {
  if (tests.some(t => t.outcome === "fail" || t.outcome === "rejected")) return "fail";
  if (tests.length === 0) return "unverified";
  if ([...tests, ...materials].some(item => item.state !== "fulfilled")) return "unverified";
  return "pass";
}

/**
 * QA stage output built by code from the shared per-type judgement (evaluateRequest via
 * analyzeIssue): test results and presence of materials, each with source citations.
 */
export function buildQaOutput(
  assessment: IssueAssessment, facts: IssueFacts, policyVersion: string, modelVersion: string
): QaStageOutput {
  const items = assessment.requests.map(request => toItem(request, facts));
  const tests = items.filter(isTest);
  const materials = items.filter(isMaterial);
  const result: QaResult = { verdict: qaVerdict(tests, materials), tests, materials };
  return { result, items, basis: sourceBasis(facts, policyVersion), modelVersion };
}

export const isUnresolved = (item: ReportItem) => item.state === "waiting" || item.state === "needs_review"
  || item.state === "unknown";

/**
 * Release readiness is decided by code. "ready" needs a fulfilled, approved release
 * approval, no unresolved requests and a passing QA result; nothing is assumed.
 */
export function readiness(qa: QaStageOutput | null): { readiness: Readiness; reasons: ReadinessReason[] } {
  if (!qa) return { readiness: "cannot_verify", reasons: ["qa_unavailable"] };
  const reasons: ReadinessReason[] = [];
  if (qa.result.verdict === "fail") reasons.push("qa_failed");
  if (qa.result.verdict === "unverified") reasons.push("qa_unverified");
  if (qa.items.some(isUnresolved)) reasons.push("unresolved_requests");
  const approved = qa.items.some(item => item.kind === "approval" && item.state === "fulfilled"
    && item.outcome === "approved");
  if (!approved) reasons.push("no_release_approval");
  return { readiness: reasons.length === 0 ? "ready" : "not_ready", reasons };
}
