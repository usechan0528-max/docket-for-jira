import { contentHash } from "./hash.js";
import type { ActionKind, ActionPayload, TargetRef } from "./types.js";

/**
 * Changes an AI or app must never make in Jira, whatever the policy says (PERMISSIONS: Disabled, fixed).
 * They have no adapter; a draft that asks for one is refused as not permitted.
 */
const FORBIDDEN = /^(delete|remove|archive|set_permission|permission|grant|approve|approval|bulk)/i;

const FIELDS: Record<ActionKind, readonly string[]> = {
  comment: ["kind", "issueId", "body"],
  create_issue: ["kind", "projectId", "issueTypeId", "fields"],
  assignee: ["kind", "issueId", "accountId"],
  priority: ["kind", "issueId", "priorityId"],
  due_date: ["kind", "issueId", "dueDate"],
  transition: ["kind", "issueId", "transitionId"]
};

export const MAX_COMMENT_LENGTH = 32_000;

/**
 * Create fields that would change where or as whom the issue is created. The target project and
 * issue type come only from projectId/issueTypeId, which permissions and approvals are checked against.
 */
const RESERVED_CREATE_FIELDS = new Set(["project", "issuetype", "reporter", "security"]);
const FIELD_ID = /^(?:[a-z][A-Za-z0-9_]{0,63}|customfield_\d{1,12})$/;

export type PayloadCheck = { ok: true; payload: ActionPayload } | { ok: false; code: "INVALID_INPUT" | "NOT_PERMITTED" };

const text = (value: unknown, max = 255): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Strict structural check. Unknown keys are refused so the reviewed hash covers everything sent. */
export function checkPayload(value: unknown): PayloadCheck {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, code: "INVALID_INPUT" };
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string") return { ok: false, code: "INVALID_INPUT" };
  if (FORBIDDEN.test(kind)) return { ok: false, code: "NOT_PERMITTED" };
  if (!Object.hasOwn(FIELDS, kind)) return { ok: false, code: "INVALID_INPUT" };
  const allowed = FIELDS[kind as ActionKind];
  const keys = Object.keys(record);
  if (keys.length !== allowed.length || keys.some(k => !allowed.includes(k))) return { ok: false, code: "INVALID_INPUT" };

  const valid = (() => {
    switch (kind as ActionKind) {
      case "comment":
        return text(record.issueId) && text(record.body, MAX_COMMENT_LENGTH);
      case "create_issue": {
        const fields = record.fields;
        if (!text(record.projectId) || !text(record.issueTypeId)) return false;
        if (!fields || typeof fields !== "object" || Array.isArray(fields)) return false;
        const entries = Object.entries(fields as Record<string, unknown>);
        return entries.length > 0 && entries.every(([k, v]) => FIELD_ID.test(k) && !RESERVED_CREATE_FIELDS.has(k) &&
            typeof v === "string" && v.length <= MAX_COMMENT_LENGTH)
          && text((fields as Record<string, unknown>).summary);
      }
      case "assignee":
        return text(record.issueId) && (record.accountId === null || text(record.accountId));
      case "priority":
        return text(record.issueId) && text(record.priorityId);
      case "due_date":
        return text(record.issueId) && (record.dueDate === null || isIsoDay(record.dueDate));
      case "transition":
        return text(record.issueId) && text(record.transitionId);
    }
  })();
  return valid ? { ok: true, payload: value as ActionPayload } : { ok: false, code: "INVALID_INPUT" };
}

export function hashPayload(payload: ActionPayload): string {
  return contentHash(payload);
}

export function targetOf(payload: ActionPayload): TargetRef {
  return payload.kind === "create_issue"
    ? { type: "project", projectId: payload.projectId }
    : { type: "issue", issueId: payload.issueId };
}
