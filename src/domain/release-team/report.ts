import { shareableSources } from "../requests/index.js";
import type { IssueFacts, RequestPolicy } from "../requests/index.js";
import { isMaterial, isTest, isUnresolved, readiness, referencesOf } from "./qa.js";
import type {
  PmOutput, QaVerdict, ReleaseReport, ReleaseTask, ReleaseTeam, ReportFormat, ReportItem, StageFailure
} from "./types.js";

export const SOURCE_CHANGED_LABEL = "Source changed · Run again";
export const SOURCE_UNCHECKED_LABEL = "Source could not be fully checked · Run again";

/** Builds the creation-time record. With no QA result it says "cannot verify" and lists nothing. */
export function createReport(input: {
  reportId: string;
  team: ReleaseTeam;
  task: ReleaseTask;
  pm: PmOutput | null;
  pmModelVersion: string | null;
  qaFailure?: StageFailure;
  basis?: ReleaseReport["basis"];
  now: string;
}): ReleaseReport {
  const { task, team, pm } = input;
  const qa = task.qa ?? null;
  const decided = readiness(qa);
  const questions = new Map((pm?.questions ?? []).map(q => [q.itemId, q.text]));
  const items = (qa?.items ?? []).map(item => ({ ...item, question: questions.get(item.itemId) ?? null }));
  return {
    reportId: input.reportId,
    installationId: task.installationId,
    ownerAccountId: task.ownerAccountId,
    teamId: team.teamId,
    taskId: task.taskId,
    rootTaskId: task.rootTaskId,
    projectId: task.projectId,
    issueId: task.issueId,
    issueKey: task.issueKey,
    format: team.reportFormat,
    readiness: decided.readiness,
    reasons: decided.reasons,
    summary: pm?.summary ?? null,
    author: { role: "pm", modelVersion: input.pmModelVersion },
    qa: qa ? structuredClone(qa.result) : null,
    ...(input.qaFailure ? { qaFailure: input.qaFailure } : {}),
    items,
    basis: qa?.basis ?? input.basis ?? null,
    createdAt: input.now
  };
}

export interface ReportView {
  reportId: string;
  taskId: string;
  issueKey: string;
  issueLink: string;
  format: ReportFormat;
  readiness: ReleaseReport["readiness"];
  reasons: ReleaseReport["reasons"];
  summary: string | null;
  qa: null | {
    verdict: QaVerdict;
    counts: { tests: number; materials: number };
    tests?: ReportItem[];
    materials?: ReportItem[];
  };
  qaFailure?: StageFailure;
  unresolved: ReportItem[];
  resolved?: ReportItem[];
  createdAt: string;
  freshness: { status: "current" | "stale" | "unchecked"; label: string | null; checkedAt: string };
}

/**
 * Re-checks a stored report against the sources the caller can see now (A07, A24).
 * Citations whose source is no longer shareable at the same revision are removed; an
 * item whose request source is gone is removed entirely; an item that lost later
 * evidence keeps only its request and is marked unknown. The stored record is unchanged.
 */
export function viewReport(report: ReleaseReport, facts: IssueFacts, policy: RequestPolicy, now: string): ReportView {
  const current = new Map(shareableSources(facts).map(s => [s.id, s.revision]));
  const basis = report.basis;
  let lostSource = false;
  let status: ReportView["freshness"]["status"] = "current";
  if (!basis || !facts.complete) {
    status = "unchecked";
  } else {
    lostSource = basis.sources.some(s => current.get(s.sourceId) !== s.revision);
    const added = current.size !== basis.sources.length;
    if (lostSource || added || basis.policyVersion !== policy.version) status = "stale";
  }

  const visible = (item: ReportItem): ReportItem | null => {
    const citations = item.citations.filter(c => current.get(c.sourceId) === c.revision);
    const origin = item.citations[0];
    if (!origin || !citations.includes(origin)) return null;
    if (citations.length === item.citations.length) return { ...item, citations };
    return { ...item, citations, references: referencesOf(citations), state: "unknown", reasons: [], outcome: null,
      question: null };
  };
  const items = report.items.map(visible).filter((item): item is ReportItem => item !== null);
  const detailed = report.format === "detailed";
  const tests = items.filter(isTest);
  const materials = items.filter(isMaterial);

  return {
    reportId: report.reportId,
    taskId: report.taskId,
    issueKey: report.issueKey,
    issueLink: `/browse/${encodeURIComponent(report.issueKey)}`,
    format: report.format,
    readiness: report.readiness,
    reasons: [...report.reasons],
    // Prose may paraphrase evidence that is no longer visible, so it is withheld then.
    summary: lostSource ? null : report.summary,
    qa: report.qa
      ? {
        verdict: report.qa.verdict,
        counts: { tests: tests.length, materials: materials.length },
        ...(detailed ? { tests, materials } : {})
      }
      : null,
    ...(report.qaFailure ? { qaFailure: report.qaFailure } : {}),
    unresolved: items.filter(isUnresolved),
    ...(detailed ? { resolved: items.filter(item => !isUnresolved(item) && item.state !== "excluded") } : {}),
    createdAt: report.createdAt,
    freshness: {
      status,
      label: status === "stale" ? SOURCE_CHANGED_LABEL : status === "unchecked" ? SOURCE_UNCHECKED_LABEL : null,
      checkedAt: now
    }
  };
}
