import { DEFAULT_LIMITS } from "./preset.js";
import type {
  ErrorCode, HandlerResult, ReleaseReviewLimits, ReleaseTask, ReleaseTeamDeps, StageFailure, StageState
} from "./types.js";

export const ok = <T>(data: T): HandlerResult<T> => ({ ok: true, data });

const MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "Check the request and try again.",
  NOT_AVAILABLE: "This item is not available.",
  VERSION_CONFLICT: "This changed since you opened it. Reload and try again.",
  BUDGET_HELD: "This review is on hold because a usage limit was reached.",
  SOURCE_INCOMPLETE: "Some Jira content could not be read. Try again later."
};

export function fail<T>(code: ErrorCode, safeMessage = MESSAGES[code], retryable?: boolean): HandlerResult<T> {
  return {
    ok: false,
    code,
    retryable: retryable ?? (code === "VERSION_CONFLICT" || code === "SOURCE_INCOMPLETE"),
    safeMessage
  };
}

export const limitsOf = (deps: ReleaseTeamDeps): ReleaseReviewLimits => ({ ...DEFAULT_LIMITS, ...deps.limits });

/** Canonical body used to compare repeated idempotency keys. */
export const bodyOf = (...parts: unknown[]) => JSON.stringify(parts);

/** FNV-1a, enough to name an input version; IDs and revisions only, never text. */
export function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isKey = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 128;

export function issueKeyOf(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const key = value.issueKey;
  return typeof key === "string" && /^[A-Z][A-Z0-9_]*-\d+$/.test(key) ? key : null;
}

export interface TaskView {
  taskId: string;
  rootTaskId: string;
  state: ReleaseTask["state"];
  issueKey: string | null;
  stages: { qa: StageState; pm: StageState };
  actions: ("retry_qa" | "retry_pm")[];
  reportId: string | null;
  /** External model calls made under this root task, retries and lost attempts included. */
  modelCalls: number;
  version: number;
  createdAt: string;
  deduplicated: boolean;
}

export function taskView(task: ReleaseTask, deduplicated = false, issueVisible = true): TaskView {
  const actions: TaskView["actions"] = [];
  if (task.state === "partial") {
    if (task.stages.qa.status === "failed" && task.stages.qa.retryable) actions.push("retry_qa");
    else if (task.stages.pm.status === "failed" && task.stages.pm.retryable) actions.push("retry_pm");
  }
  return {
    taskId: task.taskId,
    rootTaskId: task.rootTaskId,
    state: task.state,
    issueKey: issueVisible ? task.issueKey : null,
    stages: structuredClone(task.stages),
    actions,
    reportId: task.reportId ?? null,
    modelCalls: task.modelCalls,
    version: task.version,
    createdAt: task.createdAt,
    deduplicated
  };
}

export const FAILURE_TEXT: Record<StageFailure, string> = {
  source_incomplete: "some Jira content could not be read",
  not_available: "the issue is no longer available",
  budget_held: "a usage limit was reached",
  model_error: "the model did not respond",
  invalid_output: "the result did not pass validation",
  call_limit: "this review reached its call limit",
  interrupted: "the step stopped before it finished"
};
