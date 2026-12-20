import { createHash } from "node:crypto";
import type { LibraryScope } from "../domain/library/types.js";
import { decideReport, type ReportRecipients } from "../domain/reports.js";
import type { Ledger } from "../domain/runs.js";
import type { RoomGrant } from "./chat.js";
import type { RevisionStore, Scope } from "./storage.js";
import type { PersistedDeploymentRecord, StudioDeploymentState } from "./studio-deployments.js";
import { ACCESS_UNKNOWN, ReportDelivery, REPORT_RETRY_MS, deploymentLeader, type DeliveryOutcome,
  type OutgoingReport, type SentReport } from "./studio-report-delivery.js";
import { StudioReportingStore } from "./studio-reporting.js";

/**
 * Runtime wiring for proactive reports (P08). Events from the messenger workflow, the request
 * timeline and other producers become OutgoingReports here; one ReportDelivery per person decides
 * them; a bounded wake index lets the existing five-minute scheduled trigger decide held reports
 * again; and an internal outbox is the delivery adapter. Nothing here posts outside the app,
 * spends model budget or reads Jira itself: access checks are ports.
 */

type Area = Exclude<Scope, { area: "execution" }>;
type Actor = { installationId: string; accountId: string };
type Reference = Parameters<RoomGrant["canRead"]>[1];
/** What a recipient lookup reads of a report. A delivered entry keeps exactly this for its later checks. */
type Routed = Pick<OutgoingReport, "route" | "sourceRefs" | "origin" | "agentId">;

export type RoomRoute = { kind: "room"; scope: Area; roomId: string; scopeKey: string; teamId: string };
export type DeploymentRoute = { kind: "deployment"; scope: LibraryScope; deploymentId: string };
export type OwnerRoute = { kind: "owner" };
export type ReportRouteSpec = RoomRoute | DeploymentRoute | OwnerRoute;

const WAKE = "studio:report-wake:v1";
const OUTBOX = "studio:report-outbox:v1";
const DIGEST = "studio:personal-review-digest:v1";
type Cadence="off"|"daily"|"weekly";
interface Digest {
  version:number; cadence:Cadence; nextAt:number|null; generatedAt:number|null; keys:string[];
}
const inactive:Digest={version:0,cadence:"off",nextAt:null,generatedAt:null,keys:[]};
const MAX_WAKE = 5000;
const MAX_OUTBOX = 200;
const deploymentsResource = "studio:deployments:v1";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface ReportRuntimePorts {
  /** The room as its owner sees it now. Null when it is gone or the owner lost it. Throw when it cannot be checked. */
  readonly room?: (owner: Actor, route: RoomRoute) => Promise<RoomGrant | null>;
  /** Current access of one account to evidence references such as issue keys. "unknown" when it cannot be checked. */
  readonly evidenceAccess?: (subject: Actor, refs: readonly string[]) => Promise<boolean | "unknown">;
  /**
   * Current access of one account to workflow references ("message:<taskId>", "run:<callId>") of a report that
   * has no room to ask. Without this port such a reference is never evidence of access. "unknown" holds the report.
   */
  readonly workflowAccess?: (subject: Actor, refs: readonly string[]) => Promise<boolean | "unknown">;
  /** Optional transport behind the internal outbox. Must accept a repeated deliveryKey. Tests use a fake. */
  readonly transport?: (sent: SentReport & { ownerAccountId: string }) => Promise<void>;
  /** The person's timezone offset at an instant. */
  readonly offsetMinutes?: (owner: Actor, now: number) => number;
}

export interface OutboxEntry extends SentReport { readonly ownerAccountId: string; readonly at: number; readonly acknowledged: boolean }
/** Kept with an entry so the inbox can ask the same question the delivery asked. Never returned or sent. */
interface StoredEntry extends OutboxEntry {
  readonly route?: OutgoingReport["route"]; readonly origin?: OutgoingReport["origin"];
  readonly requestedByOwner?: true;
}
interface Outbox { entries: StoredEntry[] }
interface ActivityRow { entries: (DeliveryOutcome & { at: number })[] }
interface Wake { owners: Record<string, number> }

const personal = (installationId: string, ownerAccountId: string): LibraryScope =>
  ({ scopeType: "personal", ownerAccountId, installationId });
const personalArea = (installationId: string, ownerId: string): Area => ({ installationId, area: "personal", ownerId });
const channelArea = (scope: LibraryScope): Area => scope.scopeType === "personal"
  ? { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId }
  : { installationId: scope.installationId, area: "project", projectId: scope.projectId };

/** Evidence references as strings: "issue:PAY-1", "task:x", "attachment:x", "message:<taskId>" or "run:<callId>". */
export function referenceString(ref: Reference) { return ref.kind + ":" + ref.id; }
function parseReference(ref: string): Reference | "workflow" | null {
  const at = ref.indexOf(":");
  if (at < 1) return null;
  const kind = ref.slice(0, at), id = ref.slice(at + 1);
  if (!id) return null;
  if (kind === "message" || kind === "run") return "workflow";
  return kind === "issue" || kind === "task" || kind === "attachment" ? { kind, id } : null;
}

/**
 * The leader a report may go to now. A deployment that is not active, a leader that was removed from
 * the team or whose consent was withdrawn names nobody: no one inherits the role. A paused AI leader is
 * named but unavailable, so the person's explicit fallback applies.
 */
export function currentLeader(record: PersistedDeploymentRecord | undefined, ownerAccountId: string): ReportRecipients["leader"] {
  if (!record || record.deployment.status !== "Active") return null;
  const leader = deploymentLeader(record.deployment, ownerAccountId);
  if (!leader || leader.kind !== "ai") return leader;
  const member = record.deployment.members.find(m => !m.isHuman && m.agentId === leader.id);
  if (!member || record.agentConsents[leader.id] === false) return null;
  return leader;
}

/** Whether a stopped, paused or superseded execution still owns this report. */
export function rootState(ledger: Ledger | undefined, report: OutgoingReport, owner?: Actor): boolean | "paused" {
  if (!ledger) return report.stopEpoch === undefined || report.stopEpoch === 0;
  if (ledger.safety.stopped || (report.stopEpoch !== undefined && ledger.safety.stopEpoch !== report.stopEpoch)) return false;
  const route = report.route as ReportRouteSpec | undefined;
  const projectId = route?.kind === "room" && route.scope.area === "project" ? route.scope.projectId
    : route?.kind === "deployment" && route.scope.scopeType === "shared" ? route.scope.projectId : undefined;
  let paused = false;
  for (const control of Object.values(ledger.controls?.scopes ?? {})) {
    const t = control.target;
    const hit = t.kind === "installation" ||
      (t.kind === "area" && t.area.installationId === owner?.installationId &&
        (t.area.kind === "project" ? t.area.projectId === projectId : t.area.ownerAccountId === owner.accountId)) ||
      (t.kind === "task" && (t.taskId === report.rootTaskId || t.taskId === report.taskId)) ||
      (t.kind === "team" && !!report.deploymentId && t.teamId === report.deploymentId) ||
      (t.kind === "agent" && !!report.agentId && t.agentId === report.agentId);
    if (!hit || control.state === "active") continue;
    if (control.state === "terminated") return false;
    paused = true;
  }
  return paused ? "paused" : true;
}

/** Resolve one reporting hop. A reporting relationship never changes leadership or permissions. */
function reportingTarget(record:PersistedDeploymentRecord|undefined, owner:string, source?:string) {
  const lead=currentLeader(record,owner);
  if(!record || record.deployment.status!=="Active" || !source || source===record.deployment.leaderAgentId)return lead;
  const sender=record.deployment.members.find(m=>m.agentId===source && !m.isHuman);
  if(sender?.reportsTo===undefined)return lead;
  if(!sender.reportsTo || sender.reportsTo===source)return null;
  if(sender.reportsTo===record.deployment.leaderAgentId)return lead;
  const manager=record.deployment.members.find(m=>m.agentId===sender.reportsTo && !m.isHuman);
  if(!manager || record.agentConsents[manager.agentId]===false ||
    (manager.requiresConsent && record.agentConsents[manager.agentId]!==true))return null;
  return {id:manager.agentId,kind:"ai" as const,available:true};
}

export class StudioReportRuntime {
  constructor(private readonly store: RevisionStore, private readonly ports: ReportRuntimePorts = {},
    private readonly clock: () => number = Date.now) {}

  /** One person's delivery queue with live ports. */
  delivery(installationId: string, ownerAccountId: string): ReportDelivery {
    const owner = { installationId, accountId: ownerAccountId };
    return new ReportDelivery(this.store, {
      settings: new StudioReportingStore(this.store, this.clock),
      recipients: report => this.recipients(owner, report),
      send: (sent, source) => this.send(owner, sent, source),
      reconcile: key => this.reconcile(owner, key),
      activity: entry => this.activity(owner, entry),
      active: async report => rootState((await this.store.read<Ledger>({ installationId, area: "execution" }, "ledger"))?.value, report, owner),
      offsetMinutes: this.ports.offsetMinutes ? now => this.ports.offsetMinutes!(owner, now) : undefined
    }, this.clock);
  }

  /** Registers a report-producing event for its owner and schedules any later decision. */
  async emit(owner: Actor, report: OutgoingReport): Promise<DeliveryOutcome> {
    const delivery = this.delivery(owner.installationId, owner.accountId);
    const scope = personal(owner.installationId, owner.accountId);
    const outcome = await delivery.submit(scope, report);
    await this.schedule(owner, await delivery.nextDueAt(scope));
    return outcome;
  }

  /** The person acknowledged an incident: reminders and escalation stop. */
  async acknowledge(owner: Actor, incidentId: string, expectedVersion: number): Promise<void> {
    const scope = personal(owner.installationId, owner.accountId);
    const delivery = this.delivery(owner.installationId, owner.accountId);
    await delivery.acknowledge(scope, incidentId, owner, expectedVersion);
    await this.store.transition<Outbox, void>(personalArea(owner.installationId, owner.accountId), OUTBOX, { entries: [] }, state =>
      ({ state: { entries: state.entries.map(e => e.incidentId === incidentId && e.version === expectedVersion ? { ...e, acknowledged: true } : e) }, result: undefined }));
    await this.schedule(owner, await delivery.nextDueAt(scope, owner), true);
  }

  /** Saved settings changed: decide waiting reports again at the next run. */
  async settingsChanged(owner: Actor): Promise<void> {
    const scope = personal(owner.installationId, owner.accountId);
    const delivery = this.delivery(owner.installationId, owner.accountId);
    await delivery.settingsChanged(scope, owner);
    await this.schedule(owner, await delivery.nextDueAt(scope, owner), true);
  }

  /**
   * Reports delivered to the person, newest first, at most `limit`. Only their own, and only those whose
   * sources they can still read now: a report about an issue they lost, or cannot be checked, is left out.
   * The question is the one the delivery asked, on the stored route: a room report needs the room and the
   * person's place in it again, and a workflow reference without a room needs its own check.
   */
  async inbox(owner: Actor, limit = 50, privateReviews=false): Promise<readonly OutboxEntry[]> {
    const row = await this.store.read<Outbox>(personalArea(owner.installationId, owner.accountId), OUTBOX);
    const out: OutboxEntry[] = [];
    // One lookup per route in a listing. A room answers for any references; other routes answer for theirs.
    const asked = new Map<string, Promise<ReportRecipients | null>>();
    for (const { route, origin, requestedByOwner, ...entry } of [...(row?.value.entries ?? [])].reverse()) {
      if (out.length >= Math.max(1, Math.min(limit, 50))) break;
      const spec = route as ReportRouteSpec | undefined;
      if(privateReviews && (!requestedByOwner || origin!=="personal" || entry.acknowledged ||
        entry.destination!=="personal" || entry.recipientId!==owner.accountId || entry.ownerAccountId!==owner.accountId ||
        spec?.kind!=="room" || spec.scope.area!=="personal" || !this.asksRoom(owner,spec) ||
        out.some(other=>other.incidentId===entry.incidentId))) continue;
      // Only an answer that really comes from the room is shared between entries. An owner-only answer
      // (including a room route that falls back to it) was computed for one entry's references.
      const shared = spec?.kind === "room" && this.asksRoom(owner, spec);
      const key = JSON.stringify([route ?? null, origin ?? null, shared ? null : entry.sourceRefs]);
      let found = asked.get(key);
      if (!found) {
        found = this.recipients(owner, { sourceRefs: entry.sourceRefs, origin: origin ?? "personal", ...(route ? { route } : {}) })
          .catch(() => null);
        asked.set(key, found);
      }
      let readable = false;
      try { readable = (await found)?.permitted(owner.accountId, [...entry.sourceRefs]) === true; } catch { readable = false; }
      if (readable) out.push(entry);
    }
    return out;
  }

  /** A digest keeps delivery keys only. Every read projects them through the current private inbox. */
  async digest(owner:Actor,change?:{cadence:Cadence;expectedVersion:number}){
    const scope=personalArea(owner.installationId,owner.accountId);
    if(change){
      const nextAt=change.cadence==="off"?null:this.clock();
      await this.store.transition<Digest,void>(scope,DIGEST,inactive,state=>{
        if(state.version!==change.expectedVersion) throw Error("VERSION_CONFLICT");
        return {state:{...inactive,version:state.version+1,cadence:change.cadence,nextAt},result:undefined};
      });
      await this.schedule(owner,await this.delivery(owner.installationId,owner.accountId)
        .nextDueAt(personal(owner.installationId,owner.accountId)),true);
    }
    const row=await this.store.read<Digest>(scope,DIGEST);
    const {keys,...status}=row?.value??inactive;
    const reviews=keys.length ? await this.inbox(owner,50,true) : [];
    if(keys.length && (await this.store.read<Digest>(scope,DIGEST))?.version!==row?.version) throw Error("VERSION_CONFLICT");
    return {...status,items:reviews.filter(e=>keys.includes(e.deliveryKey)).map(e=>e.summary)};
  }

  private async refreshDigest(owner:Actor,now:number){
    const scope=personalArea(owner.installationId,owner.accountId);
    const saved=(await this.store.read<Digest>(scope,DIGEST))?.value;
    if(!saved || saved.cadence==="off" || saved.nextAt===null || saved.nextAt>now) return;
    const {settings}=await new StudioReportingStore(this.store,this.clock).get(personal(owner.installationId,owner.accountId));
    const ledger=(await this.store.read<Ledger>({installationId:owner.installationId,area:"execution"},"ledger"))?.value;
    const keys:string[]=[];
    let retry:number|null=null;
    for(const entry of await this.inbox(owner,10,true)){
      if(rootState(ledger,{...entry,eventId:entry.deliveryKey,origin:"personal"},owner)!==true) continue;
      const decision=decideReport(settings,{incidentId:entry.incidentId,eventType:entry.eventType,version:entry.version,
        severity:entry.severity,sourceRefs:[...entry.sourceRefs],createdAt:entry.at,requestedByOwner:true},
        {owner:owner.accountId,permitted:id=>id===owner.accountId},
        {now,offsetMinutes:this.ports.offsetMinutes?.(owner,now)??0});
      if(decision.action==="hold") retry=Math.min(retry??Infinity,decision.deliverAt);
      if(decision.action==="deliver") keys.push(entry.deliveryKey);
    }
    await this.store.transition<Digest,void>(scope,DIGEST,inactive,state=>{
      if(state.version!==saved.version || state.nextAt!==saved.nextAt) return {state,result:undefined};
      const nextAt=now+(state.cadence==="weekly"?7:1)*86400000;
      return {state:retry!==null && !keys.length?{...state,nextAt:retry}:{...state,nextAt,generatedAt:now,keys},result:undefined};
    });
  }

  async activityLog(owner: Actor): Promise<readonly (DeliveryOutcome & { at: number })[]> {
    return (await this.store.read<ActivityRow>(personalArea(owner.installationId, owner.accountId), "studio:report-activity:v1"))?.value.entries ?? [];
  }

  /**
   * Called by the scheduled trigger. Decides due queues, earliest first, for at most `maxOwners` people
   * and `maxIncidents` reports each. Anything left stays due and is taken by the next run, so a long
   * backlog drains over several runs instead of one unbounded loop. Returns how many reports were sent.
   */
  async tick(installationId: string, options: { maxOwners?: number; maxIncidents?: number } = {}): Promise<number> {
    const now = this.clock();
    const wake = (await this.store.read<Wake>({ installationId, area: "execution" }, WAKE))?.value ?? { owners: {} };
    const due = Object.entries(wake.owners).filter(([, at]) => at <= now).sort(([, a], [, b]) => a - b)
      .slice(0, Math.max(1, Math.min(options.maxOwners ?? 10, 50)));
    let sent = 0;
    for (const [accountId] of due) {
      const owner = { installationId, accountId };
      const scope = personal(installationId, accountId);
      const delivery = this.delivery(installationId, accountId);
      try {
        const outcomes = await delivery.reevaluate(scope, owner, options.maxIncidents ?? 20);
        sent += outcomes.filter(o => o.outcome === "delivered").length;
        await this.refreshDigest(owner,now);
        await this.schedule(owner, await delivery.nextDueAt(scope, owner), true);
      } catch {
        // Leave this person due a little later; the others still run.
        await this.schedule(owner, now + REPORT_RETRY_MS, true);
      }
    }
    return sent;
  }

  /** Earliest pending wake-up across everyone, for diagnostics and tests. */
  async nextWake(installationId: string): Promise<number | null> {
    const owners = (await this.store.read<Wake>({ installationId, area: "execution" }, WAKE))?.value.owners ?? {};
    const times = Object.values(owners);
    return times.length ? Math.min(...times) : null;
  }

  private async schedule(owner: Actor, dueAt: number | null, replace = false) {
    if(replace){
      const next=(await this.store.read<Digest>(personalArea(owner.installationId,owner.accountId),DIGEST))?.value.nextAt;
      if(next!=null) dueAt=Math.min(dueAt??Infinity,next);
    }
    await this.store.transition<Wake, void>({ installationId: owner.installationId, area: "execution" }, WAKE, { owners: {} }, state => {
      const owners = { ...state.owners };
      const prior = owners[owner.accountId];
      if (dueAt === null) { if (replace) delete owners[owner.accountId]; }
      else owners[owner.accountId] = replace || prior === undefined ? dueAt : Math.min(prior, dueAt);
      // Bounded index: when full, the latest wake-ups are dropped first; their queues are still decided on the next event.
      const entries = Object.entries(owners).sort(([, a], [, b]) => a - b).slice(0, MAX_WAKE);
      return { state: { owners: Object.fromEntries(entries) }, result: undefined };
    });
  }

  private async send(owner: Actor, sent: SentReport, source?: OutgoingReport) {
    const area = personalArea(owner.installationId, owner.accountId);
    // The transport is told first and is idempotent on the key; the outbox entry is what proves it arrived.
    await this.ports.transport?.({ ...sent, ownerAccountId: owner.accountId });
    await this.store.transition<Outbox, void>(area, OUTBOX, { entries: [] }, state => {
      if (state.entries.some(e => e.deliveryKey === sent.deliveryKey)) return { state, result: undefined };
      return { state: { entries: [...state.entries, { ...sent, ownerAccountId: owner.accountId, at: this.clock(), acknowledged: false,
        ...(source?.requestedByOwner?{requestedByOwner:true as const}:{}),
        ...(source?.route ? { route: source.route } : {}), ...(source ? { origin: source.origin } : {}) }]
        .slice(-MAX_OUTBOX) }, result: undefined };
    });
  }

  private async reconcile(owner: Actor, key: string): Promise<"delivered" | "absent" | "unknown"> {
    const row = await this.store.read<Outbox>(personalArea(owner.installationId, owner.accountId), OUTBOX);
    // The transport is idempotent on the key, so an attempt that left no outbox entry is safe to repeat.
    return row?.value.entries.some(e => e.deliveryKey === key) ? "delivered" : "absent";
  }

  private async activity(owner: Actor, entry: DeliveryOutcome & { at: number }) {
    await this.store.transition<ActivityRow, void>(personalArea(owner.installationId, owner.accountId), "studio:report-activity:v1",
      { entries: [] }, state => ({ state: { entries: [...state.entries, entry].slice(-MAX_OUTBOX) }, result: undefined }));
  }

  /** Recipients right now, from the report's own route. Never from anything the browser sent. */
  private async recipients(owner: Actor, report: Routed): Promise<ReportRecipients | null> {
    const route = report.route as ReportRouteSpec | undefined;
    if (!route || route.kind === "owner") return this.ownerOnly(owner, report);
    if (route.kind === "room") return this.roomRecipients(owner, report, route);
    if (route.kind === "deployment") return this.deploymentRecipients(owner, report, route);
    return null;
  }

  /**
   * Access of one account to a report's references when no room vouches for them. Workflow references and
   * Jira references are asked separately and both must hold. A reference kind nobody can check is refused:
   * a report that names only its own message or run proves nothing about who may read it.
   */
  private async evidence(subject: Actor, refs: readonly string[]): Promise<boolean> {
    const ask = async (port: ReportRuntimePorts["evidenceAccess"], some: readonly string[]) => {
      if (!some.length) return true;
      if (!port) return false;
      const result = await port(subject, some).catch(() => "unknown" as const);
      if (result === "unknown") throw Error(ACCESS_UNKNOWN);
      return result === true;
    };
    if (!await ask(this.ports.workflowAccess, refs.filter(r => parseReference(r) === "workflow"))) return false;
    return ask(this.ports.evidenceAccess, refs.filter(r => parseReference(r) !== "workflow"));
  }

  private async ownerOnly(owner: Actor, report: Routed): Promise<ReportRecipients> {
    const ok = await this.evidence(owner, report.sourceRefs);
    return { owner: owner.accountId, leader: null, channel: null, permitted: id => ok && id === owner.accountId };
  }

  private async readDeployment(scope: LibraryScope, deploymentId: string, room = false) {
    const state = (await this.store.read<StudioDeploymentState>(channelArea(scope), deploymentsResource))?.value;
    return state?.deployments.find(d => (room ? d.assignmentId ?? d.deployment.deploymentId : d.deployment.deploymentId) === deploymentId);
  }

  private async deploymentRecipients(owner: Actor, report: Routed, route: DeploymentRoute): Promise<ReportRecipients> {
    if (route.scope.installationId !== owner.installationId ||
        (route.scope.scopeType === "personal" && route.scope.ownerAccountId !== owner.accountId)) return this.ownerOnly(owner, report);
    const record = await this.readDeployment(route.scope, route.deploymentId);
    // A personal report never reaches a shared team's leader; only a personal team's leader works on personal work.
    const leader = report.origin === "personal" && route.scope.scopeType !== "personal" ? null : reportingTarget(record, owner.accountId, report.agentId);
    const ownerOk = await this.evidence(owner, report.sourceRefs);
    // An AI leader works within its owner's access: it may read only what the owner may read now.
    return { owner: owner.accountId, leader, channel: null,
      permitted: id => ownerOk && (id === owner.accountId || (!!leader && leader.kind === "ai" && id === leader.id)) };
  }

  /** Whether a room route is decided by the room itself rather than by the owner-only fallback. */
  private asksRoom(owner: Actor, route: RoomRoute): boolean {
    return !!this.ports.room && route.scope?.installationId === owner.installationId &&
      !(route.scope.area === "personal" && route.scope.ownerId !== owner.accountId);
  }

  private async roomRecipients(owner: Actor, report: Routed, route: RoomRoute): Promise<ReportRecipients> {
    if (!this.ports.room || !this.asksRoom(owner, route)) return this.ownerOnly(owner, report);
    let grant: RoomGrant | null;
    try { grant = await this.ports.room(owner, route); }
    catch { throw Error(ACCESS_UNKNOWN); }
    // The room is gone or the owner lost it: nobody is told, and the record says nothing it may not.
    if (!grant || !grant.current() || grant.room.id !== route.roomId || grant.scopeKey !== route.scopeKey ||
        grant.room.teamId !== route.teamId) return { owner: owner.accountId, leader: null, channel: null, permitted: () => false };
    const room = grant.room;
    const members = new Map(room.members.map(m => [m.id, m]));
    const scopeOf = route.scope.area === "personal"
      ? personal(route.scope.installationId, route.scope.ownerId)
      : { scopeType: "shared" as const, projectId: route.scope.projectId, installationId: route.scope.installationId };
    const record=await this.readDeployment(scopeOf,route.teamId,true);
    let leader=report.origin==="personal" && route.scope.area==="project" ? null :
      reportingTarget(record,owner.accountId,report.agentId);
    if(leader?.kind==="ai"){
      const direct=leader.id!==record?.deployment.leaderAgentId;
      if(members.get(leader.id)?.kind!=="agent" ||
        (direct ? !report.agentId || members.get(report.agentId)?.kind!=="agent" : room.leaderId!==leader.id))leader=null;
    }
    const humans = room.members.filter(m => m.kind === "human");
    const reads = (id: string, refs: readonly string[]) => grant!.current() && members.has(id) && refs.every(ref => {
      const parsed = parseReference(ref);
      return parsed === "workflow" || (parsed !== null && grant!.canRead(id, parsed) === true);
    });
    // Personal work never reaches a project room, whatever the producer marked it as.
    const channel = room.kind !== "dm" && (route.scope.area === "personal" || report.origin === "shared") ? room.id : null;
    return { owner: owner.accountId, leader, channel,
      permitted: (id, refs) => {
        if (channel && id === channel) return humans.length > 0 && humans.every(h => reads(h.id, refs));
        if (id === owner.accountId || (leader && id === leader.id)) return reads(id, refs);
        return false;
      } };
  }
}

// -------------------------------------------------------------------------------------------------
// Event producers. Each returns an OutgoingReport with a stable eventId so a replay is decided once.
// -------------------------------------------------------------------------------------------------

export interface WorkflowReportSource {
  readonly taskId: string;
  readonly rootTaskId: string;
  readonly teamId: string;
  readonly scope: Area;
  readonly roomId: string;
  readonly roomKind: "dm" | "team" | "project" | "meeting";
  readonly scopeKey: string;
  readonly dependencies: readonly Reference[];
  readonly stopEpoch: number;
  readonly agentId?: string;
}

const origin = (scope: Area) => scope.area === "project" ? "shared" as const : "personal" as const;

/** A /report command posted in a room. */
export function commandReport(source: WorkflowReportSource, severity: OutgoingReport["severity"], text: string, version = 1): OutgoingReport {
  return {
    eventId: "report:" + hash([source.taskId, version]), incidentId: "report:" + source.taskId, version,
    eventType: severity === "Critical" || severity === "High" ? "risk_detected" : "completion_check", severity,
    sourceRefs: ["message:" + source.taskId, ...source.dependencies.map(referenceString)],
    rootTaskId: source.rootTaskId, taskId: source.taskId, origin: origin(source.scope), channelScope: origin(source.scope),
    summary: text.slice(0, 4000), deploymentId: source.teamId, ...(source.agentId ? { agentId: source.agentId } : {}),
    stopEpoch: source.stopEpoch,
    route: { kind: "room", scope: source.scope, roomId: source.roomId, scopeKey: source.scopeKey, teamId: source.teamId }
  };
}

const workflowOutcome: Record<string, { eventType: OutgoingReport["eventType"]; severity: OutgoingReport["severity"]; text: string }> = {
  accepted: { eventType: "task_completed", severity: "Normal", text: "Delegated work was completed and accepted." },
  "review-required": { eventType: "completion_check", severity: "High", text: "Delegated work needs your review." },
  "human-review": { eventType: "completion_check", severity: "High", text: "Delegated work needs your review." },
  failed: { eventType: "analysis_failed", severity: "High", text: "Delegated work failed." },
  partial: { eventType: "completion_check", severity: "Normal", text: "Delegated work finished partially." }
};

/** A delegated workflow reached a state the owner should hear about. Null for states nobody is told about. */
export function workflowReport(source: WorkflowReportSource, status: string, version: number): OutgoingReport | null {
  const shape = workflowOutcome[status];
  if (!shape || !Number.isSafeInteger(version) || version < 0) return null;
  return {
    eventId: "workflow:" + hash([source.taskId, status, version]), incidentId: "workflow:" + source.taskId, version,
    eventType: shape.eventType, severity: shape.severity,
    sourceRefs: ["message:" + source.taskId, ...source.dependencies.map(referenceString)],
    rootTaskId: source.rootTaskId, taskId: source.taskId, origin: origin(source.scope), channelScope: origin(source.scope),
    summary: shape.text, deploymentId: source.teamId, ...(source.agentId ? { agentId: source.agentId } : {}),
    stopEpoch: source.stopEpoch,
    route: { kind: "room", scope: source.scope, roomId: source.roomId, scopeKey: source.scopeKey, teamId: source.teamId }
  };
}

/** A tracked request the owner depends on became overdue or got its reply. Refs are issue keys the owner reads. */
export function requestReport(input: { requestId: string; issueKey: string; change: "waiting_overdue" | "reply_received";
  version: number; rootTaskId?: string; deployment?: DeploymentRoute; summary: string }): OutgoingReport {
  const incidentId = "request:" + input.requestId;
  return {
    eventId: "request:" + hash([input.requestId, input.change, input.version]), incidentId, version: input.version,
    eventType: input.change, severity: input.change === "waiting_overdue" ? "High" : "Normal",
    sourceRefs: ["issue:" + input.issueKey], rootTaskId: input.rootTaskId ?? incidentId, taskId: incidentId,
    origin: "personal", summary: input.summary.slice(0, 4000),
    ...(input.deployment ? { deploymentId: input.deployment.deploymentId, route: input.deployment } : { route: { kind: "owner" } })
  };
}
