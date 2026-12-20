import type { PersonalScope } from "./ports.js";
import type { CallerContext, ErrorCode, Failure, Result } from "./types.js";

const MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "Check the highlighted fields and try again.",
  NOT_AVAILABLE: "This item is unavailable.",
  VERSION_CONFLICT: "This item changed. Reload it and try again.",
  WRITE_UNKNOWN: "We could not confirm the change. Reload before trying again."
};

export function fail(code: ErrorCode, requestId: unknown, safeMessage?: string): Failure {
  return {
    ok: false,
    code,
    requestId: typeof requestId === "string" ? requestId : "",
    retryable: false,
    safeMessage: code === "INVALID_INPUT" && safeMessage ? safeMessage : MESSAGES[code]
  };
}

export function success<T>(requestId: string, data: T): Result<T> {
  return { ok: true, requestId, data };
}

function nonEmpty(value: unknown, max = 255): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

/** Personal scope from the server-derived caller. Missing identity means NOT_AVAILABLE. */
export function personalScope(ctx: CallerContext | null | undefined): PersonalScope | null {
  if (!ctx || !nonEmpty(ctx.installationId) || !nonEmpty(ctx.accountId)) return null;
  return { installationId: ctx.installationId, area: "personal", ownerId: ctx.accountId };
}

export interface Envelope {
  requestId: string;
  idempotencyKey: string;
  expectedVersion?: number;
  input: Record<string, unknown>;
}

export function parseEnvelope(payload: unknown, requireVersion: boolean): Envelope | string {
  if (typeof payload !== "object" || payload === null) return "A request body is required.";
  const p = payload as Record<string, unknown>;
  if (!nonEmpty(p.requestId, 200)) return "A request ID is required.";
  if (!nonEmpty(p.idempotencyKey, 200)) return "An idempotency key is required.";
  if (p.expectedVersion !== undefined &&
    (typeof p.expectedVersion !== "number" || !Number.isInteger(p.expectedVersion) || p.expectedVersion < 0)) {
    return "The expected version is invalid.";
  }
  if (requireVersion && p.expectedVersion === undefined) return "The expected version is required.";
  if (typeof p.input !== "object" || p.input === null || Array.isArray(p.input)) return "Input is required.";
  const envelope: Envelope = { requestId: p.requestId, idempotencyKey: p.idempotencyKey, input: p.input as Record<string, unknown> };
  if (typeof p.expectedVersion === "number") envelope.expectedVersion = p.expectedVersion;
  return envelope;
}

/** Maps store errors to the documented codes. Unknown write outcomes are never retried blindly. */
export function storeFailure(error: unknown, requestId: string): Failure {
  const message = error instanceof Error ? error.message : "";
  if (message === "VERSION_CONFLICT") return fail("VERSION_CONFLICT", requestId);
  if (message === "IDEMPOTENCY_CONFLICT") return fail("INVALID_INPUT", requestId, "This request key was already used with different input.");
  return fail("WRITE_UNKNOWN", requestId);
}
