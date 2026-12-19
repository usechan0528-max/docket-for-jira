import { z } from "zod";
import { parseIdentity } from "../../domain/access.js";

/**
 * Shared conventions for Track B resolver hosts.
 *
 * - Identity (installation, account, cloud) and the project come only from the Forge
 *   invocation context, never from the Bridge payload.
 * - Every host returns HostResult and never throws to the Bridge.
 * - Missing and forbidden are indistinguishable (NOT_AVAILABLE) and carry no counts.
 */
export type HostCode =
  | "INVALID_INPUT" | "NOT_AVAILABLE" | "VERSION_CONFLICT" | "IDEMPOTENCY_CONFLICT"
  | "BUDGET_HELD" | "DISABLED" | "STOPPED" | "CONFIRMATION_REQUIRED" | "APPROVAL_REQUIRED"
  | "STALE_DRAFT" | "DUPLICATE" | "RESULT_UNKNOWN" | "WRITE_FAILED";
export type HostResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: HostCode; retryable: boolean; safeMessage: string };

const messages: Record<HostCode, string> = {
  INVALID_INPUT: "Check the submitted fields.",
  NOT_AVAILABLE: "This item is unavailable.",
  VERSION_CONFLICT: "Refresh and try again.",
  IDEMPOTENCY_CONFLICT: "This request was already submitted with different content.",
  BUDGET_HELD: "Usage limit reached. The work is held.",
  DISABLED: "This action is turned off.",
  STOPPED: "Docket is stopped for this scope.",
  CONFIRMATION_REQUIRED: "Review the latest draft and confirm again.",
  APPROVAL_REQUIRED: "This action needs approval first.",
  STALE_DRAFT: "The Jira source changed. Review the new draft.",
  DUPLICATE: "This action already ran.",
  RESULT_UNKNOWN: "The result is not confirmed yet. Docket will reconcile it before retrying.",
  WRITE_FAILED: "Jira refused the change and nothing was applied. Review the draft before confirming again."
};
const retryable = new Set<HostCode>(["VERSION_CONFLICT", "RESULT_UNKNOWN", "STALE_DRAFT", "CONFIRMATION_REQUIRED"]);

export const ok = <T>(data: T): HostResult<T> => ({ ok: true, data });
export function fail(code: HostCode = "NOT_AVAILABLE"): HostResult<never> {
  return { ok: false, code, retryable: retryable.has(code), safeMessage: messages[code] };
}

/** Map thrown domain errors to host codes without leaking messages. */
export function failFrom(cause: unknown): HostResult<never> {
  const code = cause instanceof Error ? cause.message : "";
  if (code in messages) return fail(code as HostCode);
  if (code === "UNIQUE constraint failed: docket_state.record_key" ||
      (cause instanceof Error && "code" in cause && (cause as { code?: unknown }).code === "ER_DUP_ENTRY"))
    return fail("VERSION_CONFLICT");
  return fail();
}

export interface Caller {
  installationId: string;
  accountId: string;
  cloudId: string;
  /** Present only when the module context is a project (project page, settings, issue panel). */
  projectId?: string;
  issueId?: string;
  moduleKey: string;
}

const projectId = z.string().regex(/^[1-9]\d{0,254}$/);
const extension = z.object({
  extension: z.object({
    project: z.object({ id: projectId }).optional(),
    issue: z.object({ id: projectId }).optional()
  }).optional()
});

/** Server-derived caller. Returns null when the context is not a trusted Forge identity. */
export function callerFrom(context: unknown, moduleKey: string): Caller | null {
  const identity = parseIdentity(context);
  if (!identity) return null;
  const parsed = extension.safeParse(context);
  if (!parsed.success) return null;
  const ext = parsed.data.extension;
  return {
    ...identity, moduleKey,
    ...(ext?.project ? { projectId: ext.project.id } : {}),
    ...(ext?.issue ? { issueId: ext.issue.id } : {})
  };
}

/** Fresh Jira permissions for the current user. Implementations must not cache across calls. */
export interface PermissionPort {
  project(accountId: string, projectId: string): Promise<{ browse: boolean; admin: boolean } | null>;
  issue(accountId: string, issueId: string): Promise<{ projectId: string; issueKey: string; statusName?: string; browse: boolean } | null>;
}

/** Discriminated command parsing shared by hosts. */
export function command<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> | null {
  const parsed = schema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export const ids = {
  id: z.string().trim().min(1).max(128),
  key: z.string().trim().min(8).max(128),
  version: z.number().int().nonnegative()
};

/** Run a host body, converting all failures to safe results. */
export async function guarded<T>(work: () => Promise<HostResult<T>>): Promise<HostResult<T>> {
  try { return await work(); } catch (cause) { return failFrom(cause); }
}

/**
 * Release gate for features that must stay off until the first read-only integration passes
 * (Guardian comparisons and real Jira writes). Only Track A may flip these, in index.ts,
 * after B records M01–M10 / T01–T08 on a real site.
 */
export interface ReleaseGates {
  guardian: boolean;
  jiraWrites: boolean;
}
export const FIRST_INTEGRATION_GATES: Readonly<ReleaseGates> = Object.freeze({ guardian: false, jiraWrites: false });
