import { fail, parseCaller } from "../actions/index.js";
import type { ActionError } from "../actions/index.js";
import { confirmConversion, parseMapping, previewConversion } from "./convert.js";
import type { ConversionDeps, ConversionResult, PreviewResult } from "./types.js";

const id = (v: unknown, max = 255): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

function only(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every(k => keys.includes(k));
}

function withRequest<T extends { ok: boolean }>(result: T, requestId: string | undefined): T {
  return result.ok || requestId === undefined ? result : { ...result, requestId };
}

/** personal.convertPreview resolver. Payload: { taskId, projectId, issueTypeId, mapping }. */
export async function handleConversionPreview(context: unknown, payload: unknown, deps: ConversionDeps): Promise<PreviewResult> {
  const caller = parseCaller(context);
  if (!caller) return fail("USER_CONTEXT_REQUIRED");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return fail("INVALID_INPUT");
  const record = payload as Record<string, unknown>;
  if (!only(record, ["taskId", "projectId", "issueTypeId", "mapping"])) return fail("INVALID_INPUT");
  const mapping = parseMapping(record.mapping);
  if (!id(record.taskId) || !id(record.projectId) || !id(record.issueTypeId) || !mapping) return fail("INVALID_INPUT");
  return previewConversion({
    caller, taskId: record.taskId, projectId: record.projectId, issueTypeId: record.issueTypeId, mapping
  }, deps);
}

/**
 * personal.convertConfirm resolver. Payload follows API_SPEC: { requestId, idempotencyKey,
 * targetRef: taskId, expectedVersion: taskVersion, input: { projectId, issueTypeId, mapping, previewHash, confirmed } }.
 */
export async function handleConversionConfirm(context: unknown, payload: unknown, deps: ConversionDeps): Promise<ConversionResult> {
  const record = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
  const requestId = record && id(record.requestId, 128) ? record.requestId : undefined;
  const caller = parseCaller(context);
  if (!caller) return withRequest<ActionError>(fail("USER_CONTEXT_REQUIRED"), requestId);
  const invalid = withRequest<ActionError>(fail("INVALID_INPUT"), requestId);
  if (!record || !only(record, ["requestId", "idempotencyKey", "targetRef", "expectedVersion", "input"])) return invalid;
  const { idempotencyKey, targetRef, expectedVersion, input } = record;
  if (!requestId || !id(idempotencyKey, 128) || !id(targetRef)) return invalid;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return invalid;
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid;
  const body = input as Record<string, unknown>;
  if (!only(body, ["projectId", "issueTypeId", "mapping", "previewHash", "confirmed"])) return invalid;
  const mapping = parseMapping(body.mapping);
  if (!id(body.projectId) || !id(body.issueTypeId) || !mapping || !id(body.previewHash, 128)
    || typeof body.confirmed !== "boolean") return invalid;
  const result = await confirmConversion({
    caller, taskId: targetRef, projectId: body.projectId, issueTypeId: body.issueTypeId, mapping,
    expectedVersion, previewHash: body.previewHash, confirmed: body.confirmed, idempotencyKey
  }, deps);
  return withRequest(result, requestId);
}
