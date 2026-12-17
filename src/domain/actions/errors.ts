import type { ActionError, ErrorCode } from "./types.js";

const MESSAGES: Record<ErrorCode, [boolean, string]> = {
  INVALID_INPUT: [false, "Check the highlighted fields and try again."],
  NOT_AVAILABLE: [false, "This item is unavailable."],
  NOT_PERMITTED: [false, "You can't make this change in Jira."],
  VERSION_CONFLICT: [false, "This changed since you reviewed it. Refresh and review it again."],
  CONFIRMATION_REQUIRED: [false, "Review the final content and confirm to continue."],
  APPROVAL_REQUIRED: [false, "This change needs a valid approval for the reviewed content."],
  COPY_ONLY: [false, "Posting is turned off here. You can copy the reviewed text instead."],
  STOPPED: [true, "Actions are paused. Nothing was sent."],
  LIMIT_REACHED: [true, "The change limit was reached. Nothing was sent."],
  IN_PROGRESS: [true, "This change is already being sent. Wait for the result."],
  WRITE_UNKNOWN: [false, "We couldn't confirm whether Jira saved this change. Check the result instead of sending it again."],
  WRITE_FAILED: [false, "Jira didn't save this change. Review it and confirm again to retry."],
  USER_CONTEXT_REQUIRED: [false, "Open Docket in Jira and confirm this change yourself."],
  IDEMPOTENCY_CONFLICT: [false, "This request conflicts with an earlier one. Refresh and try again."]
};

/** Errors never carry draft text, Jira content or identifiers beyond the request ID. */
export function fail(code: ErrorCode, safeMessage?: string): ActionError {
  const [retryable, message] = MESSAGES[code];
  return { ok: false, code, retryable, safeMessage: safeMessage ?? message };
}
