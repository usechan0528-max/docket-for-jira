/**
 * Work Coach planner, feedback tracker, and report exporter (P15).
 * Balanced mode defaults to <=3 proactive suggestions/week. Accepting suggestions
 * never auto-modifies schedules, skills, permissions, or long-term memory.
 */

export const COACHING_MODES = ["On demand", "Light", "Balanced", "Active", "Custom"] as const;
export type CoachingMode = (typeof COACHING_MODES)[number];
export const DEFAULT_COACHING_MODE: CoachingMode = "Balanced";

export type CoachingFeedbackDecision = "accept" | "edit" | "later" | "reject";
export type CoachReportCadence = "daily" | "weekly" | "monthly";
export type CoachExportFormat = "markdown" | "csv" | "pdf";

export interface CoachConsent {
  readonly ownerAccountId: string;
  readonly active: boolean;
  readonly consentVersion: number;
}

export interface CoachingGoal {
  readonly goalId: string;
  readonly title: string;
  readonly baselineValue: number;
  readonly targetValue: number;
  readonly checkInDate: string;
}

export interface CoachingBaseline {
  readonly medianResponseMinutes?: number | null;
  readonly overdueCount?: number;
  readonly sampleIds: readonly string[];
}

export interface QuietHoursWindow {
  readonly startHour: number; // 0..23 UTC
  readonly endHour: number; // 0..23 UTC
}

export interface PlanCoachingOptions {
  readonly mode?: CoachingMode;
  readonly agentId?: string;
  readonly currentHourUtc?: number;
  readonly quietHoursUtc?: QuietHoursWindow;
  readonly suggestionsThisWeek?: number;
  readonly customWeeklyCap?: number;
}

export interface CoachingSuggestion {
  readonly suggestionId: string;
  readonly agentId: string;
  readonly goalId: string | null;
  readonly observation: string;
  readonly evidenceSampleIds: readonly string[];
  readonly proposedAction: string;
  readonly requiresExplicitConfirmationForDownstreamChanges: true;
}

export interface CoachingPlanResult {
  readonly status: "ok" | "consent_required";
  readonly mode: CoachingMode;
  readonly weeklyCap: number;
  readonly deferredByQuietHours: boolean;
  readonly cappedByWeeklyLimit: boolean;
  readonly suggestions: readonly CoachingSuggestion[];
}

export interface CoachingFeedbackResult {
  readonly suggestionId: string;
  readonly decision: CoachingFeedbackDecision;
  readonly autoMutatedSchedule: false;
  readonly autoMutatedSkills: false;
  readonly autoMutatedPermissions: false;
  readonly autoMutatedLongTermMemory: false;
  readonly recordedAt: string;
}

export interface CoachReport {
  readonly reportId: string;
  readonly ownerAccountId: string;
  readonly cadence: CoachReportCadence;
  readonly mode: CoachingMode;
  readonly goals: readonly CoachingGoal[];
  readonly suggestions: readonly CoachingSuggestion[];
  readonly autoSharedToManager: false;
  readonly generatedAt: string;
}

export interface PdfReportPayload {
  readonly format: "pdf";
  readonly title: string;
  readonly sections: readonly { readonly heading: string; readonly lines: readonly string[] }[];
}

function weeklyLimitForMode(mode: CoachingMode, customCap?: number): number {
  switch (mode) {
    case "On demand":
      return 0;
    case "Light":
      return 1;
    case "Balanced":
      return 3;
    case "Active":
      return 7;
    case "Custom":
      return Math.max(0, customCap ?? 3);
  }
}

function isInQuietHours(hourUtc: number | undefined, quiet: QuietHoursWindow | undefined): boolean {
  if (hourUtc === undefined || !quiet) {
    return false;
  }
  if (quiet.startHour <= quiet.endHour) {
    return hourUtc >= quiet.startHour && hourUtc < quiet.endHour;
  }
  // Spans midnight (e.g., 22 -> 7)
  return hourUtc >= quiet.startHour || hourUtc < quiet.endHour;
}

export function planCoaching(
  consent: CoachConsent,
  baseline: CoachingBaseline,
  goals: readonly CoachingGoal[],
  options: PlanCoachingOptions = {}
): CoachingPlanResult {
  const mode = options.mode ?? DEFAULT_COACHING_MODE;
  const weeklyCap = weeklyLimitForMode(mode, options.customWeeklyCap);

  if (!consent.active) {
    return {
      status: "consent_required",
      mode,
      weeklyCap,
      deferredByQuietHours: false,
      cappedByWeeklyLimit: false,
      suggestions: []
    };
  }

  if (isInQuietHours(options.currentHourUtc, options.quietHoursUtc)) {
    return {
      status: "ok",
      mode,
      weeklyCap,
      deferredByQuietHours: true,
      cappedByWeeklyLimit: false,
      suggestions: []
    };
  }

  const used = options.suggestionsThisWeek ?? 0;
  if (mode !== "On demand" && used >= weeklyCap) {
    return {
      status: "ok",
      mode,
      weeklyCap,
      deferredByQuietHours: false,
      cappedByWeeklyLimit: true,
      suggestions: []
    };
  }

  const agentId = options.agentId ?? "default-work-coach";
  const suggestions: CoachingSuggestion[] = [];

  if (
    baseline.medianResponseMinutes !== undefined &&
    baseline.medianResponseMinutes !== null &&
    baseline.medianResponseMinutes > 180
  ) {
    const matchingGoal = goals[0] ?? null;
    suggestions.push({
      suggestionId: `coach-sug-resp-${consent.consentVersion}`,
      agentId,
      goalId: matchingGoal ? matchingGoal.goalId : null,
      observation: `Median response wait is ${baseline.medianResponseMinutes} minutes across ${baseline.sampleIds.length} sample(s).`,
      evidenceSampleIds: [...baseline.sampleIds],
      proposedAction: "Review open waiting-on requests during a dedicated 15-minute daily triage block.",
      requiresExplicitConfirmationForDownstreamChanges: true
    });
  }

  return {
    status: "ok",
    mode,
    weeklyCap,
    deferredByQuietHours: false,
    cappedByWeeklyLimit: false,
    suggestions
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @)
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function exportCoachReport(report: CoachReport, format: "markdown" | "csv"): string;
export function exportCoachReport(report: CoachReport, format: "pdf"): PdfReportPayload;
export function exportCoachReport(
  report: CoachReport,
  format: CoachExportFormat
): string | PdfReportPayload {
  const cadenceLabel = report.cadence.charAt(0).toUpperCase() + report.cadence.slice(1);
  const title = `${cadenceLabel} Work Coach Report`;

  if (format === "markdown") {
    const lines: string[] = [
      `# ${title}`,
      "",
      `- Mode: ${report.mode}`,
      `- Generated: ${report.generatedAt}`,
      "",
      "## Goals"
    ];
    for (const g of report.goals) {
      lines.push(`- ${g.title} (baseline: ${g.baselineValue}, target: ${g.targetValue}, check-in: ${g.checkInDate})`);
    }
    lines.push("", "## Suggestions");
    for (const s of report.suggestions) {
      lines.push(`- ${s.observation} -> ${s.proposedAction}`);
    }
    return lines.join("\n");
  }

  if (format === "csv") {
    const rows = ["goalId,title,baselineValue,targetValue,checkInDate"];
    for (const g of report.goals) {
      rows.push(
        [
          escapeCsvCell(g.goalId),
          escapeCsvCell(g.title),
          escapeCsvCell(g.baselineValue),
          escapeCsvCell(g.targetValue),
          escapeCsvCell(g.checkInDate)
        ].join(",")
      );
    }
    return rows.join("\n");
  }

  return {
    format: "pdf",
    title,
    sections: [
      {
        heading: "Goals",
        lines: report.goals.map(
          (g) => `${g.title}: ${g.baselineValue} -> ${g.targetValue} (check-in ${g.checkInDate})`
        )
      },
      {
        heading: "Suggestions",
        lines: report.suggestions.map((s) => `${s.observation} | ${s.proposedAction}`)
      }
    ]
  };
}

export class WorkCoachEngine {
  private readonly schedulesByOwner = new Map<string, Set<string>>();
  private readonly feedbackHistory: CoachingFeedbackResult[] = [];
  private readonly clock: () => string;
  private seq = 0;

  constructor(options?: { now?: () => string }) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  registerSchedule(ownerAccountId: string, scheduleId: string): void {
    const set = this.schedulesByOwner.get(ownerAccountId) ?? new Set<string>();
    set.add(scheduleId);
    this.schedulesByOwner.set(ownerAccountId, set);
  }

  revokeConsent(
    ownerAccountId: string,
    hooks?: { readonly onStopSchedule?: (scheduleId: string) => void }
  ): void {
    const set = this.schedulesByOwner.get(ownerAccountId);
    if (!set) {
      return;
    }
    for (const scheduleId of set) {
      hooks?.onStopSchedule?.(scheduleId);
    }
    set.clear();
  }

  recordFeedback(
    consent: CoachConsent,
    suggestionId: string,
    decision: CoachingFeedbackDecision
  ): CoachingFeedbackResult {
    if (!consent.active) {
      throw new Error("CONSENT_REQUIRED: Active coaching consent is required.");
    }
    const result: CoachingFeedbackResult = {
      suggestionId,
      decision,
      autoMutatedSchedule: false,
      autoMutatedSkills: false,
      autoMutatedPermissions: false,
      autoMutatedLongTermMemory: false,
      recordedAt: this.clock()
    };
    this.feedbackHistory.push(result);
    return result;
  }

  generateReport(
    consent: CoachConsent,
    cadence: CoachReportCadence,
    plan: CoachingPlanResult,
    goals: readonly CoachingGoal[]
  ): CoachReport {
    if (!consent.active) {
      throw new Error("CONSENT_REQUIRED: Active coaching consent is required.");
    }
    this.seq += 1;
    return {
      reportId: `coach-report-${this.seq}`,
      ownerAccountId: consent.ownerAccountId,
      cadence,
      mode: plan.mode,
      goals: [...goals],
      suggestions: [...plan.suggestions],
      autoSharedToManager: false,
      generatedAt: this.clock()
    };
  }
}
