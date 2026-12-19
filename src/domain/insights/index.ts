/**
 * Personal Work Insights calculation engine (P15).
 * Strictly owner-consented, never compares users or generates productivity rankings.
 */

export interface InsightsConsentContext {
  readonly ownerAccountId: string;
  readonly viewerAccountId: string;
  readonly active: boolean;
  readonly consentVersion: number;
}

export interface InsightsPeriod {
  readonly startMs: number;
  readonly endMs: number;
}

export interface LoggedTimeInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface WorkSampleItem {
  readonly taskId: string;
  readonly ownerAccountId: string;
  readonly createdAtMs: number;
  readonly completedAtMs: number | null;
  readonly planned: boolean;
  readonly initialDueMs: number | null;
  readonly currentDueMs: number | null;
  readonly requestedAtMs?: number | null;
  readonly firstResponseAtMs?: number | null;
  readonly fulfilledAtMs?: number | null;
  readonly aiAssisted: boolean;
  readonly dependencyKey?: string | null;
  readonly loggedIntervals: readonly LoggedTimeInterval[];
}

export interface PeriodSummaryMetrics {
  readonly createdCount: number;
  readonly completedCount: number;
  readonly carryoverCount: number;
  readonly overdueCount: number;
  readonly plannedCount: number;
  readonly unplannedCount: number;
  readonly initialDueOnTimeRate: number | null;
  readonly currentDueOnTimeRate: number | null;
  readonly medianResponseMinutes: number | null;
  readonly medianFulfillmentMinutes: number | null;
  /** How many requests each median rests on. A median over a handful of requests is not a trend. */
  readonly responseSampleCount: number;
  readonly fulfillmentSampleCount: number;
  /** Minutes during which at least one request was waiting for its first reply. Overlapping waits count once. */
  readonly waitingMinutesUnion: number;
  readonly openUnansweredCount: number;
  readonly openUnfulfilledCount: number;
  readonly loggedMinutesUnion: number;
  readonly heatmapBuckets: Readonly<Record<string, number>>;
  readonly recurringBottlenecks: readonly {
    readonly dependencyKey: string;
    readonly count: number;
    readonly sampleTaskIds: readonly string[];
  }[];
  readonly sampleTaskIds: readonly string[];
}

export interface AiAssistanceMetrics {
  readonly assistedCount: number;
  readonly unassistedCount: number;
  readonly insufficientSample: boolean;
  readonly estimatedMinutesSaved: number | null;
}

export interface InsightsResult {
  readonly provenance?: {
    readonly source: "My Tasks";
    readonly filter: "Created date";
    readonly timeZone: "UTC";
    readonly current: InsightsPeriod;
    readonly previous: InsightsPeriod;
    readonly updatedAtMs: number;
  };
  readonly status: "ok" | "consent_required" | "not_available";
  readonly consentVersion: number;
  readonly metrics: {
    readonly currentPeriod: PeriodSummaryMetrics;
    readonly previousPeriod: PeriodSummaryMetrics;
    readonly aiAssistance: AiAssistanceMetrics;
  } | null;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return (left + right) / 2;
}

/**
 * Computes total duration of intervals after merging any overlaps so concurrent timers
 * or overlapping manual entries are counted strictly once.
 */
export function computeUnionIntervalMinutes(intervals: readonly LoggedTimeInterval[]): number {
  const valid = intervals
    .filter((iv) => Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (valid.length === 0) {
    return 0;
  }

  let totalMs = 0;
  let curStart = valid[0]!.startMs;
  let curEnd = valid[0]!.endMs;

  for (let i = 1; i < valid.length; i++) {
    const iv = valid[i]!;
    if (iv.startMs <= curEnd) {
      if (iv.endMs > curEnd) {
        curEnd = iv.endMs;
      }
    } else {
      totalMs += curEnd - curStart;
      curStart = iv.startMs;
      curEnd = iv.endMs;
    }
  }
  totalMs += curEnd - curStart;
  return Math.round(totalMs / 60_000);
}

function summarizePeriod(
  samples: readonly WorkSampleItem[],
  period: InsightsPeriod
): PeriodSummaryMetrics {
  const inPeriod = samples.filter(
    (s) => s.createdAtMs >= period.startMs && s.createdAtMs <= period.endMs
  );

  let completedCount = 0;
  let carryoverCount = 0;
  let overdueCount = 0;
  let plannedCount = 0;
  let unplannedCount = 0;

  let initialDueDenom = 0;
  let initialDueOnTime = 0;
  let currentDueDenom = 0;
  let currentDueOnTime = 0;

  const responseMins: number[] = [];
  const fulfillmentMins: number[] = [];
  let openUnansweredCount = 0;
  let openUnfulfilledCount = 0;

  const waits: LoggedTimeInterval[] = [];
  const allIntervals: LoggedTimeInterval[] = [];
  const heatmapBuckets: Record<string, number> = {};
  const depMap = new Map<string, string[]>();

  for (const item of inPeriod) {
    if (item.planned) {
      plannedCount += 1;
    } else {
      unplannedCount += 1;
    }

    if (item.completedAtMs !== null) {
      completedCount += 1;
      if (item.initialDueMs !== null) {
        initialDueDenom += 1;
        if (item.completedAtMs <= item.initialDueMs) {
          initialDueOnTime += 1;
        }
      }
      if (item.currentDueMs !== null) {
        currentDueDenom += 1;
        if (item.completedAtMs <= item.currentDueMs) {
          currentDueOnTime += 1;
        }
      }
    } else {
      carryoverCount += 1;
      if (item.currentDueMs !== null && period.endMs > item.currentDueMs) {
        overdueCount += 1;
      }
    }

    if (item.requestedAtMs !== undefined && item.requestedAtMs !== null) {
      // An unanswered request is still waiting at the end of the period.
      waits.push({ startMs: item.requestedAtMs, endMs: Math.min(item.firstResponseAtMs ?? period.endMs, period.endMs) });
      if (item.firstResponseAtMs !== undefined && item.firstResponseAtMs !== null) {
        responseMins.push(Math.max(0, Math.round((item.firstResponseAtMs - item.requestedAtMs) / 60_000)));
      } else {
        openUnansweredCount += 1;
      }

      if (item.fulfilledAtMs !== undefined && item.fulfilledAtMs !== null) {
        fulfillmentMins.push(Math.max(0, Math.round((item.fulfilledAtMs - item.requestedAtMs) / 60_000)));
      } else {
        openUnfulfilledCount += 1;
      }
    }

    for (const iv of item.loggedIntervals) {
      allIntervals.push(iv);
      const dt = new Date(iv.startMs);
      const bucket = `${dt.getUTCDay()}-${dt.getUTCHours()}`;
      heatmapBuckets[bucket] = (heatmapBuckets[bucket] ?? 0) + 1;
    }

    if (item.dependencyKey) {
      const list = depMap.get(item.dependencyKey) ?? [];
      list.push(item.taskId);
      depMap.set(item.dependencyKey, list);
    }
  }

  const recurringBottlenecks = [...depMap.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .map(([dependencyKey, sampleTaskIds]) => ({
      dependencyKey,
      count: sampleTaskIds.length,
      sampleTaskIds
    }));

  return {
    createdCount: inPeriod.length,
    completedCount,
    carryoverCount,
    overdueCount,
    plannedCount,
    unplannedCount,
    initialDueOnTimeRate: initialDueDenom > 0 ? initialDueOnTime / initialDueDenom : null,
    currentDueOnTimeRate: currentDueDenom > 0 ? currentDueOnTime / currentDueDenom : null,
    medianResponseMinutes: median(responseMins),
    medianFulfillmentMinutes: median(fulfillmentMins),
    responseSampleCount: responseMins.length,
    fulfillmentSampleCount: fulfillmentMins.length,
    waitingMinutesUnion: computeUnionIntervalMinutes(waits),
    openUnansweredCount,
    openUnfulfilledCount,
    loggedMinutesUnion: computeUnionIntervalMinutes(allIntervals),
    heatmapBuckets,
    recurringBottlenecks,
    sampleTaskIds: inPeriod.map((i) => i.taskId)
  };
}

export function computeInsights(
  consent: InsightsConsentContext,
  period: InsightsPeriod,
  samples: readonly WorkSampleItem[],
  options?: { readonly minAiComparisonSamples?: number; readonly updatedAtMs?: number }
): InsightsResult {
  if (consent.viewerAccountId !== consent.ownerAccountId) {
    return { status: "not_available", consentVersion: consent.consentVersion, metrics: null };
  }
  if (!consent.active) {
    return { status: "consent_required", consentVersion: consent.consentVersion, metrics: null };
  }

  const ownerSamples = samples.filter((s) => s.ownerAccountId === consent.ownerAccountId);
  const periodLen = Math.max(1, period.endMs - period.startMs);
  const previousPeriodWindow: InsightsPeriod = {
    startMs: period.startMs - periodLen,
    endMs: period.startMs - 1
  };

  const currentPeriod = summarizePeriod(ownerSamples, period);
  const previousPeriod = summarizePeriod(ownerSamples, previousPeriodWindow);

  const currentSamples = ownerSamples.filter(
    (s) => s.createdAtMs >= period.startMs && s.createdAtMs <= period.endMs
  );
  const assisted = currentSamples.filter((s) => s.aiAssisted);
  const unassisted = currentSamples.filter((s) => !s.aiAssisted);
  const minSamples = options?.minAiComparisonSamples ?? 3;

  const insufficientSample = assisted.length < minSamples || unassisted.length < minSamples;
  let estimatedMinutesSaved: number | null = null;
  if (!insufficientSample) {
    const avgAssisted =
      assisted.reduce((sum, item) => sum + computeUnionIntervalMinutes(item.loggedIntervals), 0) /
      assisted.length;
    const avgUnassisted =
      unassisted.reduce((sum, item) => sum + computeUnionIntervalMinutes(item.loggedIntervals), 0) /
      unassisted.length;
    estimatedMinutesSaved = Math.round((avgUnassisted - avgAssisted) * assisted.length);
  }

  return {
    status: "ok",
    provenance: {
      source: "My Tasks",
      filter: "Created date",
      timeZone: "UTC",
      current: { startMs: period.startMs, endMs: period.endMs },
      previous: previousPeriodWindow,
      updatedAtMs: options?.updatedAtMs ?? Date.now()
    },
    consentVersion: consent.consentVersion,
    metrics: {
      currentPeriod,
      previousPeriod,
      aiAssistance: {
        assistedCount: assisted.length,
        unassistedCount: unassisted.length,
        insufficientSample,
        estimatedMinutesSaved
      }
    }
  };
}
