import { fail } from "./errors.js";
import { contentHash, sha256Hex } from "./hash.js";
import { checkPayload, targetOf } from "./payload.js";
import type {
  ActionDeps, ActionDraft, ActionResult, CallerContext, Confirmation, DispatchRecord, IdempotencyRecord,
  JiraUserClient, TargetRef, WriteResult
} from "./types.js";

/** A "sending" record older than this is treated as an unknown result (the worker died mid-write). */
export const SENDING_TIMEOUT_MS = 120_000;

export function dispatchKey(installationId: string, actionId: string, draftVersion: number): string {
  // A task can become only one Jira issue. Keep the reviewed version on
  // the claim, but serialize all conversion versions on the same CAS row.
  if (actionId.startsWith("convert:")) return `dispatch|${installationId}|${actionId}|conversion`;
  return `dispatch|${installationId}|${actionId}|v${draftVersion}`;
}

function idempotencyKeyFor(caller: CallerContext, key: string): string {
  return `idem|${caller.installationId}|${caller.accountId}|${key}`;
}

function dispatchIdFor(record: { installationId: string; actionId: string; draftVersion: number }, attempt: number) {
  return "dsp-" + sha256Hex(JSON.stringify([record.installationId, record.actionId, record.draftVersion, attempt])).slice(0, 32);
}

const isDispatch = (record: DispatchRecord | IdempotencyRecord): record is DispatchRecord => "dispatchId" in record;

function succeeded(record: DispatchRecord, replayed: boolean): ActionResult {
  return {
    ok: true,
    data: {
      actionId: record.actionId, status: "succeeded", resultId: record.resultId ?? "",
      ...(record.resultKey ? { resultKey: record.resultKey } : {}), dispatchId: record.dispatchId, replayed
    }
  };
}

function effectiveStatus(record: DispatchRecord, now: string): DispatchRecord["status"] {
  if (record.status === "sending" && Date.parse(now) - Date.parse(record.updatedAt) > SENDING_TIMEOUT_MS) return "unknown";
  return record.status;
}

function sameTarget(a: TargetRef, b: TargetRef): boolean {
  return a.type === "issue" && b.type === "issue" ? a.issueId === b.issueId
    : a.type === "project" && b.type === "project" ? a.projectId === b.projectId : false;
}

function validCaller(caller: CallerContext): boolean {
  return typeof caller?.accountId === "string" && caller.accountId.trim() !== ""
    && typeof caller.installationId === "string" && caller.installationId.trim() !== "";
}

/**
 * Executes one confirmed Jira change as the confirming user (P05, P13, P16, P17).
 *
 * Order: caller → payload → ownership → confirmation/version/hash → idempotency → policy →
 * single-flight claim → approval → latest target → permission → stop/limits → write.
 * At most one write is sent per (action, draft version) unless Jira explicitly refused the
 * previous attempt. An unknown result is never resent; only reconcileAction may resolve it.
 */
export async function executeAction(
  input: { caller: CallerContext; draft: ActionDraft; confirmation: Confirmation },
  deps: ActionDeps
): Promise<ActionResult> {
  const { caller, draft, confirmation } = input;
  if (!validCaller(caller)) return fail("USER_CONTEXT_REQUIRED");
  if (caller.actor !== "user") return fail("NOT_PERMITTED");

  const checked = checkPayload(draft?.payload);
  if (!checked.ok) return fail(checked.code);
  const payload = checked.payload;
  const target = targetOf(payload);

  if (draft.installationId !== caller.installationId || draft.ownerAccountId !== caller.accountId) {
    return fail("NOT_AVAILABLE");
  }
  if (confirmation?.confirmed !== true) return fail("CONFIRMATION_REQUIRED");
  if (typeof confirmation.idempotencyKey !== "string" || !confirmation.idempotencyKey.trim()) return fail("INVALID_INPUT");
  if (confirmation.draftVersion !== draft.draftVersion) return fail("VERSION_CONFLICT");
  const payloadHash = contentHash(payload);
  if (payloadHash !== draft.payloadHash || confirmation.payloadHash !== payloadHash) return fail("VERSION_CONFLICT");
  if (payload.kind !== "create_issue" && typeof draft.sourceVersion !== "string") return fail("INVALID_INPUT");

  const { store, clock } = deps;
  const key = dispatchKey(caller.installationId, draft.actionId, draft.draftVersion);

  // Same idempotency key + same body → report the earlier outcome; different body → refuse.
  const idemKey = idempotencyKeyFor(caller, confirmation.idempotencyKey);
  const requestHash = contentHash([draft.actionId, draft.draftVersion, payloadHash]);
  const idem = await store.read(idemKey);
  if (idem) {
    const existing = idem.record as IdempotencyRecord;
    if (existing.requestHash !== requestHash || existing.dispatchKey !== key) return fail("IDEMPOTENCY_CONFLICT");
  } else if (!await store.write(idemKey, 0, { requestHash, dispatchKey: key })) {
    const raced = await store.read(idemKey);
    const existing = raced?.record as IdempotencyRecord | undefined;
    if (!existing || existing.requestHash !== requestHash || existing.dispatchKey !== key) return fail("IDEMPOTENCY_CONFLICT");
  }

  const client = deps.jira.asUser({ installationId: caller.installationId, accountId: caller.accountId });
  if (!client) return fail("USER_CONTEXT_REQUIRED");

  // Existing dispatch for this action and draft version.
  const current = await store.read(key);
  const existing = current && isDispatch(current.record) ? current.record : null;
  if (existing) {
    if (existing.accountId !== caller.accountId || existing.actionId !== draft.actionId ||
        existing.installationId !== caller.installationId) return fail("NOT_AVAILABLE");
    const decided = await replay(existing, confirmation.idempotencyKey, client, clock.now());
    if (decided) return decided;
  }

  const pilot = deps.commentPilot;
  const pilotCurrent = async () => {
    if (!pilot || payload.kind !== "comment" || client.accountId !== caller.accountId ||
        pilot.installationId !== caller.installationId || pilot.accountId !== caller.accountId ||
        !pilot.projectId?.trim() || pilot.issueId !== payload.issueId || pilot.actionId !== draft.actionId ||
        pilot.draftVersion !== draft.draftVersion || pilot.payloadHash !== payloadHash ||
        !Number.isSafeInteger(pilot.expiresAt)) return false;
    try {
      return await pilot.currentProject(payload.issueId) === pilot.projectId &&
        Date.parse(clock.now()) < pilot.expiresAt;
    } catch { return false; }
  };
  if (pilot !== undefined && !await pilotCurrent()) return fail("NOT_PERMITTED");
  const mode = await deps.policy.decide({
    installationId: caller.installationId, accountId: caller.accountId, kind: payload.kind, target, actionId: draft.actionId
  });
  if (pilot !== undefined && mode !== "require_approval") return fail("NOT_PERMITTED");
  if (mode === "disabled") return fail("NOT_PERMITTED");
  if (mode === "copy_only") return fail("COPY_ONLY");
  if (mode !== "automatic" && mode !== "require_approval") return fail("NOT_PERMITTED");

  // Single-flight claim: only one caller moves this (action, draft version) to "sending".
  const attempt = existing ? existing.attempt + 1 : 1;
  const claim: DispatchRecord = {
    key, installationId: caller.installationId, accountId: caller.accountId, actionId: draft.actionId,
    draftVersion: draft.draftVersion, kind: payload.kind, target, payloadHash, payload, attempt,
    dispatchId: dispatchIdFor({ installationId: caller.installationId, actionId: draft.actionId, draftVersion: draft.draftVersion }, attempt),
    idempotencyKey: confirmation.idempotencyKey, status: "sending", updatedAt: clock.now()
  };
  let version = current?.version ?? 0;
  if (!await store.write(key, version, claim)) {
    const raced = await store.read(key);
    const other = raced && isDispatch(raced.record) ? raced.record : null;
    if (other) {
      if (other.accountId !== caller.accountId || other.actionId !== draft.actionId ||
        other.installationId !== caller.installationId) return fail("NOT_AVAILABLE");
      const decided = await replay(other, confirmation.idempotencyKey, client, clock.now());
      if (decided) return decided;
    }
    return fail("IN_PROGRESS");
  }
  version += 1;

  const block = async (code: Parameters<typeof fail>[0]) => {
    await store.write(key, version, { ...claim, status: "blocked", failure: code, updatedAt: clock.now() });
    return fail(code);
  };

  async function draftCurrent() {
    try { return !deps.draftCurrent || await deps.draftCurrent(); }
    catch { return false; }
  }
  if (!await draftCurrent()) return block("VERSION_CONFLICT");
  const verify = () => deps.approvals.verify({
    installationId: caller.installationId, accountId: caller.accountId, actionId: draft.actionId, kind: payload.kind,
    target, draftVersion: draft.draftVersion, payloadHash, at: clock.now()
  });
  // No Jira write has started. A failed prerequisite must not leave a sending claim.
  try {
    const approval = mode === "require_approval" ? await verify() : undefined;
    if (mode === "require_approval" && (approval?.valid !== true ||
        (pilot !== undefined && !approval.approvalId?.trim()))) return block("APPROVAL_REQUIRED");

    const latest = await client.readTarget(target);
    if (!latest) return block("NOT_AVAILABLE");
    if (payload.kind === "create_issue") {
      if (!latest.issueTypes?.includes(payload.issueTypeId)) return block("VERSION_CONFLICT");
    } else if (latest.version !== draft.sourceVersion) {
      return block("VERSION_CONFLICT");
    }
    if (payload.kind === "transition" && !latest.transitions?.includes(payload.transitionId)) return block("VERSION_CONFLICT");

    if (await client.hasPermission(payload.kind, target) !== true) return block("NOT_PERMITTED");

    const admitted = await deps.safety.admit({
      installationId: caller.installationId, accountId: caller.accountId, actionId: draft.actionId, kind: payload.kind,
      target, at: clock.now(), dispatchId: claim.dispatchId
    });
    if (!admitted.ok) return block(admitted.code);

    // Admission can wait on a shared volume reservation. Revalidate the same claim before sending.
    if (pilot !== undefined || (approval?.valid && approval.approvalId && payload.kind!=="create_issue")) {
      const current = await verify();
      if (!approval?.valid || current?.valid !== true || current.approvalId !== approval.approvalId)
        return block("APPROVAL_REQUIRED");
      if ((await client.readTarget(target))?.version !== draft.sourceVersion) return block("VERSION_CONFLICT");
      if (await client.hasPermission(payload.kind,target) !== true || (pilot !== undefined && !await pilotCurrent()))
        return block("NOT_PERMITTED");
    }
  } catch { return block("NOT_AVAILABLE"); }

  if (!await draftCurrent()) return block("VERSION_CONFLICT");
  let result: WriteResult;
  try {
    result = await client.write(payload, { dispatchId: claim.dispatchId });
  } catch {
    result = { status: "unknown" };
  }
  if (!result || typeof result !== "object" || !["succeeded", "failed", "unknown"].includes(result.status)) {
    result = { status: "unknown" };
  }

  const at = clock.now();
  if (result.status === "succeeded") {
    const done: DispatchRecord = {
      ...claim, status: "succeeded", resultId: result.resultId,
      ...(result.resultKey ? { resultKey: result.resultKey } : {}), updatedAt: at
    };
    await store.write(key, version, done);
    return succeeded(done, false);
  }
  if (result.status === "failed") {
    await store.write(key, version, { ...claim, status: "failed", failure: result.code, updatedAt: at });
    return fail("WRITE_FAILED");
  }
  await store.write(key, version, { ...claim, status: "unknown", updatedAt: at });
  return fail("WRITE_UNKNOWN");
}

/**
 * Decides from an existing dispatch whether to report it instead of writing.
 * Returns null when a new attempt is allowed (explicit failure with a new confirmation, or held before sending).
 */
async function replay(record: DispatchRecord, idempotencyKey: string, client: JiraUserClient, now: string) {
  const status = effectiveStatus(record, now);
  if (status === "succeeded") {
    // The earlier result is returned only while the user can still see the target.
    if (!await client.readTarget(record.target)) return fail("NOT_AVAILABLE");
    return succeeded(record, true);
  }
  if (status === "sending") return fail("IN_PROGRESS");
  if (status === "unknown") return fail("WRITE_UNKNOWN");
  if (status === "failed" && record.idempotencyKey === idempotencyKey) return fail("WRITE_FAILED");
  return null;
}

/**
 * Resolves an unknown result by reading Jira for the dispatch marker. Never writes to Jira.
 * Not found keeps the result unknown: the user may copy the reviewed text but not resend.
 */
export async function reconcileAction(
  input: { caller: CallerContext; actionId: string; draftVersion: number },
  deps: ActionDeps
): Promise<ActionResult> {
  const { caller } = input;
  if (!validCaller(caller)) return fail("USER_CONTEXT_REQUIRED");
  if (caller.actor !== "user") return fail("NOT_PERMITTED");
  const key = dispatchKey(caller.installationId, input.actionId, input.draftVersion);
  const row = await deps.store.read(key);
  const record = row && isDispatch(row.record) ? row.record : null;
  if (!row || !record || record.accountId !== caller.accountId || record.installationId !== caller.installationId) {
    return fail("NOT_AVAILABLE");
  }
  const client = deps.jira.asUser({ installationId: caller.installationId, accountId: caller.accountId });
  if (!client) return fail("USER_CONTEXT_REQUIRED");

  const status = effectiveStatus(record, deps.clock.now());
  if (status === "succeeded") {
    if (!await client.readTarget(record.target)) return fail("NOT_AVAILABLE");
    return succeeded(record, true);
  }
  if (status === "failed") return fail("WRITE_FAILED");
  if (status === "blocked") return fail("NOT_AVAILABLE", "Nothing was sent for this change.");
  if (status === "sending") return fail("IN_PROGRESS");

  if (record.actionId !== input.actionId || !await client.readTarget(record.target) ||
      await client.hasPermission(record.kind, record.target) !== true) return fail("NOT_AVAILABLE");
  const found = await client.findDispatch(record.target, record.dispatchId);
  if (!found) return fail("NOT_AVAILABLE");
  if (!found.found) {
    return fail("WRITE_UNKNOWN",
      "Jira doesn't show this change yet. Don't send it again; copy the reviewed text or check again later.");
  }
  const done: DispatchRecord = {
    ...record, status: "succeeded", resultId: found.resultId,
    ...(found.resultKey ? { resultKey: found.resultKey } : {}), updatedAt: deps.clock.now()
  };
  if (!await deps.store.write(key, row.version, done)) {
    const again = await deps.store.read(key);
    const latest = again && isDispatch(again.record) ? again.record : null;
    if (latest?.status === "succeeded") return succeeded(latest, true);
    return fail("IN_PROGRESS");
  }
  return succeeded(done, true);
}

/** Checks a target reference for tests and adapters. */
export function isSameTarget(a: TargetRef, b: TargetRef): boolean {
  return sameTarget(a, b);
}
