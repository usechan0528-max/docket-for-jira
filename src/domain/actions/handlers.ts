import type { IssueAssessment, IssueFacts } from "../requests/index.js";
import { fail } from "./errors.js";
import { executeAction, reconcileAction } from "./executor.js";
import { checkFollowUp, followUpActionDraft, type FollowUpDraft } from "./followup.js";
import type { ActionDeps, ActionDraft, ActionError, ActionResult, CallerContext } from "./types.js";

/**
 * Resolver-level handlers. The caller comes only from the server-side resolver context
 * (Track A's parseIdentity flattens Forge context into { accountId, installationId }).
 * The payload follows API_SPEC: requestId, idempotencyKey, targetRef, expectedVersion, input.
 */

export interface ActionDraftReader {
  get(installationId: string, ownerAccountId: string, actionId: string): Promise<ActionDraft | null>;
}

export interface FollowUpDraftReader {
  get(installationId: string, ownerAccountId: string, draftId: string): Promise<FollowUpDraft | null>;
}

/** Latest shared facts and assessment for an issue, read with the caller's current access. Null hides everything. */
export interface RequestSnapshotReader {
  latest(caller: CallerContext, issueId: string): Promise<{
    facts: IssueFacts; assessment: IssueAssessment; issueVersion: string;
  } | null>;
}

export interface MutationPayload {
  requestId: string;
  idempotencyKey: string;
  targetRef: string;
  expectedVersion: number;
  input?: { payloadHash: string; confirmed: boolean };
}

export function parseCaller(context: unknown): CallerContext | null {
  if (!context || typeof context !== "object") return null;
  const { accountId, installationId } = context as Record<string, unknown>;
  const ok = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 255;
  if (!ok(accountId) || !ok(installationId)) return null;
  return { accountId, installationId, actor: "user" };
}

const id = (v: unknown, max = 255): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

function requestIdOf(payload: unknown): string | undefined {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>).requestId : undefined;
  return id(value, 128) ? value : undefined;
}

/** Strict: unknown keys (for example a smuggled accountId or actor) are refused. */
export function parseMutation(payload: unknown, needsInput: boolean): MutationPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const allowed = needsInput
    ? ["requestId", "idempotencyKey", "targetRef", "expectedVersion", "input"]
    : ["requestId", "idempotencyKey", "targetRef", "expectedVersion"];
  if (Object.keys(record).some(k => !allowed.includes(k))) return null;
  const { requestId, idempotencyKey, targetRef, expectedVersion } = record;
  if (!id(requestId, 128) || !id(idempotencyKey, 128) || !id(targetRef)) return null;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return null;
  if (!needsInput) return { requestId, idempotencyKey, targetRef, expectedVersion };
  const input = record.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { payloadHash, confirmed } = input as Record<string, unknown>;
  if (Object.keys(input).some(k => k !== "payloadHash" && k !== "confirmed")) return null;
  if (!id(payloadHash, 128) || typeof confirmed !== "boolean") return null;
  return { requestId, idempotencyKey, targetRef, expectedVersion, input: { payloadHash, confirmed } };
}

function withRequest<T extends { ok: boolean }>(result: T, requestId: string | undefined): T {
  return result.ok || requestId === undefined ? result : { ...result, requestId };
}

/** actions.confirm — confirms one reviewed draft and executes it as the caller. */
export async function handleConfirmAction(
  context: unknown, payload: unknown, deps: ActionDeps & { drafts: ActionDraftReader }
): Promise<ActionResult> {
  const requestId = requestIdOf(payload);
  const caller = parseCaller(context);
  if (!caller) return withRequest(fail("USER_CONTEXT_REQUIRED"), requestId);
  const parsed = parseMutation(payload, true);
  if (!parsed?.input) return withRequest(fail("INVALID_INPUT"), requestId);
  const draft = await deps.drafts.get(caller.installationId, caller.accountId, parsed.targetRef);
  if (!draft) return withRequest(fail("NOT_AVAILABLE"), requestId);
  const result = await executeAction({
    caller, draft,
    confirmation: { ...parsed.input, draftVersion: parsed.expectedVersion, idempotencyKey: parsed.idempotencyKey }
  }, deps);
  return withRequest(result, requestId);
}

/** actions.reconcile — read-only recovery of an unknown result. */
export async function handleReconcileAction(context: unknown, payload: unknown, deps: ActionDeps): Promise<ActionResult> {
  const requestId = requestIdOf(payload);
  const caller = parseCaller(context);
  if (!caller) return withRequest(fail("USER_CONTEXT_REQUIRED"), requestId);
  const parsed = parseMutation(payload, false);
  if (!parsed) return withRequest(fail("INVALID_INPUT"), requestId);
  const result = await reconcileAction({ caller, actionId: parsed.targetRef, draftVersion: parsed.expectedVersion }, deps);
  return withRequest(result, requestId);
}

export type FollowUpDeps = ActionDeps & { followUps: FollowUpDraftReader; snapshots: RequestSnapshotReader };
export type CopyResult = { ok: true; data: { draftId: string; version: number; text: string } } | ActionError;

/** Loads a follow-up draft and re-checks source, versions and access. */
async function currentFollowUp(context: unknown, payload: unknown, deps: FollowUpDeps):
    Promise<{ error: ActionError } | { caller: CallerContext; parsed: MutationPayload; draft: FollowUpDraft }> {
  const caller = parseCaller(context);
  if (!caller) return { error: fail("USER_CONTEXT_REQUIRED") };
  const parsed = parseMutation(payload, true);
  if (!parsed?.input) return { error: fail("INVALID_INPUT") };
  const draft = await deps.followUps.get(caller.installationId, caller.accountId, parsed.targetRef);
  if (!draft || draft.ownerAccountId !== caller.accountId) return { error: fail("NOT_AVAILABLE") };
  const latest = await deps.snapshots.latest(caller, draft.issueId);
  if (!latest) return { error: fail("NOT_AVAILABLE") };
  const check = checkFollowUp(draft, { ...latest, viewer: caller.accountId });
  if (check.status === "hidden") return { error: fail("NOT_AVAILABLE") };
  if (check.status !== "current") return { error: fail("VERSION_CONFLICT") };
  if (parsed.expectedVersion !== draft.version || parsed.input.payloadHash !== draft.payloadHash) {
    return { error: fail("VERSION_CONFLICT") };
  }
  return { caller, parsed, draft };
}

/** followUps.copy — returns the reviewed text for the clipboard. Never writes to Jira. */
export async function handleFollowUpCopy(context: unknown, payload: unknown, deps: FollowUpDeps): Promise<CopyResult> {
  const requestId = requestIdOf(payload);
  const loaded = await currentFollowUp(context, payload, deps);
  if ("error" in loaded) return withRequest(loaded.error, requestId);
  if (!loaded.draft.body.trim()) return withRequest(fail("INVALID_INPUT"), requestId);
  return { ok: true, data: { draftId: loaded.draft.draftId, version: loaded.draft.version, text: loaded.draft.body } };
}

/** followUps.post — posts the reviewed follow-up as the caller after every executor check. */
export async function handleFollowUpPost(context: unknown, payload: unknown, deps: FollowUpDeps): Promise<ActionResult> {
  const requestId = requestIdOf(payload);
  const loaded = await currentFollowUp(context, payload, deps);
  if ("error" in loaded) return withRequest(loaded.error, requestId);
  const { caller, parsed, draft } = loaded;
  const input = parsed.input ?? { payloadHash: "", confirmed: false };
  const result = await executeAction({
    caller,
    draft: followUpActionDraft(draft),
    confirmation: { ...input, draftVersion: parsed.expectedVersion, idempotencyKey: parsed.idempotencyKey }
  }, deps);
  return withRequest(result, requestId);
}
