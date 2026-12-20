import { createHash } from "node:crypto";
import { z } from "zod";
import type { DeliveryOutcome, OutgoingReport } from "./studio-report-delivery.js";
import { requestReport, type DeploymentRoute } from "./studio-report-runtime.js";

/**
 * The typed entry for producers outside the report runtime (approvals, request tracking, analysis).
 * A producer states what happened, to which issues, and whose report it is. It never chooses a
 * recipient, a channel or a route beyond the owner's own team: recipients and evidence access are
 * decided here and checked again by the runtime on every later decision and right before sending.
 *
 * It grants nothing. Submitting an event starts no run, spends no budget, approves nothing and
 * posts nothing outside the app.
 */

export interface ReportOwner { readonly installationId: string; readonly accountId: string }

interface EventBase {
  readonly installationId: string;
  /**
   * The one person this report belongs to, as the producer's own record names them (the requester of an
   * approval, the person tracking a request). Null when that is not established. Never derive it from
   * project membership, an assignee guess or a shared analysis: an ownerless event is held, not routed.
   */
  readonly owner: ReportOwner | null;
  /** Monotonic per subject. A higher version replaces a lower one; a lower one arriving late changes nothing. */
  readonly version: number;
  /** Jira issues the owner must be able to read now for the report to be shown. At least one. */
  readonly issueKeys: readonly string[];
  /** Shown to the owner only after the access check. Plain text, at most 4000 characters. */
  readonly summary: string;
  readonly rootTaskId?: string;
  /** Execution stop epoch when the event was raised. A later stop ends the report. */
  readonly stopEpoch?: number;
  /** The owner's own personal team, when its leader should be considered. A shared team is refused. */
  readonly deployment?: DeploymentRoute;
}

export type ApprovalReportEvent = EventBase & { readonly type: "approval_needed" | "approval_withdrawn"; readonly approvalId: string };
/** Exactly one issue: the one the tracked request lives on. */
export type RequestReportEvent = EventBase & { readonly type: "waiting_overdue" | "reply_received"; readonly requestId: string };
export type AnalysisReportEvent = EventBase & { readonly type: "analysis_failed"; readonly analysisId: string };
export type ReportEventInput = ApprovalReportEvent | RequestReportEvent | AnalysisReportEvent;

export type ReportSubmission =
  /** Registered with the owner's queue. `outcome.outcome` may still be "held" (quiet hours, access unknown): the runtime retries it. */
  | { readonly status: "submitted"; readonly outcome: DeliveryOutcome }
  /** Nothing was stored. The producer keeps the event and submits it again, unchanged, once the owner is established. */
  | { readonly status: "held"; readonly reason: "owner_unknown" }
  /** Nothing was stored and a retry of the same input will be refused again. */
  | { readonly status: "rejected"; readonly reason: "invalid_event" | "scope_mismatch" };

export interface ReportEventSink { submit(event: ReportEventInput): Promise<ReportSubmission> }

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:.#/-]{0,199}$/);
const account = z.string().trim().min(1).max(255);
const base = {
  installationId: account,
  owner: z.strictObject({ installationId: account, accountId: account }),
  version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  issueKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,31}-[1-9]\d{0,9}$/)).min(1).max(20)
    .refine(keys => new Set(keys).size === keys.length),
  summary: z.string().trim().min(1).max(4000),
  rootTaskId: id.optional(),
  stopEpoch: z.number().int().min(0).optional(),
  deployment: z.strictObject({ kind: z.literal("deployment"), deploymentId: id, scope: z.union([
    z.strictObject({ scopeType: z.literal("personal"), ownerAccountId: account, installationId: account }),
    z.strictObject({ scopeType: z.literal("shared"), projectId: z.string().regex(/^[1-9]\d{0,254}$/), installationId: account })
  ]) }).optional()
};
// Strict: a producer cannot pass references, a route, an origin or a recipient of its own.
const schema = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.enum(["approval_needed", "approval_withdrawn"]), approvalId: id }),
  z.strictObject({ ...base, type: z.enum(["waiting_overdue", "reply_received"]), requestId: id,
    issueKeys: base.issueKeys.max(1) }),
  z.strictObject({ ...base, type: z.literal("analysis_failed"), analysisId: id })
]);
type Valid = z.infer<typeof schema>;

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const SEVERITY = { approval_needed: "High", approval_withdrawn: "Normal", analysis_failed: "High" } as const;

/** No owner, or one without an account. Any other malformed owner is an invalid event, not a pending one. */
function ownerMissing(owner: unknown): boolean {
  if (owner === null || owner === undefined) return true;
  const accountId = typeof owner === "object" ? (owner as { accountId?: unknown }).accountId : owner;
  return accountId === null || accountId === undefined || (typeof accountId === "string" && !accountId.trim());
}

function build(event: Valid): OutgoingReport {
  const extras = { ...(event.rootTaskId ? { rootTaskId: event.rootTaskId } : {}), ...(event.deployment ? { deployment: event.deployment } : {}) };
  let report: OutgoingReport;
  if ("requestId" in event) {
    report = requestReport({ requestId: event.requestId, issueKey: event.issueKeys[0]!, change: event.type, version: event.version,
      summary: event.summary.trim(), ...extras });
  } else {
    const kind = "analysisId" in event ? "analysis:" : "approval:";
    const subject = kind + ("analysisId" in event ? event.analysisId : event.approvalId);
    report = {
      eventId: kind + hash([subject, event.type, event.version]), incidentId: subject, version: event.version,
      eventType: event.type, severity: SEVERITY[event.type], sourceRefs: event.issueKeys.map(key => "issue:" + key),
      rootTaskId: event.rootTaskId ?? subject, taskId: subject, origin: "personal", summary: event.summary.trim(),
      ...(event.deployment ? { deploymentId: event.deployment.deploymentId, route: event.deployment } : { route: { kind: "owner" } })
    };
  }
  return event.stopEpoch === undefined ? report : { ...report, stopEpoch: event.stopEpoch };
}

type Checked = { readonly ok: true; readonly event: Valid } | { readonly ok: false; readonly result: Exclude<ReportSubmission, { status: "submitted" }> };

function check(input: unknown): Checked {
  const raw = input as { owner?: unknown } | null;
  if (!raw || typeof raw !== "object") return { ok: false, result: { status: "rejected", reason: "invalid_event" } };
  // An unknown owner is not a malformed event: it is held for the producer to resubmit.
  if (ownerMissing(raw.owner)) return { ok: false, result: { status: "held", reason: "owner_unknown" } };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, result: { status: "rejected", reason: "invalid_event" } };
  const event = parsed.data;
  const scope = event.deployment?.scope;
  // A personal report is routed only within its owner's installation and the owner's own personal team.
  if (event.owner.installationId !== event.installationId || (scope && (scope.installationId !== event.installationId ||
      scope.scopeType !== "personal" || scope.ownerAccountId !== event.owner.accountId)))
    return { ok: false, result: { status: "rejected", reason: "scope_mismatch" } };
  return { ok: true, event };
}

/** The report an event becomes, or null when the event would be held or rejected. Pure; for producers' own tests. */
export function toOutgoingReport(event: ReportEventInput): OutgoingReport | null {
  const checked = check(event);
  return checked.ok ? build(checked.event) : null;
}

/** Wire with the shared runtime: `reportEventSink(reportRuntime)`. */
export function reportEventSink(runtime: { emit(owner: ReportOwner, report: OutgoingReport): Promise<DeliveryOutcome> }): ReportEventSink {
  return {
    async submit(event) {
      const checked = check(event);
      if (!checked.ok) return checked.result;
      const { installationId, accountId } = checked.event.owner;
      return { status: "submitted", outcome: await runtime.emit({ installationId, accountId }, build(checked.event)) };
    }
  };
}
