import type { IssueFacts, ModelSource, SourceRecord } from "./types.js";

/** Text the model may see: only plain text blocks. Quote and code blocks are dropped. */
export function sanitisedText(source: SourceRecord): string {
  return source.blocks
    .filter(block => block.kind === "text")
    .map(block => block.text.trim())
    .filter(text => text.length > 0)
    .join("\n");
}

/**
 * Shared analysis input: public sources of this issue, one per ID (latest revision wins),
 * in creation order. Restricted sources are removed entirely, including their existence.
 */
export function shareableSources(facts: IssueFacts): SourceRecord[] {
  const latest = new Map<string, SourceRecord>();
  for (const source of facts.sources) {
    if (source.issueId !== facts.issueId || source.visibility !== "public") continue;
    const seen = latest.get(source.id);
    if (!seen || compareRevision(source.revision, seen.revision) > 0) latest.set(source.id, source);
  }
  return [...latest.values()].sort(compareSources);
}

export function compareSources(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number {
  const time = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (time !== 0) return time;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareRevision(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** App-authored comments and empty sources are not worth a model call. */
export function modelSources(sources: readonly SourceRecord[]): ModelSource[] {
  return sources
    .filter(source => !source.appAuthored)
    .map(source => ({
      id: source.id,
      revision: source.revision,
      authorId: source.authorId,
      createdAt: source.createdAt,
      text: sanitisedText(source),
      mentions: [...source.mentions],
      references: [...source.references]
    }))
    .filter(source => source.text.length > 0);
}

/**
 * Reuse key for P19: installation, project, issue, shareable source versions, policy,
 * and the interpreting role and model. Contains IDs and versions only, never text.
 */
export function fingerprint(
  facts: IssueFacts,
  sources: readonly ModelSource[],
  policyVersion: string,
  interpreter: { role: string; modelVersion: string }
): string {
  return JSON.stringify([
    facts.installationId, facts.projectId, facts.issueId, policyVersion,
    interpreter.role, interpreter.modelVersion,
    sources.map(source => [source.id, source.revision, source.authorId, source.createdAt,
      [...source.mentions].sort(), [...source.references].sort()])
  ]);
}

/** Fingerprint analyzeIssue would assign, without calling the model. */
export function issueFingerprint(
  facts: IssueFacts,
  policyVersion: string,
  interpreter: { role: string; modelVersion: string }
): string {
  return fingerprint(facts, modelSources(shareableSources(facts)), policyVersion, interpreter);
}

/** Rough unit estimate for budget reservation: characters / 4, at least one unit. */
export function estimateUnits(sources: readonly ModelSource[]): number {
  const chars = sources.reduce((sum, source) => sum + source.text.length, 0);
  return Math.max(1, Math.ceil(chars / 4));
}
