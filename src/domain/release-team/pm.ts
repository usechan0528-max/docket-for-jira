import { isUnresolved, readiness } from "./qa.js";
import type { PmInput, PmOutput, QaStageOutput, ReportFormat, ReportItem } from "./types.js";

const SUMMARY_LIMIT: Record<ReportFormat, number> = { brief: 400, detailed: 1500 };
const QUESTION_LIMIT = 300;

const summaryOf = (item: ReportItem) => ({
  itemId: item.itemId, deliverable: item.deliverable, state: item.state, outcome: item.outcome
});

/**
 * PM input carries only the structured QA result and open items: IDs, labels, states,
 * reasons and owners. No raw Jira text, private chat or shared-team data is passed.
 */
export function buildPmInput(issueKey: string, format: ReportFormat, qa: QaStageOutput): PmInput {
  const decided = readiness(qa);
  return {
    issueKey,
    format,
    readiness: decided.readiness,
    reasons: decided.reasons,
    qa: {
      verdict: qa.result.verdict,
      tests: qa.result.tests.map(summaryOf),
      materials: qa.result.materials.map(summaryOf)
    },
    open: qa.items.filter(isUnresolved).map(item => ({
      itemId: item.itemId,
      kind: item.kind,
      deliverable: item.deliverable,
      state: item.state,
      reasons: [...item.reasons],
      owners: [...item.owners]
    }))
  };
}

/**
 * Accepts only a summary and questions about open items the PM was given. Any other
 * field (for example a delegation request) is ignored, so the PM cannot re-delegate.
 */
export function validatePmOutput(value: unknown, input: PmInput): PmOutput | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { summary?: unknown; questions?: unknown };
  if (typeof raw.summary !== "string") return null;
  const summary = raw.summary.trim();
  if (summary.length === 0 || summary.length > SUMMARY_LIMIT[input.format]) return null;
  if (!Array.isArray(raw.questions)) return null;
  const open = new Set(input.open.map(item => item.itemId));
  const seen = new Set<string>();
  const questions: PmOutput["questions"] = [];
  for (const q of raw.questions as unknown[]) {
    if (!q || typeof q !== "object") return null;
    const { itemId, text } = q as { itemId?: unknown; text?: unknown };
    if (typeof itemId !== "string" || typeof text !== "string") return null;
    const trimmed = text.trim();
    if (!open.has(itemId) || seen.has(itemId) || trimmed.length === 0 || trimmed.length > QUESTION_LIMIT) return null;
    seen.add(itemId);
    questions.push({ itemId, text: trimmed });
  }
  return { summary, questions };
}

/** Rough unit estimate for the PM reservation: serialised input / 4, at least one unit. */
export function estimatePmUnits(input: PmInput): number {
  return Math.max(1, Math.ceil(JSON.stringify(input).length / 4));
}
