/**
 * Phase 07 Step 0 (ui-verification) usability & four-entry-point verification protocol.
 * Tracks T09 (first-time users identifying unapproved items & responders within 30s: 4/5 target)
 * and Studio template creation targets (30s agent, 60s team). Never fabricates unmeasured passes.
 */

export type ForgeEntryPoint =
  | "jira:globalPage"
  | "jira:projectPage"
  | "jira:projectSettingsPage"
  | "jira:issuePanel"
  | "project_fallback_readonly";

export interface T09TrialRecord {
  readonly participantId: string;
  readonly identifiedUnapprovedItem: boolean;
  readonly identifiedResponder: boolean;
  readonly elapsedSeconds: number;
  readonly environment: "live_jira" | "local_browser_harness";
}

export interface T09EvaluationReport {
  readonly status: "not_measured" | "passed" | "below_target";
  readonly targetPassedCount: 4;
  readonly targetSampleSize: 5;
  readonly targetMaxSeconds: 30;
  readonly measuredCount: number;
  readonly passedCount: number;
  readonly liveJiraOnlyCount: number;
  readonly note: string;
}

export function evaluateT09Usability(trials: readonly T09TrialRecord[]): T09EvaluationReport {
  if (trials.length === 0) {
    return {
      status: "not_measured",
      targetPassedCount: 4,
      targetSampleSize: 5,
      targetMaxSeconds: 30,
      measuredCount: 0,
      passedCount: 0,
      liveJiraOnlyCount: 0,
      note: "T09 usability study has not yet been executed with 5 first-time users on a live Jira site."
    };
  }

  const passedCount = trials.filter(
    (t) => t.identifiedUnapprovedItem && t.identifiedResponder && t.elapsedSeconds <= 30
  ).length;
  const liveJiraOnlyCount = trials.filter((t) => t.environment === "live_jira").length;
  const meetsTarget = trials.length >= 5 && passedCount >= 4 && liveJiraOnlyCount >= 5;

  return {
    status: meetsTarget ? "passed" : "below_target",
    targetPassedCount: 4,
    targetSampleSize: 5,
    targetMaxSeconds: 30,
    measuredCount: trials.length,
    passedCount,
    liveJiraOnlyCount,
    note: meetsTarget
      ? `Passed T09 (${passedCount}/${trials.length} live Jira participants within 30s).`
      : `Recorded ${passedCount}/${trials.length} within 30s (${liveJiraOnlyCount} live Jira); requires >=4/5 live Jira trials to mark passed.`
  };
}

export const T09_CODEGEIST_2026_EXCLUSION = Object.freeze({
  status: "excluded" as const,
  fabricatedParticipantCount: 0,
  decisionRef: "7f23e6c",
  reason: "Five-user T09 study is explicitly excluded for Codegeist 2026; do not fabricate participant results."
});

export interface EntryPointChecklistItem {
  readonly entryPoint: ForgeEntryPoint;
  readonly title: string;
  readonly lightThemeVerified: boolean;
  readonly darkThemeVerified: boolean;
  readonly compactComfortableVerified?: boolean;
  readonly viewportsVerified: readonly (1200 | 960 | 768 | 480 | 320)[];
  readonly keyboardFocusVerified: boolean;
  readonly longBilingualTextVerified?: boolean;
  readonly emptyAndErrorStatesVerified?: boolean;
  readonly accessibleChartTablesVerified?: boolean;
  readonly revocationClearedVerified: boolean;
  readonly englishUiWithOriginalQuotes: boolean;
}

export interface EntryPointAuditSummary {
  readonly allEntryPointsCovered: boolean;
  readonly missingEntryPoints: readonly ForgeEntryPoint[];
  readonly failures: readonly string[];
}

const REQUIRED_ENTRY_POINTS: readonly ForgeEntryPoint[] = [
  "jira:globalPage",
  "jira:projectPage",
  "jira:projectSettingsPage",
  "jira:issuePanel",
  "project_fallback_readonly"
];

export function auditFourEntryPoints(
  items: readonly EntryPointChecklistItem[]
): EntryPointAuditSummary {
  const present = new Set(items.map((i) => i.entryPoint));
  const missingEntryPoints = REQUIRED_ENTRY_POINTS.filter((ep) => !present.has(ep));
  const failures: string[] = [];

  for (const item of items) {
    if (!item.lightThemeVerified || !item.darkThemeVerified) {
      failures.push(`${item.entryPoint}: missing light/dark theme verification`);
    }
    if (!item.keyboardFocusVerified) {
      failures.push(`${item.entryPoint}: keyboard focus restoration not verified`);
    }
    if (!item.revocationClearedVerified) {
      failures.push(`${item.entryPoint}: access revocation clearing not verified`);
    }
    if (!item.englishUiWithOriginalQuotes) {
      failures.push(`${item.entryPoint}: English UI / original quote check failed`);
    }
    if (item.compactComfortableVerified === false) {
      failures.push(`${item.entryPoint}: compact/comfortable density check failed`);
    }
    if (item.longBilingualTextVerified === false) {
      failures.push(`${item.entryPoint}: long bilingual text wrapping/preservation check failed`);
    }
    if (item.emptyAndErrorStatesVerified === false) {
      failures.push(`${item.entryPoint}: empty/error states check failed`);
    }
    if (item.accessibleChartTablesVerified === false) {
      failures.push(`${item.entryPoint}: accessible chart table fallback check failed`);
    }
    if (item.entryPoint === "jira:issuePanel") {
      if (!item.viewportsVerified.includes(320)) {
        failures.push(`${item.entryPoint}: narrow 320px panel width not verified`);
      }
    } else {
      for (const vp of [1200, 960, 768, 480] as const) {
        if (!item.viewportsVerified.includes(vp)) {
          failures.push(`${item.entryPoint}: viewport ${vp}px not verified`);
        }
      }
    }
  }

  return {
    allEntryPointsCovered: missingEntryPoints.length === 0 && failures.length === 0,
    missingEntryPoints,
    failures
  };
}
