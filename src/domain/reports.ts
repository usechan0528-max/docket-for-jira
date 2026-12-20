import { z } from 'zod';
import { planFor, validateContext, type CollaborationContext,
  type CollaborationPolicy, type CollaborationPlan } from './delegation.js';

type Severity = 'Critical' | 'High' | 'Normal' | 'Low' | 'Info';
type Route = 'owner' | 'leader' | 'channel' | 'log';
export interface ReportEvent extends CollaborationContext {
  incidentId: string;
  version: number;
  sourceRefs: string[];
  severity: Severity;
}
interface Pending {
  event: ReportEvent;
  created: number;
  due: number;
  reminder: boolean;
}
export interface ReportState {
  pending: Pending[];
  seen: {incidentId:string; version:number}[];
  scope?: string;
}
export interface ReportPolicy extends CollaborationPolicy {
  owner: string;
  leader?: string;
  channel?: string;
  fallback?: string;
  routes?: Partial<Record<Severity, Route>>;
  watched?: string[];
  quiet?: {startMinute:number;endMinute:number};
  /** Offset for the evaluation instant, provided by the user's timezone clock. */
  offsetMinutes: number;
  urgentOverride?: boolean;
  snoozeUntil?: number;
  escalateAfterMs?: number;
  reminderMs?: number;
  allowDraft: boolean;
  budgetAvailable: boolean;
}

const minute = 60000;
const day = 1440 * minute;
const defaults: Record<Severity,Route> = {
  Critical:'owner',High:'leader',Normal:'channel',Low:'owner',Info:'log'
};
export const initialReports = (): ReportState => ({pending:[],seen:[]});

function nextAllowed(now: number, severity: Severity, policy: ReportPolicy) {
  const time = Math.max(now,policy.snoozeUntil ?? now);
  if (!policy.quiet || (severity === 'Critical' && policy.urgentOverride)) return time;
  const {startMinute:start,endMinute:end} = policy.quiet;
  const local = time + policy.offsetMinutes * minute;
  const startOfDay = Math.floor(local/day) * day;
  const current = (local-startOfDay) / minute;
  const quiet = start < end ? start <= current && current < end : current >= start || current < end;
  if (!quiet || start === end) return time;
  return startOfDay + end * minute + (current >= end ? day : 0) - policy.offsetMinutes * minute;
}

function dueAt(event: ReportEvent, policy: ReportPolicy) {
  const offset = policy.offsetMinutes * minute;
  const interval = event.severity === 'Low' ? day : event.severity === 'Normal' ? 15*minute : 0;
  const time = interval ? (Math.floor((policy.now + offset)/interval) + 1)*interval - offset : policy.now;
  return nextAllowed(time,event.severity,policy);
}

/** What the queue did with an incident besides drafting: recorded only, sent to the fallback, or nobody could get it. */
export interface ReportNote {
  incidentId: string;
  version: number;
  kind: 'logged' | 'fallback' | 'unroutable';
  wanted?: string;
  used?: string;
}

function recipient(item: Pending, policy: ReportPolicy): {target?: string; wanted?: string} {
  const {event,created} = item;
  const route = policy.routes?.[event.severity] ?? defaults[event.severity];
  if (route === 'log') return {target:'log'};
  const escalate = policy.escalateAfterMs !== undefined && policy.now - created >= policy.escalateAfterMs;
  const wanted = escalate ? policy.owner : policy[route];
  const target = [wanted,policy.fallback].find(id => id?.trim() && !event.path.includes(id) &&
    policy.permitted(id,event.sourceRefs) === true);
  return {target,wanted};
}

/** One queue per owner, team and root. A null event is a scheduled flush.
 * Plans request private drafts only. The caller must separately authorize delivery. */
export function routeReport(previous: ReportState, event: ReportEvent | null, policy: ReportPolicy) {
  const scope = JSON.stringify([policy.teamId,policy.rootTaskId,policy.owner]);
  if ((previous.scope && previous.scope !== scope) || policy.actor !== policy.owner ||
      !policy.enabled || !Number.isSafeInteger(policy.now) || policy.now < 0 ||
      !Number.isInteger(policy.offsetMinutes) || Math.abs(policy.offsetMinutes) > 14*60 ||
      [policy.quiet?.startMinute,policy.quiet?.endMinute].some(v =>
        v !== undefined && (!Number.isInteger(v) || v < 0 || v >= 1440)) ||
      [policy.snoozeUntil,policy.reminderMs,policy.escalateAfterMs].some(v =>
        v !== undefined && (!Number.isSafeInteger(v) || v < 0))) throw Error('INVALID_POLICY');

  const state: ReportState = {scope,pending:[],seen:[...previous.seen]};
  let candidates = [...previous.pending];
  let status = 'idle';
  if (event) {
    validateContext(event,policy);
    if (!event.incidentId.trim() || !Number.isSafeInteger(event.version) || event.version < 0 ||
        !Object.hasOwn(defaults,event.severity) || !event.sourceRefs.length ||
        event.sourceRefs.some(r => !r.trim())) throw Error('INVALID_EVENT');
    const prior = state.seen.find(s => s.incidentId === event.incidentId);
    if (prior && prior.version >= event.version) return {state:previous,plans:[],status:'duplicate',notes:[] as ReportNote[]};
    state.seen = state.seen.filter(s => s.incidentId !== event.incidentId);
    state.seen.push({incidentId:event.incidentId,version:event.version});
    candidates = candidates.filter(item => item.event.incidentId !== event.incidentId);
    candidates.push({event,created:policy.now,due:dueAt(event,policy),reminder:false});
  }
  const notes: ReportNote[] = [];
  const wantedBy = new Map<Pending,string | undefined>();
  const groups = new Map<string,{target:string;items:Pending[]}>();
  for (const item of candidates) {
    const e = item.event;
    if (e.deadline <= policy.now || (policy.watched && !e.sourceRefs.some(r => policy.watched!.includes(r))))
      continue;
    validateContext(e,policy);
    if (!policy.permitted(policy.actor,e.sourceRefs)) continue;
    const {target,wanted} = recipient(item,policy);
    const note = {incidentId:e.incidentId,version:e.version};
    // A log-only report still leaves an activity record. The caller writes it from this note.
    if (target === 'log') { status='logged'; notes.push({...note,kind:'logged'}); continue; }
    if (!target) { status='unroutable'; notes.push({...note,kind:'unroutable',wanted}); continue; }
    wantedBy.set(item,wanted);
    const due = nextAllowed(Math.max(item.due,policy.now),e.severity,policy);
    if (due > policy.now || !policy.allowDraft || !policy.budgetAvailable) {
      status='held';
      state.pending.push({...item,due});
      continue;
    }
    const key = JSON.stringify([target,e.taskId,e.path,e.deadline,e.severity]);
    const group = groups.get(key) ?? {target,items:[]};
    group.items.push(item);
    groups.set(key,group);
  }
  const plans: CollaborationPlan[] = [];
  for (const {target,items} of groups.values()) {
    const refs = [...new Set(items.flatMap(i => i.event.sourceRefs))];
    if (!policy.permitted(target,refs)) { status='unroutable'; continue; }
    const version = JSON.stringify(items.map(i => [i.event.incidentId,i.event.version,i.reminder]));
    plans.push(planFor(items[0]!.event,target,refs,'report-draft',version));
    // A fallback is never silent: every incident that went elsewhere is named.
    for (const item of items) {
      const wanted = wantedBy.get(item);
      if (wanted && wanted !== target)
        notes.push({incidentId:item.event.incidentId,version:item.event.version,kind:'fallback',wanted,used:target});
    }
    for (const item of items) {
      if (!item.reminder && policy.reminderMs) {
        const due = policy.now+policy.reminderMs;
        if (due < item.event.deadline) state.pending.push({...item,due,reminder:true});
      }
    }
  }
  return {state,plans,status:plans.length ? 'draft' : status,notes};
}

/** Invalidate a whole unsent batch if any contributing incident has been superseded. */
export function currentReportDraft(plan: CollaborationPlan, state: ReportState): boolean {
  if (plan.action !== 'report-draft') return false;
  const entries: [string,number,boolean][] = JSON.parse(plan.inputVersion);
  return entries.length > 0 && entries.every(([id,version]) =>
    state.seen.some(e => e.incidentId === id && e.version === version));
}

// ---------------------------------------------------------------------------------------------
// Reporting settings (P08). One person's saved choices and the decision a delivery surface asks for.
// Messenger and any other sender call decideReport before drafting and confirmDelivery right before
// sending. Neither function delivers anything, reads Jira or calls a model.
// ---------------------------------------------------------------------------------------------

export const REPORT_EVENTS = ['waiting_overdue','reply_received','completion_check','approval_needed',
  'approval_withdrawn','analysis_failed','risk_detected','task_completed'] as const;
export type ReportEventType = typeof REPORT_EVENTS[number];
export const REPORT_SEVERITIES = ['Critical','High','Normal','Low','Info'] as const;
export const REPORT_DESTINATIONS = ['personal','leader','team_channel','activity_only'] as const;
export type ReportDestination = typeof REPORT_DESTINATIONS[number];
export const REPORT_TIMINGS = ['immediate','batch_15m','daily_digest'] as const;
export type ReportTiming = typeof REPORT_TIMINGS[number];

const minuteOfDay = z.number().int().min(0).max(1439);
const issueKey = z.string().trim().min(1).max(64);
const destination = z.enum(REPORT_DESTINATIONS);
const severityRoute = z.object({destination,timing:z.enum(REPORT_TIMINGS)});
const settingsSchema = z.object({
  /** Which events are reported at all. An event that is off is still written to the activity record. */
  events: z.strictObject(Object.fromEntries(REPORT_EVENTS.map(e => [e,z.boolean()])) as Record<ReportEventType,z.ZodBoolean>),
  severity: z.strictObject(Object.fromEntries(REPORT_SEVERITIES.map(s => [s,severityRoute])) as Record<Severity,typeof severityRoute>),
  /** Checked in order before the severity table. The first match decides the destination. */
  conditions: z.array(z.object({
    id: z.string().trim().min(1).max(64),
    when: z.object({eventType:z.enum(REPORT_EVENTS).optional(),severity:z.enum(REPORT_SEVERITIES).optional(),
      watchedOnly:z.boolean().optional()}),
    destination
  })).max(20).refine(list => new Set(list.map(c => c.id)).size === list.length),
  quietHours: z.object({enabled:z.boolean(),startMinute:minuteOfDay,endMinute:minuteOfDay,allowCritical:z.boolean()}),
  /** The same incident version is not delivered again inside this window unless a reminder is due. */
  duplicateWindowMinutes: z.number().int().min(0).max(10080),
  snoozeUntil: z.number().int().nonnegative().nullable(),
  snoozedIncidents: z.record(z.string().min(1).max(255),z.number().int().nonnegative()).default({}),
  reminder: z.object({enabled:z.boolean(),afterMinutes:z.number().int().min(1).max(10080),max:z.number().int().min(0).max(10)}),
  escalation: z.object({enabled:z.boolean(),afterMinutes:z.number().int().min(1).max(10080)}),
  watchedIssues: z.array(issueKey).max(200),
  watchMode: z.enum(['all','watched_only','watched_first']),
  /** Where a report goes when its leader is missing, paused or may not read the evidence. */
  leaderFallback: z.enum(['personal','activity_only'])
}).refine(s => Object.keys(s.snoozedIncidents).length <= 200);
export type ReportingSettings = z.infer<typeof settingsSchema>;

export function defaultReportingSettings(): ReportingSettings {
  return {
    events: Object.fromEntries(REPORT_EVENTS.map(e => [e,true])) as Record<ReportEventType,boolean>,
    severity: {
      Critical:{destination:'personal',timing:'immediate'},High:{destination:'leader',timing:'immediate'},
      Normal:{destination:'team_channel',timing:'batch_15m'},Low:{destination:'personal',timing:'daily_digest'},
      Info:{destination:'activity_only',timing:'immediate'}
    },
    conditions: [],
    quietHours: {enabled:false,startMinute:22*60,endMinute:7*60,allowCritical:true},
    duplicateWindowMinutes: 60,
    snoozeUntil: null,
    snoozedIncidents: {},
    reminder: {enabled:false,afterMinutes:240,max:1},
    escalation: {enabled:false,afterMinutes:1440},
    watchedIssues: [],
    watchMode: 'all',
    leaderFallback: 'personal'
  };
}

/** Keeps only the known shape. Anything else in the input is dropped; a bad value is refused. */
export function validateReportingSettings(input: unknown): ReportingSettings {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) throw Error('INVALID_POLICY');
  return parsed.data;
}

export interface ReportSubject {
  /** Explicit private inbox request. Quiet hours, event filters and snoozes still apply. */
  requestedByOwner?: true;
  incidentId: string;
  version: number;
  eventType: ReportEventType;
  severity: Severity;
  /** Issue keys or other evidence references the report is built from. */
  sourceRefs: string[];
  createdAt: number;
  /** True once the recipient acknowledged or acted on it. Nothing more is sent. */
  acknowledged?: boolean;
  /** Earlier deliveries of this incident. */
  deliveries?: number;
  lastDeliveredAt?: number;
  lastDeliveredVersion?: number;
  /** True once this incident was escalated to its owner. It is escalated once. */
  escalated?: boolean;
}
export interface ReportRecipients {
  owner: string;
  /** Null when the team has no leader. available is false while an AI leader is paused or a person is away. */
  leader?: {id:string; kind:'user'|'ai'; available:boolean} | null;
  channel?: string | null;
  /** Current access of a recipient to every reference. Asked again at delivery. */
  permitted: (recipientId: string, sourceRefs: string[]) => boolean;
}
export type ReportReason = 'routed'|'watched'|'reminder'|'escalated'|'batched'|'quiet_hours'|'snoozed'|'event_off'|
  'not_watched'|'duplicate'|'acknowledged'|'reminder_limit'|'no_permitted_recipient';
export interface ReportDecision {
  /** deliver now, hold until deliverAt, write the activity record only, or do nothing. */
  action: 'deliver'|'hold'|'activity_only'|'suppress';
  destination: ReportDestination;
  recipientId: string | null;
  deliverAt: number;
  reason: ReportReason;
  /** Set whenever the report does not go where the settings first pointed. Shown to the person. */
  fallback: null | {wanted:ReportDestination; used:ReportDestination;
    reason:'leader_unavailable'|'recipient_not_permitted'|'no_channel'};
  /** Whether an activity record is written. False only when nothing new happened or nobody may read it. */
  activity: boolean;
  matchedConditionId: string | null;
}

function quietEnd(now: number, offsetMinutes: number, quiet: ReportingSettings['quietHours']): number | null {
  const {startMinute:start,endMinute:end} = quiet;
  if (!quiet.enabled || start === end) return null;
  const local = now + offsetMinutes*minute;
  const startOfDay = Math.floor(local/day)*day;
  const current = (local-startOfDay)/minute;
  const inside = start < end ? start <= current && current < end : current >= start || current < end;
  return inside ? startOfDay + end*minute + (current >= end ? day : 0) - offsetMinutes*minute : null;
}

/** Where and when one report goes under one person's settings. Pure: the same input gives the same answer. */
export function decideReport(settings: ReportingSettings, subject: ReportSubject, recipients: ReportRecipients,
  clock: {now:number; offsetMinutes:number}): ReportDecision {
  const {now,offsetMinutes} = clock;
  const refs = subject.sourceRefs;
  const done = (action: ReportDecision['action'], reason: ReportReason, extra: Partial<ReportDecision> = {}): ReportDecision => ({
    action,reason,destination:'activity_only',recipientId:null,deliverAt:now,fallback:null,
    activity:action !== 'suppress',matchedConditionId:null,...extra});

  if (settings.events[subject.eventType] !== true) return done('activity_only','event_off');
  if (subject.acknowledged) return done('suppress','acknowledged');
  const watched = refs.some(ref => settings.watchedIssues.includes(ref));
  if (settings.watchMode === 'watched_only' && !watched) return done('activity_only','not_watched');

  const condition = settings.conditions.find(({when}) => (!when.eventType || when.eventType === subject.eventType) &&
    (!when.severity || when.severity === subject.severity) && (!when.watchedOnly || watched));
  const table = settings.severity[subject.severity];
  let wanted: ReportDestination = condition?.destination ?? table.destination;
  let timing: ReportTiming = table.timing;
  let reason: ReportReason = 'routed';
  if (!condition && settings.watchMode === 'watched_first' && watched) { wanted = 'personal'; timing = 'immediate'; reason = 'watched'; }
  const matchedConditionId = condition?.id ?? null;

  const repeats = subject.deliveries ?? 0;
  const newer = subject.lastDeliveredVersion !== undefined && subject.version > subject.lastDeliveredVersion;
  if (repeats > 0 && !newer) {
    const elapsed = now - (subject.lastDeliveredAt ?? subject.createdAt);
    // Escalation counts from when the report was first raised, so reminders in between cannot postpone it,
    // and it happens once. The reminder limit applies to reminders only.
    if (settings.escalation.enabled && !subject.escalated && now - subject.createdAt >= settings.escalation.afterMinutes*minute) {
      wanted = 'personal'; reason = 'escalated'; timing = 'immediate';
    } else if (settings.reminder.enabled) {
      if (repeats - 1 >= settings.reminder.max) return done('suppress','reminder_limit',{matchedConditionId});
      if (elapsed < settings.reminder.afterMinutes*minute) return done('suppress','duplicate',{matchedConditionId});
      reason = 'reminder'; timing = 'immediate';
    }
    // Without reminders, the same report raised again is dropped inside the duplicate window and sent as usual after it.
    else if (elapsed < settings.duplicateWindowMinutes*minute) return done('suppress','duplicate',{matchedConditionId});
  }
  if (wanted === 'activity_only') return done('activity_only',reason,{matchedConditionId});
  if (subject.requestedByOwner) {
    wanted = 'personal';
    timing = 'immediate';
  }

  // Resolve the recipient. Any change from what was wanted is reported as a fallback.
  let destinationUsed: ReportDestination = wanted;
  let recipientId: string | null = recipients.owner;
  let fallback: ReportDecision['fallback'] = null;
  if (wanted === 'leader') {
    const leader = recipients.leader;
    const problem = !leader || !leader.available ? 'leader_unavailable' as const
      : !recipients.permitted(leader.id,refs) ? 'recipient_not_permitted' as const : null;
    if (problem) { destinationUsed = settings.leaderFallback; fallback = {wanted,used:destinationUsed,reason:problem}; }
    else recipientId = leader!.id;
  } else if (wanted === 'team_channel') {
    const problem = !recipients.channel ? 'no_channel' as const
      : !recipients.permitted(recipients.channel,refs) ? 'recipient_not_permitted' as const : null;
    if (problem) { destinationUsed = 'personal'; fallback = {wanted,used:destinationUsed,reason:problem}; }
    else recipientId = recipients.channel!;
  }
  if (destinationUsed === 'activity_only') return done('activity_only',reason,{fallback,matchedConditionId});
  if (destinationUsed === 'personal') {
    recipientId = recipients.owner;
    // Reports are derived from the evidence. Without access to it there is nothing the owner may be told.
    if (!recipients.permitted(recipients.owner,refs)) return done('suppress','no_permitted_recipient',{matchedConditionId});
  }
  const routed = {destination:destinationUsed,recipientId,fallback,matchedConditionId};

  // Timing. A critical report is the only one that passes a snooze, and passes quiet hours only when allowed.
  const critical = subject.severity === 'Critical';
  const snooze = Math.max(settings.snoozeUntil ?? 0,settings.snoozedIncidents[subject.incidentId] ?? 0);
  if (!critical && snooze > now) return done('hold','snoozed',{...routed,deliverAt:snooze});
  if (!(critical && settings.quietHours.allowCritical)) {
    const end = quietEnd(now,offsetMinutes,settings.quietHours);
    if (end !== null) return done('hold','quiet_hours',{...routed,deliverAt:end});
  }
  if (timing !== 'immediate') {
    const interval = timing === 'daily_digest' ? day : 15*minute;
    const offset = offsetMinutes*minute;
    // The first batch boundary after the incident was raised, in the person's local time.
    const due = (Math.floor((subject.createdAt + offset)/interval) + 1)*interval - offset;
    if (due > now) return done('hold','batched',{...routed,deliverAt:due});
  }
  return done('deliver',reason,routed);
}

/** Asked right before sending: the recipient must still be the one decided on and must still have access. */
export function confirmDelivery(decision: ReportDecision, subject: ReportSubject, recipients: ReportRecipients): boolean {
  if (decision.action !== 'deliver' || !decision.recipientId) return false;
  const current = decision.destination === 'personal' ? recipients.owner
    : decision.destination === 'leader' ? (recipients.leader?.available ? recipients.leader.id : null)
    : decision.destination === 'team_channel' ? recipients.channel ?? null : null;
  return current === decision.recipientId && recipients.permitted(decision.recipientId,subject.sourceRefs) === true;
}

const ROUTE_OF: Record<ReportDestination,Route> = {personal:'owner',leader:'leader',team_channel:'channel',activity_only:'log'};

/** The saved settings as the policy the existing report queue understands. Conditions are applied by decideReport only. */
export function toReportPolicy<T extends Omit<ReportPolicy,'routes'|'quiet'|'urgentOverride'|'snoozeUntil'|'escalateAfterMs'|
  'reminderMs'|'watched'|'fallback'>>(settings: ReportingSettings, base: T): T & ReportPolicy {
  return {
    ...base,
    routes: Object.fromEntries(REPORT_SEVERITIES.map(s => [s,ROUTE_OF[settings.severity[s].destination]])) as Record<Severity,Route>,
    quiet: settings.quietHours.enabled ? {startMinute:settings.quietHours.startMinute,endMinute:settings.quietHours.endMinute} : undefined,
    urgentOverride: settings.quietHours.allowCritical,
    snoozeUntil: settings.snoozeUntil ?? undefined,
    escalateAfterMs: settings.escalation.enabled ? settings.escalation.afterMinutes*minute : undefined,
    reminderMs: settings.reminder.enabled && settings.reminder.max > 0 ? settings.reminder.afterMinutes*minute : undefined,
    watched: settings.watchMode === 'watched_only' ? [...settings.watchedIssues] : undefined,
    // An explicit choice: fall back to the owner, or to nobody (the queue then reports it as unroutable).
    fallback: settings.leaderFallback === 'personal' ? base.owner : undefined
  };
}
