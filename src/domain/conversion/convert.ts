import {
  contentHash, dispatchKey, executeAction, fail, isIsoDay, MAX_COMMENT_LENGTH, reconcileAction
} from "../actions/index.js";
import type { ActionDraft, ActionError, CallerContext, DispatchRecord } from "../actions/index.js";
import type {
  ConversionDeps, ConversionPreview, ConversionRequest, ConversionResult, CreateField, FieldDiff, FieldMapping,
  FieldSource, JiraLink, PreviewResult, PrivateTask
} from "./types.js";

const SOURCES: readonly FieldSource[] = ["title", "description", "dueDate", "priority"];

export const VISIBILITY_MESSAGE =
  "Everyone who can browse this project can see these fields. Your notes, attachments, chats and memory stay private.";

export function conversionActionId(taskId: string): string {
  return `convert:${taskId}`;
}

const id = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 255;

function callerError(caller: CallerContext): ActionError | null {
  if (!caller || !id(caller.accountId) || !id(caller.installationId)) return fail("USER_CONTEXT_REQUIRED");
  // Conversion starts only from the user's own action; agents cannot start or confirm it.
  if (caller.actor !== "user") return fail("NOT_PERMITTED");
  return null;
}

/** Strict mapping check: each field takes exactly one allowed private source or one typed value. */
export function parseMapping(value: unknown): Record<string, FieldMapping> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result: Record<string, FieldMapping> = {};
  for (const [fieldId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!id(fieldId) || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const keys = Object.keys(raw);
    if (keys.length !== 1) return null;
    const entry = raw as Record<string, unknown>;
    if (keys[0] === "from") {
      if (typeof entry.from !== "string" || !(SOURCES as readonly string[]).includes(entry.from)) return null;
      result[fieldId] = { from: entry.from as FieldSource };
    } else if (keys[0] === "value") {
      if (typeof entry.value !== "string" || entry.value.length > MAX_COMMENT_LENGTH) return null;
      result[fieldId] = { value: entry.value };
    } else {
      return null;
    }
  }
  return result;
}

function sourceValue(task: PrivateTask, source: FieldSource): string {
  const value = task[source];
  return typeof value === "string" ? value : "";
}

function validValue(field: CreateField, value: string): boolean {
  if (value === "") return true;
  if (field.type === "date") return isIsoDay(value);
  if (field.type === "string" || field.type === "priority") return value.length <= 255 && !/[\r\n]/.test(value);
  return true;
}

type Built = { ok: true; task: PrivateTask; preview: ConversionPreview } | ActionError;

async function buildPreview(request: ConversionRequest, deps: ConversionDeps): Promise<Built> {
  const { caller } = request;
  const denied = callerError(caller);
  if (denied) return denied;
  if (!id(request.taskId) || !id(request.projectId) || !id(request.issueTypeId)) return fail("INVALID_INPUT");
  const mapping = parseMapping(request.mapping);
  if (!mapping) return fail("INVALID_INPUT");

  const task = await deps.tasks.read(caller.installationId, caller.accountId, request.taskId);
  if (!task || task.ownerAccountId !== caller.accountId || task.installationId !== caller.installationId) {
    return fail("NOT_AVAILABLE");
  }
  const meta = await deps.createMeta.fields(caller, request.projectId, request.issueTypeId);
  if (!meta) return fail("NOT_AVAILABLE");
  const byId = new Map(meta.map(field => [field.id, field]));
  if (Object.keys(mapping).some(fieldId => !byId.has(fieldId))) return fail("INVALID_INPUT");

  const fields: Record<string, string> = {};
  const diff: FieldDiff[] = [];
  for (const field of meta) {
    const entry = mapping[field.id];
    if (!entry) continue;
    const isSource = "from" in entry;
    const value = (isSource ? sourceValue(task, entry.from) : entry.value).trim();
    if (!validValue(field, value)) return fail("INVALID_INPUT");
    if (value === "") continue;
    fields[field.id] = value;
    diff.push({
      fieldId: field.id, name: field.name, from: isSource ? entry.from : "typed",
      privateValue: isSource ? sourceValue(task, entry.from) : null, publicValue: value
    });
  }
  const mapped = new Set(Object.values(mapping).flatMap(entry => ("from" in entry ? [entry.from] : [])));
  const privateOnly = SOURCES.filter(source => sourceValue(task, source).trim() !== "" && !mapped.has(source));
  const missingRequired = meta.filter(field => field.required && !fields[field.id]).map(field => field.id);
  const previewHash = contentHash({
    taskId: task.taskId, taskVersion: task.version, projectId: request.projectId, issueTypeId: request.issueTypeId, fields
  });
  return {
    ok: true,
    task,
    preview: {
      taskId: task.taskId,
      taskVersion: task.version,
      projectId: request.projectId,
      issueTypeId: request.issueTypeId,
      fields,
      missingRequired,
      ready: missingRequired.length === 0,
      diff,
      privateOnly,
      notIncluded: {
        notes: task.notes.length, attachments: task.attachments.length, chats: task.chats.length,
        memory: task.memoryRefs.length
      },
      visibility: { scope: "project", projectId: request.projectId, message: VISIBILITY_MESSAGE },
      previewHash
    }
  };
}

/** personal.convertPreview — shows exactly what would become public. No Jira writes. */
export async function previewConversion(request: ConversionRequest, deps: ConversionDeps): Promise<PreviewResult> {
  const built = await buildPreview(request, deps);
  return built.ok ? { ok: true, data: built.preview } : built;
}

function success(taskId: string, link: JiraLink, linked: boolean, replayed: boolean, reconciled: boolean): ConversionResult {
  return { ok: true, data: { taskId, issueId: link.issueId, issueKey: link.issueKey, linked, replayed, reconciled } };
}

/** Links the private task to the created issue; retries once against a concurrent task edit. */
async function linkTask(caller: CallerContext, task: PrivateTask, link: JiraLink, deps: ConversionDeps): Promise<boolean> {
  if (await deps.linker.link(caller.installationId, caller.accountId, task.taskId, task.version, link)) return true;
  const latest = await deps.tasks.read(caller.installationId, caller.accountId, task.taskId);
  if (!latest) return false;
  if (latest.jiraLink) return latest.jiraLink.issueId === link.issueId;
  return deps.linker.link(caller.installationId, caller.accountId, task.taskId, latest.version, link);
}

async function finish(
  caller: CallerContext, task: PrivateTask, data: { resultId: string; resultKey?: string; dispatchId: string },
  deps: ConversionDeps, flags: { replayed: boolean; reconciled: boolean }
): Promise<ConversionResult> {
  const link: JiraLink = { issueId: data.resultId, issueKey: data.resultKey ?? data.resultId, conversionId: data.dispatchId };
  const linked = await linkTask(caller, task, link, deps);
  return success(task.taskId, link, linked, flags.replayed, flags.reconciled);
}

/** Resolves an earlier attempt for this task across edits without ever creating again. Null means none exists. */
async function resumeEarlier(caller: CallerContext, task: PrivateTask, draftVersion: number, deps: ConversionDeps) {
  const actionId = conversionActionId(task.taskId);
  const row = await deps.store.read(dispatchKey(caller.installationId, actionId, draftVersion));
  const record = row && "dispatchId" in row.record ? (row.record as DispatchRecord) : null;
  if (!record) return null;
  if (record.accountId !== caller.accountId || record.actionId !== actionId) return fail("NOT_AVAILABLE");
  if (record.status === "failed" || record.status === "blocked") return null;
  const resolved = await reconcileAction({ caller, actionId, draftVersion }, deps);
  if (!resolved.ok) return resolved;
  return finish(caller, task, resolved.data, deps, { replayed: true, reconciled: record.status !== "succeeded" });
}

/**
 * personal.convertConfirm — the user's final confirmation. Creates the issue once through the
 * shared create adapter (executeAction), keeps the private task and links both sides. A lost
 * response is reconciled by the dispatch marker; it is never created twice.
 */
export async function confirmConversion(
  input: ConversionRequest & { expectedVersion: number; previewHash: string; confirmed: boolean; idempotencyKey: string },
  deps: ConversionDeps
): Promise<ConversionResult> {
  const { caller } = input;
  const denied = callerError(caller);
  if (denied) return denied;
  if (!id(input.taskId) || !id(input.idempotencyKey) || !Number.isSafeInteger(input.expectedVersion)) {
    return fail("INVALID_INPUT");
  }
  const task = await deps.tasks.read(caller.installationId, caller.accountId, input.taskId);
  if (!task || task.ownerAccountId !== caller.accountId || task.installationId !== caller.installationId) {
    return fail("NOT_AVAILABLE");
  }
  if (task.jiraLink) return success(task.taskId, task.jiraLink, true, true, false);

  if (input.confirmed !== true) return fail("CONFIRMATION_REQUIRED");
  const earlier = await resumeEarlier(caller, task, input.expectedVersion, deps);
  if (earlier) return earlier;

  if (task.version !== input.expectedVersion) return fail("VERSION_CONFLICT");
  const built = await buildPreview(input, deps);
  if (!built.ok) return built;
  const { preview } = built;
  if (preview.taskVersion !== input.expectedVersion || preview.previewHash !== input.previewHash) {
    return fail("VERSION_CONFLICT");
  }
  if (!preview.ready) return fail("INVALID_INPUT");

  const payload = {
    kind: "create_issue" as const, projectId: preview.projectId, issueTypeId: preview.issueTypeId, fields: preview.fields
  };
  const draft: ActionDraft = {
    actionId: conversionActionId(task.taskId),
    installationId: caller.installationId,
    ownerAccountId: caller.accountId,
    draftVersion: task.version,
    payload,
    payloadHash: contentHash(payload),
    sourceVersion: null,
    proposedBy: "user"
  };
  const result = await executeAction({
    caller, draft,
    confirmation: { confirmed: true, payloadHash: draft.payloadHash, draftVersion: draft.draftVersion, idempotencyKey: input.idempotencyKey }
  }, deps);
  if (result.ok) return finish(caller, task, result.data, deps, { replayed: result.data.replayed, reconciled: false });
  if (result.code !== "WRITE_UNKNOWN") return result;

  const resolved = await reconcileAction({ caller, actionId: draft.actionId, draftVersion: draft.draftVersion }, deps);
  if (!resolved.ok) return resolved;
  return finish(caller, task, resolved.data, deps, { replayed: false, reconciled: true });
}

/** Read-only recovery for a conversion whose create result is unknown. */
export async function reconcileConversion(
  input: { caller: CallerContext; taskId: string; draftVersion: number }, deps: ConversionDeps
): Promise<ConversionResult> {
  const { caller } = input;
  const denied = callerError(caller);
  if (denied) return denied;
  const task = await deps.tasks.read(caller.installationId, caller.accountId, input.taskId);
  if (!task || task.ownerAccountId !== caller.accountId) return fail("NOT_AVAILABLE");
  if (task.jiraLink) return success(task.taskId, task.jiraLink, true, true, false);
  const earlier = await resumeEarlier(caller, task, input.draftVersion, deps);
  return earlier ?? fail("NOT_AVAILABLE", "Nothing was sent for this conversion.");
}

export type WorkItem = { kind: "jira"; issueId: string; taskId?: string } | { kind: "private"; taskId: string };

/** A converted task and its Jira issue are one item of work; it is never counted twice. */
export function mergeConvertedWork(
  tasks: readonly Pick<PrivateTask, "taskId" | "jiraLink">[], jiraIssueIds: readonly string[]
): { total: number; items: WorkItem[] } {
  const issues = new Set(jiraIssueIds);
  const linkedTo = new Map<string, string>();
  const items: WorkItem[] = [];
  for (const task of tasks) {
    if (task.jiraLink && issues.has(task.jiraLink.issueId)) linkedTo.set(task.jiraLink.issueId, task.taskId);
    else items.push({ kind: "private", taskId: task.taskId });
  }
  for (const issueId of issues) {
    const taskId = linkedTo.get(issueId);
    items.push(taskId ? { kind: "jira", issueId, taskId } : { kind: "jira", issueId });
  }
  return { total: items.length, items };
}
