import type { ReleaseReviewLimits, ReportFormat, TeamMember, TeamRole } from "./types.js";

/** First-integration preset. Kept separate from the formal TEAM-01..09 templates. */
export const RELEASE_REVIEW_PRESET: {
  templateId: "release-review-preset";
  name: string;
  reportFormat: ReportFormat;
  members: readonly TeamMember[];
} = Object.freeze({
  templateId: "release-review-preset",
  name: "Release Review Team",
  reportFormat: "brief",
  members: Object.freeze([
    Object.freeze({ role: "pm", title: "PM", leader: true }),
    Object.freeze({ role: "qa", title: "QA Engineer", leader: false })
  ]) as readonly TeamMember[]
});

export const DEFAULT_LIMITS: ReleaseReviewLimits = Object.freeze({
  maxModelCalls: 4,
  maxStageAttempts: 3,
  maxDelegationDepth: 2,
  timeoutMs: 60_000
});

export const MAX_NAME_LENGTH = 60;

/** Trim and collapse whitespace (STUDIO name rules). Case is preserved for display. */
export function normaliseTeamName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export const nameKey = (name: string) => normaliseTeamName(name).toLowerCase();

/**
 * Delegation guard (P04, P16). Only the PM leader delegates, only to QA, once per root
 * task path, within the depth limit. Returning a result to the PM is a reply, not a
 * delegation, so it never appears here; any other hop is a cycle or a re-delegation.
 */
export function delegationAllowed(path: readonly TeamRole[], to: TeamRole, maxDepth = DEFAULT_LIMITS.maxDelegationDepth): boolean {
  if (path.length === 0 || path[0] !== "pm") return false;
  if (path.length >= maxDepth) return false;
  if (path.includes(to)) return false;
  return to === "qa" && path[path.length - 1] === "pm";
}

/** Release-readiness intent, decided by code so chat never costs a model call. */
export function isReleaseReviewIntent(text: string): boolean {
  const t = text.trim();
  if (/^\/review\b/i.test(t)) return true;
  return /\brelease\b/i.test(t) && /\b(ready|readiness|review|ship|go)\b/i.test(t);
}
