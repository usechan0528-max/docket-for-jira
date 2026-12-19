import { createHash } from "node:crypto";
import { effectiveLeader } from "../domain/deployments/types.js";
import type { LeaderMode, LibraryScope } from "../domain/library/types.js";
import { confirmDelivery, decideReport, REPORT_EVENTS, REPORT_SEVERITIES, type ReportDecision, type ReportDestination,
  type ReportEventType, type ReportReason, type ReportRecipients, type ReportSubject } from "../domain/reports.js";
import type { RevisionStore, Scope } from "./storage.js";
import type { StudioReportingStore } from "./studio-reporting.js";

/**
 * Proactive report delivery (P04, P08). One queue per person. Every report is decided under that
 * person's saved settings, held reports are decided again when due, and right before anything is sent
 * the recipient and its access to the evidence are checked once more. The sender, the activity record
 * and the recipient directory are ports: this module never reads Jira, calls a model or posts itself.
 */

const RESOURCE = "studio:report-delivery:v1";
const MINUTE = 60_000;
const MAX_EVENTS = 500;
const MAX_INCIDENTS = 500;
const SEND_CLAIM_MS = 5 * MINUTE;

export interface OutgoingReport {
  /** Idempotency key of the triggering event. The same event is decided once. */
  readonly eventId: string;
  readonly incidentId: string;
  readonly version: number;
  readonly eventType: ReportEventType;
  readonly severity: ReportSubject["severity"];
  readonly sourceRefs: readonly string[];
  /** Original task identity. Kept on every delivery, reminder and escalation. */
  readonly rootTaskId: string;
  readonly taskId: string;
  /** Where the work came from. A personal report never reaches a shared channel. */
  readonly origin: "personal" | "shared";
  /** The scope of the team channel the recipients port would offer. Defaults to the origin. */
  readonly channelScope?: "personal" | "shared";
  readonly summary: string;
}

export interface SentReport {
  readonly deliveryKey: string;
  readonly recipientId: string;
  readonly destination: ReportDestination;
  readonly reason: ReportReason;
  readonly fallback: ReportDecision["fallback"];
  readonly incidentId: string;
  readonly version: number;
  readonly rootTaskId: string;
  readonly taskId: string;
  readonly eventType: ReportEventType;
  readonly severity: ReportSubject["severity"];
  readonly sourceRefs: readonly string[];
  readonly summary: string;
}

export type DeliveryOutcomeKind = "delivered" | "held" | "activity_only" | "suppressed" | "failed";
export interface DeliveryOutcome {
  readonly incidentId: string;
  readonly version: number;
  readonly rootTaskId: string;
  readonly outcome: DeliveryOutcomeKind;
  readonly reason: ReportReason | "send_failed";
  readonly destination: ReportDestination;
  readonly recipientId: string | null;
  readonly deliverAt: number | null;
  readonly fallback: ReportDecision["fallback"];
  readonly matchedConditionId: string | null;
  readonly duplicateEvent?: boolean;
}

export interface ReportDeliveryPorts {
  readonly settings: Pick<StudioReportingStore, "get">;
  /** Recipients as they are now: owner, effective leader, team channel and a live access check. Null when none can be named. */
  readonly recipients: (report: OutgoingReport) => Promise<ReportRecipients | null>;
  /** Delivers one report. Must be idempotent on deliveryKey: a retry after a timeout reuses the key. */
  readonly send: (report: SentReport) => Promise<void>;
  /** Writes the person's activity record for every decision except a replayed event. */
  readonly activity: (entry: DeliveryOutcome & { at: number }) => Promise<void>;
  /** The person's timezone offset at the evaluation instant. */
  readonly offsetMinutes?: (now: number) => number;
}

interface IncidentRecord {
  report: OutgoingReport;
  createdAt: number;
  deliveries: number;
  lastDeliveredAt?: number;
  lastDeliveredVersion?: number;
  escalated: boolean;
  acknowledged: boolean;
  /** When this incident must be decided again. Null when nothing more can happen. */
  dueAt: number | null;
  /** Set while a send is in flight or after one failed, so a retry reuses the same key. */
  sending?: { key: string; since: number };
}
interface DeliveryState {
  incidents: Record<string, IncidentRecord>;
  events: { eventId: string; outcome: DeliveryOutcome }[];
}
const empty = (): DeliveryState => ({ incidents: {}, events: [] });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function deny(): never { throw Error("NOT_AVAILABLE"); }

/**
 * Who leads a deployment for reporting. A paused AI leader is named but unavailable, so its reports
 * fall back as the person chose. A shared team led by people names no single person and has no
 * leader to route to. Nobody is ever promoted here, and routing grants no approval rights.
 */
export function deploymentLeader(dep: { leaderMode: LeaderMode; leaderAgentId: string | null; leaderSuspended?: boolean;
  scope: LibraryScope }, ownerAccountId: string): ReportRecipients["leader"] {
  if (dep.leaderMode === "ai_leader" && dep.leaderAgentId)
    return { id: dep.leaderAgentId, kind: "ai", available: effectiveLeader(dep) === "ai" };
  if (effectiveLeader(dep) === "user" && dep.scope.scopeType === "personal" && dep.scope.ownerAccountId === ownerAccountId)
    return { id: ownerAccountId, kind: "user", available: true };
  return null;
}

function validReport(report: OutgoingReport) {
  const text = (v: unknown, max = 255) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (!text(report.eventId) || !text(report.incidentId) || !text(report.rootTaskId) || !text(report.taskId) ||
      !Number.isSafeInteger(report.version) || report.version < 0 || !REPORT_EVENTS.includes(report.eventType) ||
      !REPORT_SEVERITIES.includes(report.severity) || !Array.isArray(report.sourceRefs) || !report.sourceRefs.length ||
      report.sourceRefs.length > 50 || !report.sourceRefs.every(ref => text(ref)) || !["personal", "shared"].includes(report.origin) ||
      (report.channelScope !== undefined && !["personal", "shared"].includes(report.channelScope)) || !text(report.summary, 4000))
    throw Error("INVALID_EVENT");
}

export class ReportDelivery {
  constructor(private readonly store: RevisionStore, private readonly ports: ReportDeliveryPorts,
    private readonly clock: () => number = Date.now) {}

  private area(scope: LibraryScope, caller?: { accountId: string }): Exclude<Scope, { area: "execution" }> {
    if (scope.scopeType !== "personal" || (caller && caller.accountId !== scope.ownerAccountId)) deny();
    return { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId };
  }

  private async recipients(report: OutgoingReport): Promise<ReportRecipients> {
    const found = await this.ports.recipients(report).catch(() => null);
    const nobody: ReportRecipients = { owner: "", leader: null, channel: null, permitted: () => false };
    if (!found) return nobody;
    // A personal report is never forwarded into a shared channel automatically.
    const channelAllowed = report.origin === "shared" || (report.channelScope ?? report.origin) === "personal";
    return { ...found, channel: channelAllowed ? found.channel ?? null : null,
      permitted: (id, refs) => { try { return found.permitted(id, refs) === true; } catch { return false; } } };
  }

  private subject(record: IncidentRecord): ReportSubject {
    const { report } = record;
    return { incidentId: report.incidentId, version: report.version, eventType: report.eventType, severity: report.severity,
      sourceRefs: [...report.sourceRefs], createdAt: record.createdAt, acknowledged: record.acknowledged,
      deliveries: record.deliveries, lastDeliveredAt: record.lastDeliveredAt, lastDeliveredVersion: record.lastDeliveredVersion,
      escalated: record.escalated };
  }

  /** Decides a new report now. A replayed event returns its first outcome and does nothing else. */
  async submit(scope: LibraryScope, report: OutgoingReport): Promise<DeliveryOutcome> {
    validReport(report);
    const area = this.area(scope);
    const seen = (await this.store.read<DeliveryState>(area, RESOURCE))?.value.events.find(e => e.eventId === report.eventId);
    if (seen) return { ...seen.outcome, duplicateEvent: true };
    const now = this.clock();
    await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => {
      const prior = state.incidents[report.incidentId];
      // An older version never replaces a newer one.
      if (prior && prior.report.version > report.version) return { state, result: undefined };
      const incidents = { ...state.incidents, [report.incidentId]: prior
        ? { ...prior, report: structuredClone(report) as OutgoingReport, dueAt: now, acknowledged: prior.acknowledged && prior.report.version === report.version }
        : { report: structuredClone(report) as OutgoingReport, createdAt: now, deliveries: 0, escalated: false, acknowledged: false, dueAt: now } };
      const ids = Object.keys(incidents);
      // Bounded: the oldest finished incidents are dropped first.
      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_INCIDENTS))) if (incidents[id]!.dueAt === null) delete incidents[id];
      return { state: { ...state, incidents }, result: undefined };
    });
    const outcome = await this.evaluate(scope, area, report.incidentId, now);
    await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => ({ state: { ...state,
      events: [...state.events.filter(e => e.eventId !== report.eventId), { eventId: report.eventId, outcome }].slice(-MAX_EVENTS) },
      result: undefined }));
    return outcome;
  }

  /** Decides every held report that is due. Called by the scheduler at nextDueAt. */
  async reevaluate(scope: LibraryScope, caller?: { accountId: string }): Promise<DeliveryOutcome[]> {
    const area = this.area(scope, caller);
    const now = this.clock();
    const state = (await this.store.read<DeliveryState>(area, RESOURCE))?.value ?? empty();
    const due = Object.entries(state.incidents).filter(([, r]) => r.dueAt !== null && r.dueAt <= now).map(([id]) => id);
    const out: DeliveryOutcome[] = [];
    for (const id of due) out.push(await this.evaluate(scope, area, id, now));
    return out;
  }

  /** The earliest time any held report, reminder or escalation must be decided again. */
  async nextDueAt(scope: LibraryScope, caller?: { accountId: string }): Promise<number | null> {
    const state = (await this.store.read<DeliveryState>(this.area(scope, caller), RESOURCE))?.value ?? empty();
    const times = Object.values(state.incidents).flatMap(r => r.dueAt === null ? [] : [r.dueAt]);
    return times.length ? Math.min(...times) : null;
  }

  /** The person acknowledged or acted on it: nothing more is sent for this incident. */
  async acknowledge(scope: LibraryScope, incidentId: string, caller?: { accountId: string }): Promise<void> {
    await this.store.transition<DeliveryState, void>(this.area(scope, caller), RESOURCE, empty(), state => {
      const record = state.incidents[incidentId] ?? deny();
      return { state: { ...state, incidents: { ...state.incidents, [incidentId]: { ...record, acknowledged: true, dueAt: null } } }, result: undefined };
    });
  }

  private nextCheck(record: IncidentRecord, settings: Awaited<ReturnType<ReportDeliveryPorts["settings"]["get"]>>["settings"]) {
    if (record.acknowledged) return null;
    const times: number[] = [];
    if (record.deliveries > 0 && settings.reminder.enabled && record.deliveries - 1 < settings.reminder.max)
      times.push((record.lastDeliveredAt ?? record.createdAt) + settings.reminder.afterMinutes * MINUTE);
    if (record.deliveries > 0 && settings.escalation.enabled && !record.escalated)
      times.push(record.createdAt + settings.escalation.afterMinutes * MINUTE);
    return times.length ? Math.min(...times) : null;
  }

  private async evaluate(scope: LibraryScope, area: Exclude<Scope, { area: "execution" }>, incidentId: string, now: number): Promise<DeliveryOutcome> {
    const { settings } = await this.ports.settings.get(scope);
    const record = (await this.store.read<DeliveryState>(area, RESOURCE))?.value.incidents[incidentId] ?? deny();
    const { report } = record;
    const clock = { now, offsetMinutes: this.ports.offsetMinutes?.(now) ?? 0 };
    const subject = this.subject(record);
    let decision = decideReport(settings, subject, await this.recipients(report), clock);
    const base = { incidentId, version: report.version, rootTaskId: report.rootTaskId };
    const view = (outcome: DeliveryOutcomeKind, d: ReportDecision, reason: DeliveryOutcome["reason"] = d.reason): DeliveryOutcome => ({
      ...base, outcome, reason, destination: d.destination, recipientId: d.recipientId,
      deliverAt: outcome === "held" ? d.deliverAt : null, fallback: d.fallback, matchedConditionId: d.matchedConditionId });
    const commit = async (outcome: DeliveryOutcome, change: (r: IncidentRecord) => IncidentRecord) => {
      await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => {
        const current = state.incidents[incidentId];
        // A newer version arrived meanwhile: it is decided on its own and this result is not applied.
        if (!current || current.report.version !== report.version) return { state, result: undefined };
        return { state: { ...state, incidents: { ...state.incidents, [incidentId]: change(current) } }, result: undefined };
      });
      if (decisionWritesActivity(outcome)) await this.ports.activity({ ...outcome, at: now }).catch(() => undefined);
      return outcome;
    };

    if (decision.action !== "deliver") {
      const kind: DeliveryOutcomeKind = decision.action === "hold" ? "held" : decision.action === "activity_only" ? "activity_only" : "suppressed";
      const outcome = view(kind, decision);
      return commit(outcome, r => ({ ...r, sending: undefined,
        dueAt: kind === "held" ? decision.deliverAt : this.nextCheck(r, settings) }));
    }

    // Claim the send. A claim younger than SEND_CLAIM_MS belongs to another evaluation.
    const key = record.sending?.key ?? hash([area, incidentId, report.version, record.deliveries + 1, decision.reason]);
    let claimed = false;
    await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => {
      const current = state.incidents[incidentId];
      if (!current || current.report.version !== report.version || current.deliveries !== record.deliveries ||
          (current.sending && current.sending.key !== key && now - current.sending.since < SEND_CLAIM_MS)) return { state, result: undefined };
      claimed = true;
      return { state: { ...state, incidents: { ...state.incidents, [incidentId]: { ...current, sending: { key, since: now } } } }, result: undefined };
    });
    if (!claimed) return view("held", { ...decision, deliverAt: now }, "duplicate");

    // Right before sending: the same recipient must still be the one decided on and still have access.
    const fresh = await this.recipients(report);
    if (!confirmDelivery(decision, subject, fresh)) {
      decision = decideReport(settings, subject, fresh, clock);
      if (decision.action !== "deliver" || !confirmDelivery(decision, subject, fresh)) {
        const kind: DeliveryOutcomeKind = decision.action === "hold" ? "held" : decision.action === "activity_only" ? "activity_only" : "suppressed";
        return commit(view(kind, decision), r => ({ ...r, sending: undefined, dueAt: kind === "held" ? decision.deliverAt : this.nextCheck(r, settings) }));
      }
    }
    const sent: SentReport = { deliveryKey: key, recipientId: decision.recipientId!, destination: decision.destination,
      reason: decision.reason, fallback: decision.fallback, incidentId, version: report.version, rootTaskId: report.rootTaskId,
      taskId: report.taskId, eventType: report.eventType, severity: report.severity, sourceRefs: [...report.sourceRefs], summary: report.summary };
    try {
      await this.ports.send(sent);
    } catch {
      // Unknown whether it arrived. The retry reuses the key so the sender can drop a duplicate.
      return commit(view("failed", decision, "send_failed"), r => ({ ...r, sending: { key, since: now - SEND_CLAIM_MS }, dueAt: now }));
    }
    const delivered = view("delivered", decision);
    return commit(delivered, r => {
      const next: IncidentRecord = { ...r, sending: undefined, deliveries: r.deliveries + 1, lastDeliveredAt: now,
        lastDeliveredVersion: report.version, escalated: r.escalated || decision.reason === "escalated" };
      return { ...next, dueAt: this.nextCheck(next, settings) };
    });
  }
}

function decisionWritesActivity(outcome: DeliveryOutcome) {
  // Only a report nobody may read leaves no record: the record itself would reveal it.
  return !(outcome.outcome === "suppressed" && outcome.reason === "no_permitted_recipient");
}
