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

function recipient(item: Pending, policy: ReportPolicy) {
  const {event,created} = item;
  const route = policy.routes?.[event.severity] ?? defaults[event.severity];
  if (route === 'log') return 'log';
  const escalate = policy.escalateAfterMs !== undefined && policy.now - created >= policy.escalateAfterMs;
  const desired = escalate ? policy.owner : policy[route];
  const candidates = [desired,policy.fallback];
  return candidates.find(id => id?.trim() && !event.path.includes(id) &&
    policy.permitted(id,event.sourceRefs) === true);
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
    if (prior && prior.version >= event.version) return {state:previous,plans:[],status:'duplicate'};
    state.seen = state.seen.filter(s => s.incidentId !== event.incidentId);
    state.seen.push({incidentId:event.incidentId,version:event.version});
    candidates = candidates.filter(item => item.event.incidentId !== event.incidentId);
    candidates.push({event,created:policy.now,due:dueAt(event,policy),reminder:false});
  }
  const groups = new Map<string,{target:string;items:Pending[]}>();
  for (const item of candidates) {
    const e = item.event;
    if (e.deadline <= policy.now || (policy.watched && !e.sourceRefs.some(r => policy.watched!.includes(r))))
      continue;
    validateContext(e,policy);
    if (!policy.permitted(policy.actor,e.sourceRefs)) continue;
    const target = recipient(item,policy);
    if (target === 'log') { status='logged'; continue; }
    if (!target) { status='unroutable'; continue; }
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
    for (const item of items) {
      if (!item.reminder && policy.reminderMs) {
        const due = policy.now+policy.reminderMs;
        if (due < item.event.deadline) state.pending.push({...item,due,reminder:true});
      }
    }
  }
  return {state,plans,status:plans.length ? 'draft' : status};
}

/** Invalidate a whole unsent batch if any contributing incident has been superseded. */
export function currentReportDraft(plan: CollaborationPlan, state: ReportState): boolean {
  if (plan.action !== 'report-draft') return false;
  const entries: [string,number,boolean][] = JSON.parse(plan.inputVersion);
  return entries.length > 0 && entries.every(([id,version]) =>
    state.seen.some(e => e.incidentId === id && e.version === version));
}
