import { createHash, randomUUID } from "node:crypto";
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
/** How long a report waits while access or a send outcome cannot be established, before it is retried. */
export const REPORT_RETRY_MS = 5 * MINUTE;
/** A report whose recipients stay unknown this long is dropped rather than delivered late. */
const UNKNOWN_LIMIT_MS = 24 * 60 * MINUTE;

/** Thrown by the recipients port when access cannot be established right now. The report is held, never sent. */
export const ACCESS_UNKNOWN = "ACCESS_UNKNOWN";

/** Opaque routing context kept with a report so it can be routed again later. Interpreted by the recipients port. */
export type ReportRoute = Readonly<Record<string, unknown>>;

export interface OutgoingReport {
  readonly requestedByOwner?: true;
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
  /** Deployment and agent that produced it, when known. Used to resolve the reporting line and record delivery. */
  readonly deploymentId?: string;
  readonly agentId?: string;
  /** Execution stop epoch when the event was raised. A later stop ends the report. */
  readonly stopEpoch?: number;
  /** Where to look the recipients up again (room, deployment or owner only). */
  readonly route?: ReportRoute;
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
  readonly deploymentId?: string;
  readonly agentId?: string;
}

export type DeliveryOutcomeKind = "delivered" | "held" | "activity_only" | "suppressed" | "failed";
export type DeliveryReason = ReportReason | "send_failed" | "root_stopped" | "access_unknown" | "unknown_outcome";
export interface DeliveryOutcome {
  readonly incidentId: string;
  readonly version: number;
  readonly rootTaskId: string;
  readonly taskId: string;
  readonly eventType: ReportEventType;
  readonly outcome: DeliveryOutcomeKind;
  readonly reason: DeliveryReason;
  readonly destination: ReportDestination;
  readonly recipientId: string | null;
  readonly deliverAt: number | null;
  readonly fallback: ReportDecision["fallback"];
  readonly matchedConditionId: string | null;
  /** Set on a delivery, so the activity record and the sent message can be matched. */
  readonly deliveryKey?: string;
  readonly duplicateEvent?: boolean;
}

export interface ReportDeliveryPorts {
  readonly settings: Pick<StudioReportingStore, "get">;
  /**
   * Recipients as they are now: owner, effective leader, team channel and a live access check. Null when
   * none can be named. Throw ACCESS_UNKNOWN when access cannot be checked right now: the report is held.
   */
  readonly recipients: (report: OutgoingReport) => Promise<ReportRecipients | null>;
  /**
   * Delivers one report. Must be idempotent on deliveryKey: a retry after a timeout reuses the key. `source` is
   * the report as it was submitted, so the receiving side can keep what a later access check needs (its route).
   */
  readonly send: (report: SentReport, source: OutgoingReport) => Promise<void>;
  /** Writes the person's activity record for every decision except a replayed event. */
  readonly activity: (entry: DeliveryOutcome & { at: number }) => Promise<void>;
  /** The person's timezone offset at the evaluation instant. */
  readonly offsetMinutes?: (now: number) => number;
  /** False once the root execution was stopped (or its stop epoch moved on). Checked on every decision and before sending. */
  readonly active?: (report: OutgoingReport) => Promise<boolean | "paused">;
  /** Whether an earlier attempt under this key arrived. Asked before any retry. */
  readonly reconcile?: (deliveryKey: string, report: OutgoingReport) => Promise<"delivered" | "absent" | "unknown">;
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
  sending?: { key: string; since: number; claim?: string; attempted?: boolean };
}
interface DeliveryState {
  incidents: Record<string, IncidentRecord>;
  events: { eventId: string; outcome: DeliveryOutcome | null }[];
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
  const optional = (v: unknown) => v === undefined || text(v);
  if (!text(report.eventId) || !text(report.incidentId) || !text(report.rootTaskId) || !text(report.taskId) ||
      !Number.isSafeInteger(report.version) || report.version < 0 || !REPORT_EVENTS.includes(report.eventType) ||
      !REPORT_SEVERITIES.includes(report.severity) || !Array.isArray(report.sourceRefs) || !report.sourceRefs.length ||
      report.sourceRefs.length > 50 || !report.sourceRefs.every(ref => text(ref)) || !["personal", "shared"].includes(report.origin) ||
      (report.channelScope !== undefined && !["personal", "shared"].includes(report.channelScope)) || !text(report.summary, 4000) ||
      !optional(report.deploymentId) || !optional(report.agentId) ||
      (report.stopEpoch !== undefined && (!Number.isSafeInteger(report.stopEpoch) || report.stopEpoch < 0)) ||
      (report.route !== undefined && (typeof report.route !== "object" || report.route === null || JSON.stringify(report.route).length > 8000)))
    throw Error("INVALID_EVENT");
}

export class ReportDelivery {
  constructor(private readonly store: RevisionStore, private readonly ports: ReportDeliveryPorts,
    private readonly clock: () => number = Date.now) {}

  private area(scope: LibraryScope, caller?: { accountId: string }): Exclude<Scope, { area: "execution" }> {
    if (scope.scopeType !== "personal" || (caller && caller.accountId !== scope.ownerAccountId)) deny();
    return { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId };
  }

  /**
   * Recipients now, "unknown" when they cannot be determined. A failure to look them up is never read as
   * "nobody may be told": the report is held and decided again later (and suppressed once it stays unknown).
   */
  private async recipients(report: OutgoingReport): Promise<ReportRecipients | "unknown"> {
    const nobody: ReportRecipients = { owner: "", leader: null, channel: null, permitted: () => false };
    let found: ReportRecipients | null;
    try { found = await this.ports.recipients(report); }
    catch { return "unknown"; }
    if (!found) return nobody;
    // A personal report is never forwarded into a shared channel automatically.
    const channelAllowed = report.origin === "shared" || (report.channelScope ?? report.origin) === "personal";
    return { ...found, channel: channelAllowed ? found.channel ?? null : null,
      permitted: (id, refs) => { try { return found!.permitted(id, refs) === true; } catch { return false; } } };
  }

  /**
   * "paused" holds the report; an explicit false ends it. A root state that cannot be read is held like a
   * pause, never sent and never ended on a guess.
   */
  private async active(report: OutgoingReport): Promise<true | false | "paused"> {
    if (!this.ports.active) return true;
    try {
      const value = await this.ports.active(report);
      return value === true || value === "paused" ? value : false;
    } catch { return "paused"; }
  }

  private subject(record: IncidentRecord): ReportSubject {
    const { report } = record;
    return { incidentId: report.incidentId, version: report.version, eventType: report.eventType, severity: report.severity,
      ...(report.requestedByOwner && report.origin==="personal" ? {requestedByOwner:true} : {}),
      sourceRefs: [...report.sourceRefs], createdAt: record.createdAt, acknowledged: record.acknowledged,
      deliveries: record.deliveries, lastDeliveredAt: record.lastDeliveredAt, lastDeliveredVersion: record.lastDeliveredVersion,
      escalated: record.escalated };
  }

  /** Decides a new report now. A replayed event, including one arriving concurrently, is decided once. */
  async submit(scope: LibraryScope, report: OutgoingReport): Promise<DeliveryOutcome> {
    validReport(report);
    const area = this.area(scope);
    const now = this.clock();
    // Registering the event and its incident is one commit, so a concurrent duplicate sees it.
    const registered = await this.store.transition<DeliveryState, { duplicate: DeliveryOutcome | null | false }>(area, RESOURCE, empty(), state => {
      const seen = state.events.find(e => e.eventId === report.eventId);
      if (seen) return { state, result: { duplicate: seen.outcome } };
      const events = [...state.events, { eventId: report.eventId, outcome: null }].slice(-MAX_EVENTS);
      const prior = state.incidents[report.incidentId];
      // An older version never replaces a newer one.
      if (prior && prior.report.version > report.version) return { state: { ...state, events }, result: { duplicate: false } };
      const incidents = { ...state.incidents, [report.incidentId]: prior
        ? { ...prior, sending: prior.report.version === report.version ? prior.sending : undefined,
            report: structuredClone(report) as OutgoingReport, dueAt: now, acknowledged: prior.acknowledged && prior.report.version === report.version }
        : { report: structuredClone(report) as OutgoingReport, createdAt: now, deliveries: 0, escalated: false, acknowledged: false, dueAt: now } };
      const ids = Object.keys(incidents);
      // Bounded: the oldest finished incidents are dropped first.
      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_INCIDENTS))) if (incidents[id]!.dueAt === null) delete incidents[id];
      return { state: { incidents, events }, result: { duplicate: false } };
    });
    if (registered.duplicate !== false) {
      const base = this.base(report);
      // The first submission is still deciding: report it as held, never decide it a second time.
      return registered.duplicate ? { ...registered.duplicate, duplicateEvent: true }
        : { ...base, outcome: "held", reason: "duplicate", destination: "activity_only", recipientId: null, deliverAt: now,
          fallback: null, matchedConditionId: null, duplicateEvent: true };
    }
    const outcome = await this.evaluate(scope, area, report.incidentId, now);
    await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => ({ state: { ...state,
      events: state.events.map(e => e.eventId === report.eventId ? { eventId: e.eventId, outcome } : e) }, result: undefined }));
    return outcome;
  }

  /** Decides held reports that are due, oldest first and at most `limit` of them. Called by the scheduler at nextDueAt. */
  async reevaluate(scope: LibraryScope, caller?: { accountId: string }, limit = 50): Promise<DeliveryOutcome[]> {
    const area = this.area(scope, caller);
    const now = this.clock();
    const state = (await this.store.read<DeliveryState>(area, RESOURCE))?.value ?? empty();
    const due = Object.entries(state.incidents).filter(([, r]) => r.dueAt !== null && r.dueAt <= now)
      .sort(([, a], [, b]) => a.dueAt! - b.dueAt!).slice(0, Math.max(1, Math.min(limit, 200))).map(([id]) => id);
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
  async acknowledge(scope: LibraryScope, incidentId: string, caller?: { accountId: string }, expectedVersion?: number): Promise<void> {
    await this.store.transition<DeliveryState, void>(this.area(scope, caller), RESOURCE, empty(), state => {
      const record = state.incidents[incidentId] ?? deny();
      if (expectedVersion !== undefined && record.report.version !== expectedVersion) deny();
      return { state: { ...state, incidents: { ...state.incidents, [incidentId]: { ...record, acknowledged: true, sending: undefined, dueAt: null } } }, result: undefined };
    });
  }

  /** Settings changed: every report still waiting is decided again at the next run, so a shorter snooze or quiet window applies. */
  async settingsChanged(scope: LibraryScope, caller?: { accountId: string }): Promise<void> {
    const now = this.clock();
    await this.store.transition<DeliveryState, void>(this.area(scope, caller), RESOURCE, empty(), state => ({ state: { ...state,
      incidents: Object.fromEntries(Object.entries(state.incidents).map(([id, r]) =>
        [id, r.dueAt !== null && r.dueAt > now ? { ...r, dueAt: now } : r])) }, result: undefined }));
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

  private base(report: OutgoingReport) {
    return { incidentId: report.incidentId, version: report.version, rootTaskId: report.rootTaskId, taskId: report.taskId,
      eventType: report.eventType };
  }

  private async evaluate(scope: LibraryScope, area: Exclude<Scope, { area: "execution" }>, incidentId: string, now: number): Promise<DeliveryOutcome> {
    const { settings } = await this.ports.settings.get(scope);
    const record = (await this.store.read<DeliveryState>(area, RESOURCE))?.value.incidents[incidentId] ?? deny();
    const { report } = record;
    const clock = { now, offsetMinutes: this.ports.offsetMinutes?.(now) ?? 0 };
    const subject = this.subject(record);
    const base = this.base(report);
    const view = (outcome: DeliveryOutcomeKind, d: ReportDecision, reason: DeliveryOutcome["reason"] = d.reason): DeliveryOutcome => ({
      ...base, outcome, reason, destination: d.destination, recipientId: d.recipientId,
      deliverAt: outcome === "held" ? d.deliverAt : null, fallback: d.fallback, matchedConditionId: d.matchedConditionId });
    const quiet = (outcome: DeliveryOutcomeKind, reason: DeliveryOutcome["reason"], deliverAt: number | null): DeliveryOutcome => ({
      ...base, outcome, reason, destination: "activity_only", recipientId: null, deliverAt, fallback: null, matchedConditionId: null });
    const commit = async (outcome: DeliveryOutcome, change: (r: IncidentRecord) => IncidentRecord, claim?: string) => {
      await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => {
        const current = state.incidents[incidentId];
        // A newer version arrived meanwhile, or another worker took the send over: this result is not applied.
        if (!current || current.report.version !== report.version || (claim && current.sending?.claim !== claim))
          return { state, result: undefined };
        return { state: { ...state, incidents: { ...state.incidents, [incidentId]: change(current) } }, result: undefined };
      });
      if (decisionWritesActivity(outcome)) await this.ports.activity({ ...outcome, at: now }).catch(() => undefined);
      return outcome;
    };
    // A stopped root never reports late, whatever was decided before.
    const stopped = () => commit(quiet("suppressed", "root_stopped", null), r => ({ ...r, sending: undefined, dueAt: null }));
    const unknown = (claim?: string) => now - record.createdAt >= UNKNOWN_LIMIT_MS
      ? commit(quiet("suppressed", "no_permitted_recipient", null), r => ({ ...r, sending: undefined, dueAt: null }), claim)
      : commit(quiet("held", "access_unknown", now + REPORT_RETRY_MS), r => ({ ...r, sending: claim ? undefined : r.sending,
        dueAt: now + REPORT_RETRY_MS }), claim);
    const running = await this.active(report);
    if (running === "paused") return commit(quiet("held", "root_stopped", now + REPORT_RETRY_MS), r =>
      ({ ...r, dueAt: now + REPORT_RETRY_MS }));
    if (!running) return stopped();

    const first = await this.recipients(report);
    if (first === "unknown") return unknown();
    let decision = decideReport(settings, subject, first, clock);
    if (decision.action !== "deliver") {
      const kind: DeliveryOutcomeKind = decision.action === "hold" ? "held" : decision.action === "activity_only" ? "activity_only" : "suppressed";
      const outcome = view(kind, decision);
      return commit(outcome, r => ({ ...r, sending: undefined,
        dueAt: kind === "held" ? decision.deliverAt : this.nextCheck(r, settings) }));
    }

    // Claim the send. A live claim of any key belongs to another evaluation; a stale or failed one is taken over with its key.
    const claim = randomUUID();
    let key = "";
    let prior: { key: string; attempted: boolean } | null = null;
    await this.store.transition<DeliveryState, void>(area, RESOURCE, empty(), state => {
      // The reducer is re-run on a compare-and-set retry: start from nothing each time.
      key = ""; prior = null;
      const current = state.incidents[incidentId];
      if (!current || current.acknowledged || current.report.version !== report.version || current.deliveries !== record.deliveries ||
          (current.sending && now - current.sending.since < SEND_CLAIM_MS)) return { state, result: undefined };
      key = current.sending?.key ?? hash([area, incidentId, report.version, record.deliveries + 1, decision.reason]);
      prior = current.sending ? { key, attempted: current.sending.attempted !== false } : null;
      return { state: { ...state, incidents: { ...state.incidents, [incidentId]: { ...current,
        sending: { key, since: now, claim, attempted: false } } } }, result: undefined };
    });
    if (!key) return view("held", { ...decision, deliverAt: now }, "duplicate");

    const sentFrom = (d: ReportDecision): SentReport => ({ deliveryKey: key, recipientId: d.recipientId!, destination: d.destination,
      reason: d.reason, fallback: d.fallback, incidentId, version: report.version, rootTaskId: report.rootTaskId,
      taskId: report.taskId, eventType: report.eventType, severity: report.severity, sourceRefs: [...report.sourceRefs], summary: report.summary,
      ...(report.deploymentId ? { deploymentId: report.deploymentId } : {}), ...(report.agentId ? { agentId: report.agentId } : {}) });
    const delivered = (d: ReportDecision) => commit({ ...view("delivered", d), deliveryKey: key }, r => {
      const next: IncidentRecord = { ...r, sending: undefined, deliveries: r.deliveries + 1, lastDeliveredAt: now,
        lastDeliveredVersion: report.version, escalated: r.escalated || d.reason === "escalated" };
      return { ...next, dueAt: this.nextCheck(next, settings) };
    }, claim);

    // An earlier attempt under this key may have arrived. Find out before sending anything again.
    const earlier = prior as { key: string; attempted: boolean } | null;
    if (earlier?.attempted && this.ports.reconcile) {
      const seen = await this.ports.reconcile(key, report).catch(() => "unknown" as const);
      if (seen === "delivered") return delivered(decision);
      if (seen !== "absent") return commit(quiet("held", "unknown_outcome", now + REPORT_RETRY_MS), r =>
        ({ ...r, sending: { key, since: now - SEND_CLAIM_MS, attempted: true }, dueAt: now + REPORT_RETRY_MS }), claim);
    }

    // Right before sending: the root is still running, and the same recipient must still be the one decided on with access.
    const fresh = await this.recipients(report);
    if (fresh === "unknown") return unknown(claim);
    if (!confirmDelivery(decision, subject, fresh)) {
      decision = decideReport(settings, subject, fresh, clock);
      if (decision.action !== "deliver" || !confirmDelivery(decision, subject, fresh)) {
        const kind: DeliveryOutcomeKind = decision.action === "hold" ? "held" : decision.action === "activity_only" ? "activity_only" : "suppressed";
        return commit(view(kind, decision), r => ({ ...r, sending: undefined, dueAt: kind === "held" ? decision.deliverAt : this.nextCheck(r, settings) }), claim);
      }
    }
    const still = await this.active(report);
    if (still !== true) return still === "paused"
      ? commit(quiet("held", "root_stopped", now + REPORT_RETRY_MS), r => ({ ...r, sending: undefined, dueAt: now + REPORT_RETRY_MS }), claim)
      : commit(quiet("suppressed", "root_stopped", null), r => ({ ...r, sending: undefined, dueAt: null }), claim);
    // Mark the attempt before it leaves, so a crash in between is reconciled rather than blindly resent.
    const owned = await this.store.transition<DeliveryState, boolean>(area, RESOURCE, empty(), state => {
      const current = state.incidents[incidentId];
      if (!current || current.acknowledged || current.report.version !== report.version || current.sending?.claim !== claim)
        return { state, result: false };
      return { state: { ...state, incidents: { ...state.incidents, [incidentId]: { ...current,
        sending: { ...current.sending, attempted: true } } } }, result: true };
    });
    if (!owned) return quiet("suppressed", "duplicate", null);
    try {
      await this.ports.send(sentFrom(decision), report);
    } catch {
      // Unknown whether it arrived. The retry reuses the key and is reconciled first.
      return commit(view("failed", decision, "send_failed"), r => ({ ...r,
        sending: { key, since: now - SEND_CLAIM_MS, attempted: true }, dueAt: now }), claim);
    }
    return delivered(decision);
  }
}

function decisionWritesActivity(outcome: DeliveryOutcome) {
  // Only a report nobody may read leaves no record: the record itself would reveal it.
  return !(outcome.outcome === "suppressed" && outcome.reason === "no_permitted_recipient");
}
