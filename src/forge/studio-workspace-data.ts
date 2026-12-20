import { createHash } from "node:crypto";
import { RevisionStore, type Scope as StorageScope } from "./storage.js";
import type { ProjectReviewService } from "./project/surfaces.js";
import type { ApprovalStore as ApprovalStorePort, ApprovalRecord } from "../domain/approvals/types.js";
import { effectiveStatus } from "../domain/approvals/model.js";
import type { PersonalTask } from "../domain/workspace/types.js";
import type { TeamDeployment } from "../domain/deployments/types.js";
import type { PersonalLibraryScope, SharedLibraryScope } from "../domain/library/types.js";
import {
  computeInsights,
  type InsightsPeriod,
  type InsightsResult,
  type LoggedTimeInterval,
  type WorkSampleItem
} from "../domain/insights/index.js";
import {
  COACHING_MODES,
  DEFAULT_COACHING_MODE,
  WorkCoachEngine,
  exportCoachReport,
  planCoaching,
  type CoachExportFormat,
  type CoachReport,
  type CoachReportCadence,
  type CoachingBaseline,
  type CoachingFeedbackDecision,
  type CoachingFeedbackResult,
  type CoachingGoal,
  type CoachingMode,
  type CoachingPlanResult,
  type PdfReportPayload,
  type QuietHoursWindow
} from "../domain/coach/index.js";
import {
  DEFAULT_PERSONAL_WIDGET_ORDER,
  buildOverview,
  type OverviewDataInput,
  type OverviewViewModel,
  type OverviewViewer,
  type UiDensity,
  type WorkspacePreferences
} from "../domain/overview/index.js";
import type { MessengerContext, Room } from "../domain/messenger.js";
import {
  buildProjectOverviewFromReviewService,
  deliverCoachReportToMessenger
} from "../domain/studio-bridge.js";

const RESOURCE_INSIGHTS_CONSENT = "studio:insights-consent:v1";
const RESOURCE_COACH_STATE = "studio:coach-state:v1";
const RESOURCE_WORKSPACE_PREFERENCES = "studio:workspace-preferences:v1";

export type PersonalDataScope =
  | PersonalLibraryScope
  | { readonly installationId: string; readonly area: "personal"; readonly ownerId: string };

export type ProjectDataScope =
  | SharedLibraryScope
  | { readonly installationId: string; readonly area: "project"; readonly projectId: string };

export interface JiraWaitMetrics {
  readonly requestedAtMs?: number | null;
  readonly firstResponseAtMs?: number | null;
  readonly fulfilledAtMs?: number | null;
  readonly aiAssisted?: boolean;
  readonly dependencyKey?: string | null;
  readonly initialDueMs?: number | null;
  readonly currentDueMs?: number | null;
}

export interface PersonalTasksToWorkSamplesOptions {
  readonly installationId?: string;
  readonly requireAiAccess?: boolean;
  readonly jiraWaitMetricsByTaskId?: Readonly<Record<string, JiraWaitMetrics>>;
}

export interface PersistedConsentRecord {
  readonly ownerAccountId: string;
  readonly active: boolean;
  readonly consentVersion: number;
  readonly updatedAt: string | null;
}

export interface CachedInsightsSnapshot {
  readonly period: InsightsPeriod;
  readonly consentVersion: number;
  readonly result: InsightsResult;
  readonly cachedAt: string;
}

function sampleKey(samples: readonly WorkSampleItem[], minSamples?: number) {
  return createHash("sha256").update(JSON.stringify([samples,minSamples])).digest("hex");
}

interface StoredInsightsConsentState {
  ownerAccountId: string;
  active: boolean;
  consentVersion: number;
  updatedAt: string | null;
  cachedInsights: (CachedInsightsSnapshot & { sampleKey?: string }) | null;
}

export interface PersistedCoachState {
  readonly mode: CoachingMode;
  readonly customWeeklyCap: number | null;
  readonly quietHoursUtc: QuietHoursWindow | null;
  readonly suggestionsThisWeek: number;
  readonly weekKey: string;
  readonly goals: readonly CoachingGoal[];
  readonly registeredScheduleIds: readonly string[];
  readonly feedbackLog: readonly CoachingFeedbackResult[];
  readonly reportSeq: number;
}

export interface CoachConfigPatch {
  readonly mode?: CoachingMode;
  readonly customWeeklyCap?: number | null;
  readonly quietHoursUtc?: QuietHoursWindow | null;
  readonly goals?: readonly CoachingGoal[];
  readonly resetWeeklyCounter?: boolean;
}

export interface ComputePersistedInsightsOptions extends PersonalTasksToWorkSamplesOptions {
  readonly minAiComparisonSamples?: number;
}

export interface PlanPersistedCoachingOptions {
  readonly mode?: CoachingMode;
  readonly agentId?: string;
  readonly currentHourUtc?: number;
  readonly quietHoursUtc?: QuietHoursWindow | null;
  readonly customWeeklyCap?: number | null;
  readonly goals?: readonly CoachingGoal[];
}

export type OverviewTask = Pick<PersonalTask,"ownerId"|"installationId"|"status"|"id"|"title"> &
  Partial<Pick<PersonalTask,"jiraIssueId"|"jiraIssueKey">>;

export interface PersonalOverviewFeeds {
  readonly personalTasks?: readonly OverviewTask[];
  readonly teamDeployments?: readonly TeamDeployment[];
  readonly reviewService?: ProjectReviewService;
  readonly reviewServices?: readonly ProjectReviewService[];
  readonly waitingOn?: readonly { readonly requestId: string; readonly issueKey: string; readonly route: string }[];
  readonly approvals?: readonly { readonly approvalId:string; readonly issueKey:string; readonly route:string }[];
  readonly approvalStore?: Pick<ApprovalStorePort, "list">;
  readonly approvalStores?: readonly Pick<ApprovalStorePort, "list">[];
  readonly risks?: readonly { readonly riskId: string; readonly issueKey: string; readonly severity: string }[];
}

export interface StudioWorkspaceDataStoreOptions {
  readonly nowMs?: () => number;
}

interface NormalizedPersonalScope {
  readonly installationId: string;
  readonly ownerAccountId: string;
  readonly storageScope: Extract<StorageScope, { area: "personal" }>;
  readonly libraryScope: PersonalLibraryScope;
}

interface NormalizedProjectScope {
  readonly installationId: string;
  readonly projectId: string;
  readonly storageScope: Extract<StorageScope, { area: "project" }>;
  readonly libraryScope: SharedLibraryScope;
}

function normalizePersonalScope(scope: PersonalDataScope): NormalizedPersonalScope {
  const installationId = scope.installationId.trim();
  const ownerAccountId = ("ownerAccountId" in scope ? scope.ownerAccountId : scope.ownerId).trim();
  if (!installationId || !ownerAccountId) {
    throw new Error("NOT_AVAILABLE: Invalid personal workspace scope.");
  }
  return {
    installationId,
    ownerAccountId,
    storageScope: { installationId, area: "personal", ownerId: ownerAccountId },
    libraryScope: { installationId, scopeType: "personal", ownerAccountId }
  };
}

function normalizeProjectScope(scope: ProjectDataScope): NormalizedProjectScope {
  const installationId = scope.installationId.trim();
  const projectId = scope.projectId.trim();
  if (!installationId || !projectId) {
    throw new Error("NOT_AVAILABLE: Invalid project scope.");
  }
  return {
    installationId,
    projectId,
    storageScope: { installationId, area: "project", projectId },
    libraryScope: { installationId, scopeType: "shared", projectId }
  };
}

export function parseDueMs(dueDate: string | null, dueTime: string | null): number | null {
  if (!dueDate || !dueDate.trim()) {
    return null;
  }
  const trimmed = dueDate.trim();
  if (trimmed.includes("T")) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (dueTime && /^\d{2}:\d{2}(:\d{2})?$/.test(dueTime.trim())) {
    const time = dueTime.trim().length === 5 ? `${dueTime.trim()}:00` : dueTime.trim();
    const parsed = Date.parse(`${trimmed}T${time}Z`);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(`${trimmed}T23:59:59.999Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

function isoWeekKeyUtc(ms: number): string {
  const d = new Date(ms);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function isDuplicateInsertError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if ("code" in error && error.code === "ER_DUP_ENTRY") {
    return true;
  }
  return error.message === "UNIQUE constraint failed: docket_state.record_key";
}

function defaultPreferences(): WorkspacePreferences {
  return {
    density: "Comfortable",
    widgetOrder: [...DEFAULT_PERSONAL_WIDGET_ORDER],
    hiddenWidgetIds: []
  };
}

function defaultCoachState(weekKey: string): PersistedCoachState {
  return {
    mode: DEFAULT_COACHING_MODE,
    customWeeklyCap: null,
    quietHoursUtc: null,
    suggestionsThisWeek: 0,
    weekKey,
    goals: [],
    registeredScheduleIds: [],
    feedbackLog: [],
    reportSeq: 0
  };
}

function validateQuietHours(quiet: QuietHoursWindow | null | undefined): void {
  if (!quiet) {
    return;
  }
  const validStart = Number.isInteger(quiet.startHour) && quiet.startHour >= 0 && quiet.startHour <= 23;
  const validEnd = Number.isInteger(quiet.endHour) && quiet.endHour >= 0 && quiet.endHour <= 23;
  if (!validStart || !validEnd) {
    throw new Error("INVALID_INPUT: Quiet hours must be integer UTC hours between 0 and 23.");
  }
}

function validateGoals(goals: readonly CoachingGoal[]): void {
  for (const goal of goals) {
    if (
      !goal.goalId.trim() ||
      !goal.title.trim() ||
      !goal.checkInDate.trim() ||
      !Number.isFinite(goal.baselineValue) ||
      !Number.isFinite(goal.targetValue)
    ) {
      throw new Error("INVALID_INPUT: Coaching goal requires valid id, title, baseline, target, and check-in date.");
    }
  }
}

function validateDensity(density: UiDensity): void {
  if (density !== "Compact" && density !== "Comfortable") {
    throw new Error("INVALID_INPUT: Unsupported UI density.");
  }
}

/**
 * Converts Track B PersonalTask records into Track C WorkSampleItem records for computeInsights.
 * Strictly filters by ownerAccountId, excludes deleted tasks, respects AI access revocation when
 * requireAiAccess is enabled, and maps ISO timeEntries into deduplicable LoggedTimeInterval ranges.
 */
export function personalTasksToWorkSamples(
  ownerAccountId: string,
  tasks: readonly PersonalTask[],
  options: PersonalTasksToWorkSamplesOptions = {}
): WorkSampleItem[] {
  const owner = ownerAccountId.trim();
  if (!owner) {
    return [];
  }

  const samples: WorkSampleItem[] = [];
  for (const task of tasks) {
    if (task.ownerId !== owner || task.status === "deleted") {
      continue;
    }
    if (options.installationId !== undefined && task.installationId !== options.installationId) {
      continue;
    }
    if (options.requireAiAccess === true && task.access.mode === "none") {
      continue;
    }

    const createdAtMs = Date.parse(task.createdAt);
    if (!Number.isFinite(createdAtMs)) {
      continue;
    }

    const updatedAtMs = Date.parse(task.updatedAt);
    const completedAtMs = task.status === "done" && Number.isFinite(updatedAtMs) ? updatedAtMs : null;

    const dueMs = parseDueMs(task.dueDate, task.dueTime);
    const enrich = options.jiraWaitMetricsByTaskId?.[task.id];

    const loggedIntervals: LoggedTimeInterval[] = [];
    for (const entry of task.timeEntries) {
      const startMs = Date.parse(entry.start);
      const endMs = Date.parse(entry.end);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        loggedIntervals.push({ startMs, endMs });
      }
    }

    samples.push({
      taskId: task.id,
      ownerAccountId: task.ownerId,
      createdAtMs,
      completedAtMs,
      planned: task.block !== null || task.startDate !== null,
      initialDueMs: enrich?.initialDueMs !== undefined ? enrich.initialDueMs : dueMs,
      currentDueMs: enrich?.currentDueMs !== undefined ? enrich.currentDueMs : dueMs,
      requestedAtMs: enrich?.requestedAtMs ?? null,
      firstResponseAtMs: enrich?.firstResponseAtMs ?? null,
      fulfilledAtMs: enrich?.fulfilledAtMs ?? null,
      aiAssisted: enrich?.aiAssisted ?? false,
      dependencyKey: enrich?.dependencyKey ?? null,
      loggedIntervals
    });
  }

  return samples;
}

/**
 * Durable RevisionStore-backed persistence and live data aggregation layer for
 * Personal Work Insights, Work Coach, Workspace Preferences, and Personal/Project Overviews.
 */
export class StudioWorkspaceDataStore {
  private readonly nowMs: () => number;
  private readonly coachEngine: WorkCoachEngine;

  constructor(
    private readonly revisions: RevisionStore,
    options: StudioWorkspaceDataStoreOptions = {}
  ) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.coachEngine = new WorkCoachEngine({ now: () => new Date(this.nowMs()).toISOString() });
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private async transition<T, R>(
    scope: StorageScope,
    resource: string,
    initial: T,
    reduce: (state: T) => { state: T; result: R }
  ): Promise<R> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.revisions.transition(scope, resource, initial, reduce);
      } catch (error) {
        if (attempt === 0 && isDuplicateInsertError(error)) {
          continue;
        }
        throw error;
      }
    }
  }

  // ── Insights & Coach Consent ───────────────────────────────────────────────

  async getConsent(scope: PersonalDataScope): Promise<PersistedConsentRecord> {
    const normalized = normalizePersonalScope(scope);
    const row = await this.revisions.read<StoredInsightsConsentState>(
      normalized.storageScope,
      RESOURCE_INSIGHTS_CONSENT
    );
    if (!row) {
      return {
        ownerAccountId: normalized.ownerAccountId,
        active: false,
        consentVersion: 0,
        updatedAt: null
      };
    }
    return {
      ownerAccountId: normalized.ownerAccountId,
      active: row.value.active,
      consentVersion: row.value.consentVersion,
      updatedAt: row.value.updatedAt
    };
  }

  async setConsent(
    scope: PersonalDataScope,
    active: boolean,
    hooks?: { readonly onStopSchedule?: (scheduleId: string) => void }
  ): Promise<PersistedConsentRecord> {
    const normalized = normalizePersonalScope(scope);
    const updatedAt = this.nowIso();

    const record = await this.transition<StoredInsightsConsentState, PersistedConsentRecord>(
      normalized.storageScope,
      RESOURCE_INSIGHTS_CONSENT,
      {
        ownerAccountId: normalized.ownerAccountId,
        active: false,
        consentVersion: 0,
        updatedAt: null,
        cachedInsights: null
      },
      (current) => {
        const nextVersion = current.consentVersion + 1;
        const nextState: StoredInsightsConsentState = {
          ownerAccountId: normalized.ownerAccountId,
          active,
          consentVersion: nextVersion,
          updatedAt,
          cachedInsights: active ? current.cachedInsights : null
        };
        return {
          state: nextState,
          result: {
            ownerAccountId: normalized.ownerAccountId,
            active: nextState.active,
            consentVersion: nextState.consentVersion,
            updatedAt: nextState.updatedAt
          }
        };
      }
    );

    if (!active) {
      const persistedScheduleIds = await this.transition<PersistedCoachState, readonly string[]>(
        normalized.storageScope,
        RESOURCE_COACH_STATE,
        defaultCoachState(isoWeekKeyUtc(this.nowMs())),
        (current) => ({
          state: {
            ...current,
            registeredScheduleIds: []
          },
          result: [...current.registeredScheduleIds]
        })
      );

      const stopped = new Set<string>();
      for (const scheduleId of persistedScheduleIds) {
        if (!stopped.has(scheduleId)) {
          stopped.add(scheduleId);
          hooks?.onStopSchedule?.(scheduleId);
        }
      }
      this.coachEngine.revokeConsent(normalized.ownerAccountId, {
        onStopSchedule: (scheduleId) => {
          if (!stopped.has(scheduleId)) {
            stopped.add(scheduleId);
            hooks?.onStopSchedule?.(scheduleId);
          }
        }
      });
    }

    return record;
  }

  async getCachedInsights(scope: PersonalDataScope, current?: ComputePersistedInsightsOptions & {tasks: readonly PersonalTask[]}): Promise<CachedInsightsSnapshot | null> {
    const normalized = normalizePersonalScope(scope);
    const row = await this.revisions.read<StoredInsightsConsentState>(
      normalized.storageScope,
      RESOURCE_INSIGHTS_CONSENT
    );
    if (!row || !row.value.active || !row.value.cachedInsights) {
      return null;
    }
    if (row.value.cachedInsights.consentVersion !== row.value.consentVersion) {
      return null;
    }
    if (!current || row.value.ownerAccountId !== normalized.ownerAccountId) return null;
    const samples = personalTasksToWorkSamples(normalized.ownerAccountId, current.tasks, {
      installationId: normalized.installationId, requireAiAccess: true,
      jiraWaitMetricsByTaskId: current.jiraWaitMetricsByTaskId
    });
    const {sampleKey: saved, ...snapshot} = row.value.cachedInsights;
    return saved === sampleKey(samples,current.minAiComparisonSamples) ? structuredClone(snapshot) : null;
  }

  async computePersistedInsights(
    scope: PersonalDataScope,
    viewerAccountId: string,
    period: InsightsPeriod,
    personalTasks: readonly PersonalTask[],
    options: ComputePersistedInsightsOptions = {}
  ): Promise<InsightsResult> {
    const normalized = normalizePersonalScope(scope);
    const consent = await this.getConsent(normalized.libraryScope);

    if (viewerAccountId !== normalized.ownerAccountId) {
      return {
        status: "not_available",
        consentVersion: consent.consentVersion,
        metrics: null
      };
    }

    if (!consent.active) {
      return {
        status: "consent_required",
        consentVersion: consent.consentVersion,
        metrics: null
      };
    }

    const samples = personalTasksToWorkSamples(normalized.ownerAccountId, personalTasks, {
      installationId: normalized.installationId,
      requireAiAccess: true,
      jiraWaitMetricsByTaskId: options.jiraWaitMetricsByTaskId
    });

    const cachedAt = this.nowIso();
    const computed = computeInsights(
      {
        ownerAccountId: normalized.ownerAccountId,
        viewerAccountId,
        active: consent.active,
        consentVersion: consent.consentVersion
      },
      period,
      samples,
      { minAiComparisonSamples: options.minAiComparisonSamples, updatedAtMs: Date.parse(cachedAt) }
    );

    return this.transition<StoredInsightsConsentState, InsightsResult>(
      normalized.storageScope,
      RESOURCE_INSIGHTS_CONSENT,
      {
        ownerAccountId: normalized.ownerAccountId,
        active: false,
        consentVersion: 0,
        updatedAt: null,
        cachedInsights: null
      },
      (current) => {
        if (!current.active || current.consentVersion !== consent.consentVersion) {
          return {
            state: {
              ...current,
              cachedInsights: current.active ? current.cachedInsights : null
            },
            result: {
              status: "consent_required",
              consentVersion: current.consentVersion,
              metrics: null
            }
          };
        }
        return {
          state: {
            ...current,
            cachedInsights: {
              period: { startMs: period.startMs, endMs: period.endMs },
              consentVersion: current.consentVersion,
              result: computed,
              sampleKey: sampleKey(samples,options.minAiComparisonSamples),
              cachedAt
            }
          },
          result: computed
        };
      }
    );
  }

  // ── Work Coach Persistence, Planning, Feedback & Export ────────────────────

  async getCoachState(scope: PersonalDataScope): Promise<PersistedCoachState> {
    const normalized = normalizePersonalScope(scope);
    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    const row = await this.revisions.read<PersistedCoachState>(
      normalized.storageScope,
      RESOURCE_COACH_STATE
    );
    if (!row) {
      return defaultCoachState(currentWeekKey);
    }
    if (row.value.weekKey !== currentWeekKey) {
      return {
        ...structuredClone(row.value),
        suggestionsThisWeek: 0,
        weekKey: currentWeekKey
      };
    }
    return structuredClone(row.value);
  }

  async configureCoach(
    scope: PersonalDataScope,
    patch: CoachConfigPatch
  ): Promise<PersistedCoachState> {
    const normalized = normalizePersonalScope(scope);
    if (patch.mode !== undefined && !COACHING_MODES.includes(patch.mode)) {
      throw new Error("INVALID_INPUT: Unsupported coaching mode.");
    }
    if (
      patch.customWeeklyCap !== undefined &&
      patch.customWeeklyCap !== null &&
      (!Number.isInteger(patch.customWeeklyCap) || patch.customWeeklyCap < 0)
    ) {
      throw new Error("INVALID_INPUT: Custom weekly cap must be a non-negative integer.");
    }
    validateQuietHours(patch.quietHoursUtc);
    if (patch.goals !== undefined) {
      validateGoals(patch.goals);
    }

    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    return this.transition<PersistedCoachState, PersistedCoachState>(
      normalized.storageScope,
      RESOURCE_COACH_STATE,
      defaultCoachState(currentWeekKey),
      (current) => {
        const weekRolled = current.weekKey !== currentWeekKey;
        const next: PersistedCoachState = {
          ...current,
          mode: patch.mode ?? current.mode,
          customWeeklyCap:
            patch.customWeeklyCap !== undefined ? patch.customWeeklyCap : current.customWeeklyCap,
          quietHoursUtc:
            patch.quietHoursUtc !== undefined
              ? patch.quietHoursUtc
                ? { startHour: patch.quietHoursUtc.startHour, endHour: patch.quietHoursUtc.endHour }
                : null
              : current.quietHoursUtc,
          goals: patch.goals !== undefined ? patch.goals.map((g) => ({ ...g })) : current.goals,
          weekKey: currentWeekKey,
          suggestionsThisWeek: patch.resetWeeklyCounter || weekRolled ? 0 : current.suggestionsThisWeek
        };
        return { state: next, result: structuredClone(next) };
      }
    );
  }

  /**
   * Forgets everything the coach kept for this person: goals, mode, quiet hours, frequency and the
   * feedback log. Used when Work Insights consent is withdrawn. The report counter is kept so report
   * IDs are never reused.
   */
  async clearCoachData(scope: PersonalDataScope): Promise<void> {
    const normalized = normalizePersonalScope(scope);
    const weekKey = isoWeekKeyUtc(this.nowMs());
    await this.transition<PersistedCoachState, null>(normalized.storageScope, RESOURCE_COACH_STATE, defaultCoachState(weekKey),
      // The weekly count is kept too, so turning consent off and on does not reset the limit.
      (current) => ({ state: { ...defaultCoachState(weekKey), reportSeq: current.reportSeq,
        suggestionsThisWeek: current.weekKey === weekKey ? current.suggestionsThisWeek : 0 }, result: null }));
  }

  async registerCoachSchedule(
    scope: PersonalDataScope,
    scheduleId: string
  ): Promise<readonly string[]> {
    const normalized = normalizePersonalScope(scope);
    const trimmed = scheduleId.trim();
    if (!trimmed) {
      throw new Error("INVALID_INPUT: Schedule ID is required.");
    }

    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    const ids = await this.transition<PersistedCoachState, readonly string[]>(
      normalized.storageScope,
      RESOURCE_COACH_STATE,
      defaultCoachState(currentWeekKey),
      (current) => {
        const exists = current.registeredScheduleIds.includes(trimmed);
        const nextIds = exists
          ? [...current.registeredScheduleIds]
          : [...current.registeredScheduleIds, trimmed];
        return {
          state: { ...current, registeredScheduleIds: nextIds },
          result: nextIds
        };
      }
    );
    this.coachEngine.registerSchedule(normalized.ownerAccountId, trimmed);
    return ids;
  }

  async planAndRecordCoaching(
    scope: PersonalDataScope,
    baseline: CoachingBaseline,
    options: PlanPersistedCoachingOptions = {}
  ): Promise<CoachingPlanResult> {
    const normalized = normalizePersonalScope(scope);
    const consent = await this.getConsent(normalized.libraryScope);
    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    const currentHourUtc = options.currentHourUtc ?? new Date(this.nowMs()).getUTCHours();

    if (options.mode !== undefined && !COACHING_MODES.includes(options.mode)) {
      throw new Error("INVALID_INPUT: Unsupported coaching mode.");
    }
    validateQuietHours(options.quietHoursUtc);
    if (options.goals !== undefined) {
      validateGoals(options.goals);
    }

    return this.transition<PersistedCoachState, CoachingPlanResult>(
      normalized.storageScope,
      RESOURCE_COACH_STATE,
      defaultCoachState(currentWeekKey),
      (current) => {
        const effectiveUsed = current.weekKey === currentWeekKey ? current.suggestionsThisWeek : 0;
        const effectiveMode = options.mode ?? current.mode;
        const effectiveQuiet =
          options.quietHoursUtc !== undefined ? options.quietHoursUtc : current.quietHoursUtc;
        const effectiveCustomCap =
          options.customWeeklyCap !== undefined ? options.customWeeklyCap : current.customWeeklyCap;
        const effectiveGoals = options.goals ?? current.goals;

        const plan = planCoaching(
          {
            ownerAccountId: normalized.ownerAccountId,
            active: consent.active,
            consentVersion: consent.consentVersion
          },
          baseline,
          effectiveGoals,
          {
            mode: effectiveMode,
            agentId: options.agentId,
            currentHourUtc,
            quietHoursUtc: effectiveQuiet ?? undefined,
            suggestionsThisWeek: effectiveUsed,
            customWeeklyCap: effectiveCustomCap ?? undefined
          }
        );

        const nextUsed =
          plan.status === "ok" && plan.suggestions.length > 0
            ? effectiveUsed + plan.suggestions.length
            : effectiveUsed;

        return {
          state: {
            ...current,
            weekKey: currentWeekKey,
            suggestionsThisWeek: nextUsed
          },
          result: plan
        };
      }
    );
  }

  async recordCoachFeedback(
    scope: PersonalDataScope,
    suggestionId: string,
    decision: CoachingFeedbackDecision
  ): Promise<CoachingFeedbackResult> {
    const normalized = normalizePersonalScope(scope);
    const trimmedSuggestionId = suggestionId.trim();
    if (!trimmedSuggestionId) {
      throw new Error("INVALID_INPUT: Suggestion ID is required.");
    }

    const consent = await this.getConsent(normalized.libraryScope);
    const feedback = this.coachEngine.recordFeedback(
      {
        ownerAccountId: normalized.ownerAccountId,
        active: consent.active,
        consentVersion: consent.consentVersion
      },
      trimmedSuggestionId,
      decision
    );

    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    await this.transition<PersistedCoachState, void>(
      normalized.storageScope,
      RESOURCE_COACH_STATE,
      defaultCoachState(currentWeekKey),
      (current) => ({
        // Recording feedback (including "accept") NEVER auto-mutates schedules, goals, mode,
        // skills, permissions, or long-term memory.
        state: {
          ...current,
          feedbackLog: [...current.feedbackLog, feedback]
        },
        result: undefined
      })
    );

    return feedback;
  }

  async exportPersistedCoachReport(
    scope: PersonalDataScope,
    cadence: CoachReportCadence,
    format: "markdown" | "csv",
    baseline: CoachingBaseline,
    options?: PlanPersistedCoachingOptions
  ): Promise<{ readonly report: CoachReport; readonly exported: string }>;
  async exportPersistedCoachReport(
    scope: PersonalDataScope,
    cadence: CoachReportCadence,
    format: "pdf",
    baseline: CoachingBaseline,
    options?: PlanPersistedCoachingOptions
  ): Promise<{ readonly report: CoachReport; readonly exported: PdfReportPayload }>;
  async exportPersistedCoachReport(
    scope: PersonalDataScope,
    cadence: CoachReportCadence,
    format: CoachExportFormat,
    baseline: CoachingBaseline,
    options?: PlanPersistedCoachingOptions
  ): Promise<{ readonly report: CoachReport; readonly exported: string | PdfReportPayload }>;
  async exportPersistedCoachReport(
    scope: PersonalDataScope,
    cadence: CoachReportCadence,
    format: CoachExportFormat,
    baseline: CoachingBaseline,
    options: PlanPersistedCoachingOptions = {}
  ): Promise<{ readonly report: CoachReport; readonly exported: string | PdfReportPayload }> {
    const normalized = normalizePersonalScope(scope);
    const consent = await this.getConsent(normalized.libraryScope);
    if (!consent.active) {
      throw new Error("CONSENT_REQUIRED: Active coaching consent is required.");
    }

    const currentWeekKey = isoWeekKeyUtc(this.nowMs());
    const report = await this.transition<PersistedCoachState, CoachReport>(
      normalized.storageScope,
      RESOURCE_COACH_STATE,
      defaultCoachState(currentWeekKey),
      (current) => {
        const effectiveMode = options.mode ?? current.mode;
        const effectiveCustomCap =
          options.customWeeklyCap !== undefined ? options.customWeeklyCap : current.customWeeklyCap;
        const effectiveGoals = options.goals ?? current.goals;
        const plan = planCoaching(
          {
            ownerAccountId: normalized.ownerAccountId,
            active: consent.active,
            consentVersion: consent.consentVersion
          },
          baseline,
          effectiveGoals,
          {
            mode: effectiveMode,
            agentId: options.agentId,
            customWeeklyCap: effectiveCustomCap ?? undefined
          }
        );

        const nextSeq = current.reportSeq + 1;
        const generated: CoachReport = {
          reportId: `coach-report-${nextSeq}`,
          ownerAccountId: normalized.ownerAccountId,
          cadence,
          mode: plan.mode,
          goals: effectiveGoals.map((g) => ({ ...g })),
          suggestions: [...plan.suggestions],
          autoSharedToManager: false,
          generatedAt: this.nowIso()
        };

        return {
          state: {
            ...current,
            reportSeq: nextSeq
          },
          result: generated
        };
      }
    );

    const exported =
      format === "pdf"
        ? exportCoachReport(report, "pdf")
        : exportCoachReport(report, format);

    return { report, exported };
  }

  deliverPersistedCoachReportToDm(
    room: Room,
    ctx: MessengerContext,
    report: CoachReport
  ):
    | { readonly ok: true; readonly room: Room }
    | { readonly ok: false; readonly code: "PERSONAL_DM_ONLY" | "NOT_AVAILABLE" } {
    if (room.kind !== "dm") {
      return { ok: false, code: "PERSONAL_DM_ONLY" };
    }
    const humanMembers = room.members.filter((m) => m.kind === "human");
    const agentMembers = room.members.filter((m) => m.kind === "agent");
    if (
      room.members.length !== 2 ||
      humanMembers.length !== 1 ||
      agentMembers.length !== 1 ||
      humanMembers[0]?.id !== report.ownerAccountId
    ) {
      return { ok: false, code: "PERSONAL_DM_ONLY" };
    }

    const delivered = deliverCoachReportToMessenger(room, ctx, report);
    if (!delivered.ok) {
      return delivered;
    }
    if (delivered.room.messages.length !== room.messages.length + 1) {
      return { ok: false, code: "NOT_AVAILABLE" };
    }
    return delivered;
  }

  // ── Per-account Workspace Preferences ──────────────────────────────────────

  async getPreferences(scope: PersonalDataScope): Promise<WorkspacePreferences> {
    const normalized = normalizePersonalScope(scope);
    const row = await this.revisions.read<WorkspacePreferences>(
      normalized.storageScope,
      RESOURCE_WORKSPACE_PREFERENCES
    );
    if (!row) {
      return defaultPreferences();
    }
    return {
      density: row.value.density,
      widgetOrder: [...row.value.widgetOrder],
      hiddenWidgetIds: [...row.value.hiddenWidgetIds]
    };
  }

  async savePreferences(
    scope: PersonalDataScope,
    patch: Partial<WorkspacePreferences>
  ): Promise<WorkspacePreferences> {
    const normalized = normalizePersonalScope(scope);
    if (patch.density !== undefined) {
      validateDensity(patch.density);
    }

    return this.transition<WorkspacePreferences, WorkspacePreferences>(
      normalized.storageScope,
      RESOURCE_WORKSPACE_PREFERENCES,
      defaultPreferences(),
      (current) => {
        const dedupe = (ids: readonly string[]) => {
          const out: string[] = [];
          for (const id of ids) {
            const trimmed = id.trim();
            if (trimmed && !out.includes(trimmed)) {
              out.push(trimmed);
            }
          }
          return out;
        };

        const next: WorkspacePreferences = {
          density: patch.density ?? current.density,
          widgetOrder: patch.widgetOrder ? dedupe(patch.widgetOrder) : [...current.widgetOrder],
          hiddenWidgetIds: patch.hiddenWidgetIds
            ? dedupe(patch.hiddenWidgetIds)
            : [...current.hiddenWidgetIds]
        };
        return { state: next, result: structuredClone(next) };
      }
    );
  }

  // ── Live Personal & Project Overviews ──────────────────────────────────────

  async buildLivePersonalOverview(
    scope: PersonalDataScope,
    viewer: OverviewViewer,
    feeds: PersonalOverviewFeeds = {}
  ): Promise<OverviewViewModel> {
    const normalized = normalizePersonalScope(scope);
    if (viewer.accountId !== normalized.ownerAccountId) {
      throw new Error("NOT_AVAILABLE: Personal overview is restricted to its owner.");
    }

    const preferences = await this.getPreferences(normalized.libraryScope);

    // 1. Live Personal Tasks (My Day & Work Status)
    const myDayTasks = (feeds.personalTasks ?? [])
      .filter((task) => {
        if (
          task.installationId !== normalized.installationId ||
          task.ownerId !== normalized.ownerAccountId ||
          task.status === "deleted"
        ) {
          return false;
        }
        if (!viewer.hasResourceAccess(task.id)) {
          return false;
        }
        if (task.jiraIssueKey && !viewer.hasResourceAccess(task.jiraIssueKey)) {
          return false;
        }
        if (!task.jiraIssueKey && task.jiraIssueId && !viewer.hasResourceAccess(task.jiraIssueId)) {
          return false;
        }
        return true;
      })
      .map((task) => ({
        id: task.id,
        title: task.title,
        route: `/tasks/${task.id}`
      }));

    // 2. Active Personal AI Team Deployments
    const aiTeams = (feeds.teamDeployments ?? [])
      .filter(
        (deployment) =>
          deployment.status === "Active" &&
          deployment.scope.scopeType === "personal" &&
          deployment.scope.installationId === normalized.installationId &&
          deployment.scope.ownerAccountId === normalized.ownerAccountId
      )
      .map((deployment) => ({
        deploymentId: deployment.deploymentId,
        name: deployment.name,
        status: deployment.status
      }));

    // 3. Waiting On (from live ProjectReviewService instances and/or direct waiting items)
    const waitingMap = new Map<string, { readonly requestId: string; readonly issueKey: string; readonly route: string }>();
    const reviewServices: ProjectReviewService[] = [
      ...(feeds.reviewService ? [feeds.reviewService] : []),
      ...(feeds.reviewServices ?? [])
    ];
    for (const service of reviewServices) {
      const [others, mine] = await Promise.all([
        service.waitingOn(normalized.ownerAccountId, "others"),
        service.waitingOn(normalized.ownerAccountId, "me")
      ]);
      for (const group of [...others, ...mine]) {
        for (const entry of group.requests) {
          if (!waitingMap.has(entry.id) && viewer.hasResourceAccess(entry.issueId)) {
            waitingMap.set(entry.id, {
              requestId: entry.id,
              issueKey: entry.issueId,
              route: `/waiting/${entry.id}`
            });
          }
        }
      }
    }
    for (const item of feeds.waitingOn ?? []) {
      if (!waitingMap.has(item.requestId) && viewer.hasResourceAccess(item.issueKey)) {
        waitingMap.set(item.requestId, item);
      }
    }

    // 4. Approval Inbox (from live Track A/B ApprovalStore — zero duplicate approval engine)
    const approvalStores: Pick<ApprovalStorePort, "list">[] = [
      ...(feeds.approvalStore ? [feeds.approvalStore] : []),
      ...(feeds.approvalStores ?? [])
    ];
    const now = this.nowMs();
    const seenApprovalIds = new Set<string>();
    const approvals: { readonly approvalId: string; readonly issueKey: string; readonly route: string }[] = [];
    for (const store of approvalStores) {
      const records: ApprovalRecord[] = await store.list(normalized.installationId);
      for (const record of records) {
        if (seenApprovalIds.has(record.id)) {
          continue;
        }
        if (effectiveStatus(record, now) !== "pending") {
          continue;
        }
        const issueKey = record.target.issueKey ?? record.target.projectId;
        if (!viewer.hasResourceAccess(issueKey)) {
          continue;
        }
        seenApprovalIds.add(record.id);
        approvals.push({
          approvalId: record.id,
          issueKey,
          route: `/approvals/${record.id}`
        });
      }
    }

    for (const item of feeds.approvals ?? []) {
      if (!seenApprovalIds.has(item.approvalId) && viewer.hasResourceAccess(item.issueKey)) {
        approvals.push(item);
        seenApprovalIds.add(item.approvalId);
      }
    }

    // 5. Top Risks (access-filtered)
    const risks = (feeds.risks ?? []).filter((risk) => viewer.hasResourceAccess(risk.issueKey));

    const data: OverviewDataInput = {
      myDayTasks,
      aiTeams,
      waitingOn: [...waitingMap.values()],
      approvals,
      risks
    };

    return buildOverview(viewer, normalized.libraryScope, preferences, data);
  }

  async buildLiveProjectOverview(
    scope: ProjectDataScope,
    viewerAccountId: string,
    preferences: WorkspacePreferences,
    reviewService: ProjectReviewService
  ): Promise<OverviewViewModel> {
    const normalized = normalizeProjectScope(scope);
    const viewer = viewerAccountId.trim();
    if (!viewer) {
      throw new Error("NOT_AVAILABLE: Viewer identity is required.");
    }

    return buildProjectOverviewFromReviewService(
      viewer,
      normalized.libraryScope,
      preferences,
      reviewService
    );
  }
}
