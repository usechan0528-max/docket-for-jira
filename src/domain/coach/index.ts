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

// ---------------------------------------------------------------------------------------------
// Coach brief (P15): what was observed, what may follow from it, and what the person could try.
// ---------------------------------------------------------------------------------------------

/** Below this many items in the period nothing is inferred or recommended. */
export const MIN_COACH_SAMPLE = 5;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface CoachObservation {
  readonly id: string;
  readonly metric: "volume" | "overdue" | "on_time" | "unplanned_share" | "response_wait" | "waiting_time" | "repeated_blocker" | "logged_time";
  /** A count or measurement, stated without judgement. */
  readonly statement: string;
  readonly value: number;
  /** How many items this number rests on. */
  readonly sampleSize: number;
  readonly sampleTaskIds: readonly string[];
}
export interface CoachInference {
  readonly id: string;
  readonly kind: "inference";
  /** A possible reading of the observations. It may be wrong and is worded that way. */
  readonly statement: string;
  readonly basedOn: readonly string[];
  readonly confidence: "low" | "medium";
}
export interface CoachRecommendation {
  readonly id: string;
  readonly kind: "scheduling" | "priority" | "follow_up" | "focus";
  readonly statement: string;
  readonly basedOn: readonly string[];
  /** Advice only. Nothing is rescheduled, saved or changed unless the person does it. */
  readonly requiresConfirmation: true;
}
export interface CoachBrief {
  readonly period: { readonly days: number; readonly sampleSize: number };
  readonly minSample: number;
  readonly sufficient: boolean;
  readonly observations: readonly CoachObservation[];
  readonly inferences: readonly CoachInference[];
  readonly recommendations: readonly CoachRecommendation[];
  readonly notes: readonly string[];
  readonly guarantees: { readonly ranksPeople: false; readonly sharedWithManager: false; readonly changesMemory: false;
    readonly changesPermissions: false; readonly changesSchedule: false };
}

/** The part of one person's period summary the brief reads. Structurally matches PeriodSummaryMetrics. */
export interface CoachBriefMetrics {
  readonly createdCount: number;
  readonly completedCount: number;
  readonly overdueCount: number;
  readonly unplannedCount: number;
  readonly currentDueOnTimeRate: number | null;
  readonly medianResponseMinutes: number | null;
  readonly responseSampleCount: number;
  readonly waitingMinutesUnion: number;
  readonly openUnansweredCount: number;
  readonly heatmapBuckets: Readonly<Record<string, number>>;
  readonly recurringBottlenecks: readonly { readonly dependencyKey: string; readonly count: number; readonly sampleTaskIds: readonly string[] }[];
  readonly sampleTaskIds: readonly string[];
}

/**
 * Builds the brief from one person's own metrics. It never compares people, and it produces no
 * inference or recommendation from fewer than MIN_COACH_SAMPLE items.
 */
export function buildCoachBrief(metrics: { readonly currentPeriod: CoachBriefMetrics }, options: { readonly periodDays: number }): CoachBrief {
  const cur = metrics.currentPeriod;
  const n = cur.createdCount;
  const plural = (count: number, word: string, many = word + "s") => `${count} ${count === 1 ? word : many}`;
  const observations: CoachObservation[] = [];
  const observe = (metric: CoachObservation["metric"], statement: string, value: number, sampleSize: number,
    sampleTaskIds: readonly string[] = []) => {
    const id = `obs-${metric}`;
    observations.push({ id, metric, statement, value, sampleSize, sampleTaskIds: [...sampleTaskIds] });
    return id;
  };

  const past = (count: number) => count === 1 ? "was" : "were";
  const subset = (count: number) => n === 1 ? plural(count, "item") : `${count} of ${plural(n, "item")}`;
  const period = options.periodDays === 1 ? "day" : plural(options.periodDays, "day");
  observe("volume", `${plural(n, "item")} ${past(n)} created in the last ${period} and ${cur.completedCount} ${past(cur.completedCount)} completed.`, n, n, cur.sampleTaskIds);
  const overdue = n ? observe("overdue", cur.overdueCount === 0 ? "No open items are past their current due date." :
    `${subset(cur.overdueCount)} ${cur.overdueCount === 1 ? "is open past its" : "are open past their"} current due date.`, cur.overdueCount, n) : null;
  if (cur.currentDueOnTimeRate !== null)
    observe("on_time", `${Math.round(cur.currentDueOnTimeRate * 100)}% of completed items with a due date met it.`, Math.round(cur.currentDueOnTimeRate * 100), cur.completedCount);
  const unplannedShare = n ? Math.round(cur.unplannedCount / n * 100) : 0;
  const unplanned = n ? observe("unplanned_share", cur.unplannedCount === 0 ? "No items were unplanned (0%)." :
    `${subset(cur.unplannedCount)} ${past(cur.unplannedCount)} unplanned (${unplannedShare}%).`, unplannedShare, n) : null;
  const response = cur.medianResponseMinutes !== null
    ? observe("response_wait", `The median wait for a first reply was ${plural(cur.medianResponseMinutes, "minute")} across ${plural(cur.responseSampleCount, "request")}.`,
      cur.medianResponseMinutes, cur.responseSampleCount) : null;
  if (cur.waitingMinutesUnion > 0)
    observe("waiting_time", `Total time with an unanswered request was ${plural(cur.waitingMinutesUnion, "minute")}. Overlapping waits are counted once.`,
      cur.waitingMinutesUnion, cur.responseSampleCount + cur.openUnansweredCount);
  const blocker = [...cur.recurringBottlenecks].sort((a, b) => b.count - a.count)[0];
  const blocked = blocker ? observe("repeated_blocker", `${plural(blocker.count, "item")} ${blocker.count === 1 ? "has" : "share"} one dependency (${blocker.dependencyKey}).`,
    blocker.count, n, blocker.sampleTaskIds) : null;
  const buckets = Object.entries(cur.heatmapBuckets).sort((a, b) => b[1] - a[1]);
  const top = buckets[0];
  const entries = buckets.reduce((sum, [, count]) => sum + count, 0);
  const [weekday, hour] = (top?.[0] ?? "0-0").split("-").map(Number);
  const focus = top ? observe("logged_time", `Logged time most often started on ${WEEKDAYS[weekday ?? 0]} around ${String(hour ?? 0).padStart(2, "0")}:00 UTC (${plural(top[1], "entry", "entries")}).`,
    top[1], entries) : null;

  const inferences: CoachInference[] = [];
  const recommendations: CoachRecommendation[] = [];
  const notes: string[] = [];
  const sufficient = n >= MIN_COACH_SAMPLE;
  const confidence = n >= 2 * MIN_COACH_SAMPLE ? "medium" as const : "low" as const;
  const advise = (key: string, basedOn: string, inference: string, kind: CoachRecommendation["kind"], action: string) => {
    inferences.push({ id: `inf-${key}`, kind: "inference", statement: inference, basedOn: [basedOn], confidence });
    recommendations.push({ id: `rec-${key}`, kind, statement: action, basedOn: [basedOn], requiresConfirmation: true });
  };

  if (!sufficient) {
    notes.push(`There ${n === 1 ? "is" : "are"} ${plural(n, "item")} in this period. At least ${MIN_COACH_SAMPLE} are needed before anything is inferred or suggested.`);
  } else {
    if (overdue && (cur.overdueCount >= 3 || cur.overdueCount / n >= 0.2))
      advise("overdue", overdue, "Due dates may be set earlier than the work can finish, or more may be planned than fits.",
        "scheduling", "Go through the open items that are past due and move or drop the ones that will not happen this week.");
    if (unplanned && unplannedShare >= 40)
      advise("unplanned", unplanned, "A large part of the work may be arriving without notice.",
        "priority", "Leave part of each week unplanned and decide which planned item gives way when something urgent arrives.");
    if (response && cur.medianResponseMinutes !== null) {
      if (cur.responseSampleCount < MIN_COACH_SAMPLE)
        notes.push(`Response time is based on ${plural(cur.responseSampleCount, "request")}, which is too few to draw a conclusion.`);
      else if (cur.medianResponseMinutes > 180)
        advise("response", response, "Replies may be arriving later than the work needs.",
          "follow_up", "Look at open requests at one fixed time each day and follow up on the oldest first.");
    }
    if (blocked && blocker && blocker.count >= 3)
      advise("blocker", blocked, "The same dependency may keep holding work up.",
        "follow_up", "Ask for that dependency at the start of the work instead of when it is needed.");
    if (focus && top && top[1] >= 3)
      advise("focus", focus, "This may be a time when you usually get to work without interruption.",
        "focus", "Keep that time free for work that needs concentration when you plan the week.");
  }

  return {
    period: { days: options.periodDays, sampleSize: n }, minSample: MIN_COACH_SAMPLE, sufficient,
    observations, inferences, recommendations, notes,
    guarantees: { ranksPeople: false, sharedWithManager: false, changesMemory: false, changesPermissions: false, changesSchedule: false }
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
