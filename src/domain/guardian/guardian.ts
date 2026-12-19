import { createHash } from "node:crypto";
import { modeRank } from "./policy.js";
import { InMemoryGuardianStore } from "./store.js";
import { triage } from "./triage.js";
import {
  areaKey, GUARDIAN_MODES, type Area, type CallerContext, type Clock, type EffectiveGuardianPolicy,
  type GuardianAccessPort, type GuardianBudgetPort, type GuardianDecision, type GuardianHealth, type GuardianOutcome,
  type GuardianRecord, type GuardianResult, type GuardianReviewer, type GuardianStore, type HoldReason,
  type IncidentEvent, type IncidentSignal, type Recommendation, type ReviewerInput, type SafetyAction,
  type SafetyEnginePort
} from "./types.js";

/** Server-only guard bound to the original controls and policy of one incident. */
interface ReviewGuard {
  controlVersion:string;
  check():Promise<HoldReason|null>;
}

export interface GuardianDeps {
  reviewer: GuardianReviewer;
  budget: GuardianBudgetPort;
  safety: SafetyEnginePort;
  access: GuardianAccessPort;
  clock: Clock;
  store?: GuardianStore;
}

export interface GuardianStats {
  modelCalls: number;
  reused: number;
  humanReviews: number;
  skipped: number;
  consecutiveFailures: number;
  isolated: boolean;
}

export interface GuardianSummary {
  aiReviews: number;
  humanReviews: number;
  /** Settled Guardian cost in micro-units. Unknown costs are counted separately, not as 0. */
  aiCost: number;
  unknownCostReviews: number;
  warnings: number;
}

const ACTION: Record<Recommendation, SafetyAction> = {
  observe: "record", alert: "alert", intervene: "request_stop", protect: "request_isolation"
};
const WARNINGS = new Set<string>(["alert", "intervene", "protect"]);
const HOUR = 3_600_000;
const MAX_EXCERPT = 2_000;
const MAX_REASON = 1_000;

export function actionFor(recommendation: Recommendation): SafetyAction {
  return ACTION[recommendation];
}

class Timeout extends Error {}

/**
 * Event-driven Guardian (P18). It is the only component that may call the Guardian model,
 * and it does so at most once per incident version and trigger, under a separate budget
 * sub-limit, concurrency cap and time limit. It returns recommendations only; enforcement
 * belongs to the injected Safety Engine port. Every failure degrades to human review and
 * leaves the P16 rule verdict untouched.
 */
export class Guardian {
  private readonly store: GuardianStore;
  private readonly inFlight = new Map<string, Promise<GuardianResult>>();
  private readonly activeCalls = new Set<string>();
  private readonly stopEpochs = new Map<string, number>();
  private running = 0;
  private health: GuardianHealth | null = null;
  private readonly counters = { modelCalls: 0, reused: 0, humanReviews: 0, skipped: 0 };

  constructor(private readonly deps: GuardianDeps) {
    this.store = deps.store ?? new InMemoryGuardianStore();
  }

  stats(): GuardianStats {
    const health = this.health ?? { consecutiveFailures: 0, isolated: false, isolatedAt: null };
    return { ...this.counters, consecutiveFailures: health.consecutiveFailures, isolated: health.isolated };
  }

  /** Only a Jira administrator may return an isolated Guardian to service. */
  resetIsolation(ctx: CallerContext): { ok: true } | { ok: false; code: "NOT_AVAILABLE" } {
    if (ctx.jiraAdmin !== true) return { ok: false, code: "NOT_AVAILABLE" };
    this.health = { consecutiveFailures: 0, isolated: false, isolatedAt: null };
    this.store.setHealth(this.health).catch(() => undefined);
    return { ok: true };
  }

  records(area: Area): Promise<GuardianRecord[]> {
    return this.store.listRecords(area);
  }

  async summary(area: Area): Promise<GuardianSummary> {
    const records = await this.store.listRecords(area);
    const reviewed = records.filter(r => r.kind === "reviewed");
    return {
      aiReviews: reviewed.length,
      humanReviews: records.filter(r => r.kind === "human_review").length,
      aiCost: reviewed.reduce((sum, r) => sum + (r.cost ?? 0), 0),
      unknownCostReviews: records.filter(r => r.cost === null && (r.kind === "reviewed" || r.reason === "timeout"
        || r.reason === "model_error" || r.reason === "invalid_output")).length,
      warnings: reviewed.filter(r => r.recommendation !== null && WARNINGS.has(r.recommendation)).length
    };
  }

  /** Reviews one incident version under the effective policy of its area. */
  reviewIncident(event: IncidentEvent, policy: EffectiveGuardianPolicy, guard?:ReviewGuard): Promise<GuardianResult> {
    const ruleOutcome = event.ruleOutcome;
    const done = (outcome: GuardianOutcome): GuardianResult => ({ ruleOutcome, outcome });
    if (!event || !event.area || areaKey(event.area) !== areaKey(policy.area)) {
      this.counters.humanReviews += 1;
      return Promise.resolve(done({ kind: "human_review", reason: "policy_mismatch" }));
    }
    const route = triage(event, policy);
    if (route.route === "skip") {
      this.counters.skipped += 1;
      return Promise.resolve(done({ kind: "skipped", reason: route.reason }));
    }
    const area = event.area;
    if (this.stopped(area)) return this.hold(event, "emergency_stop");
    // Permission is checked before any reuse; a changed version produces a new key.
    const permissionVersion = this.readPermissionVersion(area, event);
    if (!permissionVersion) return this.hold(event, "access_unavailable");
    const evidence = (Array.isArray(event.evidence) ? event.evidence : [])
      .filter(e => e.visibility === "shared")
      .map(e => ({ sourceId: e.sourceId, revision: e.revision, excerpt: String(e.excerpt).slice(0, MAX_EXCERPT) }))
      .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
    if (evidence.length === 0) return this.hold(event, "no_shareable_evidence");

    const key = JSON.stringify([areaKey(area), event.incidentId, event.version, event.evidenceVersion,
      policy.version, permissionVersion, ...(guard?.controlVersion ? [guard.controlVersion] : []), event.rootTaskId, event.taskId, event.teamId, event.agentId,
      createHash("sha256").update(JSON.stringify([event.ruleId,event.ruleOutcome,route.signals,evidence,policy.mode,policy.sensitivity,policy.extraRules])).digest("hex")]);
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const work = this.run(event, policy, route.trigger, route.signals, evidence, permissionVersion, key, guard)
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, work);
    return work;
  }

  private async run(event: IncidentEvent, policy: EffectiveGuardianPolicy, trigger: "auto" | "explicit",
                    signals: IncidentSignal[], evidence: ReviewerInput["evidence"], permissionVersion: string,
                    key: string, guard?:ReviewGuard): Promise<GuardianResult> {
    const area = event.area;
    const startEpoch = this.stopEpoch(area);
    const cached = await this.store.getDecision(area, key);
    const denied=await guard?.check();
    if(denied) return this.hold(event,denied);
    if (this.isStoppedSince(area, startEpoch)) return this.hold(event, "emergency_stop");
    if (this.readPermissionVersion(area, event) !== permissionVersion) return this.hold(event, "access_unavailable");
    if (cached) {
      this.counters.reused += 1;
      return { ruleOutcome: event.ruleOutcome,
        outcome: { kind: "reviewed", reused: true, decision: cached, enforcement: { submitted: false, accepted: false } } };
    }
    const health = await this.loadHealth();
    if (health.isolated) return this.hold(event, "guardian_isolated");
    if (await this.store.attempts(area, event.incidentId, event.version, trigger) >= 1) {
      return this.hold(event, "review_limit");
    }
    if (this.isStoppedSince(area, startEpoch)) return this.hold(event, "emergency_stop");
    if (this.readPermissionVersion(area, event) !== permissionVersion) return this.hold(event, "access_unavailable");
    const callId = this.callIdFor(area, event, trigger);
    // Fence duplicate concurrent dispatches sharing (area, incidentId, version, trigger)
    // even when their cache keys differ (e.g. different evidence/policy/permission versions).
    if (this.activeCalls.has(callId)) return this.hold(event, "review_limit");
    if (this.running >= policy.limits.maxConcurrent) return this.hold(event, "concurrency_limit");
    // The slot is taken synchronously so concurrent incidents cannot both pass the check.
    this.activeCalls.add(callId);
    this.running += 1;
    let release:(()=>Promise<void>)|null=null;
    try {
      if(this.store.acquireSlot){
        release=await this.store.acquireSlot(callId,policy.limits.maxConcurrent);
        if(!release) return this.hold(event,"concurrency_limit");
        if(await this.store.attempts(area,event.incidentId,event.version,trigger)>=1)
          return this.hold(event,"review_limit");
        if((await this.loadHealth()).isolated) return this.hold(event,"guardian_isolated");
      }
      return await this.dispatch(event, policy, trigger, signals, evidence, permissionVersion, key, callId, startEpoch, guard,
        call=>{
          const held=release;
          release=null;
          if(held) void call.then(held,held).catch(()=>undefined);
        });
    } finally {
      if(release) await release().catch(()=>undefined);
      this.activeCalls.delete(callId);
      this.running -= 1;
    }
  }

  private async dispatch(event: IncidentEvent, policy: EffectiveGuardianPolicy, trigger: "auto" | "explicit",
                         signals: IncidentSignal[], evidence: ReviewerInput["evidence"], permissionVersion: string,
                         key: string, callId: string, startEpoch: number, guard:ReviewGuard|undefined, holdUntil:(call:Promise<unknown>)=>void): Promise<GuardianResult> {
    const { reviewer, budget, clock } = this.deps;
    const area = event.area;
    const input: ReviewerInput = deepFreeze({
      incidentId: event.incidentId,
      incidentVersion: event.version,
      ruleId: event.ruleId ?? null,
      signals: [...signals],
      policy: { mode: policy.mode, sensitivity: policy.sensitivity, extraRules: [...policy.extraRules] },
      evidence
    });
    let quote: number | null;
    try {
      quote = reviewer.quote(input);
    } catch {
      quote = null;
    }
    if (!isCost(quote)) return this.hold(event, "unpriced");
    if (quote > policy.limits.maxCostPerReview) return this.hold(event, "over_review_cap");

    const beforeReserve=await guard?.check();
    if(beforeReserve) return this.hold(event,beforeReserve);
    if (this.isStoppedSince(area, startEpoch)) return this.hold(event, "emergency_stop");
    if (this.readPermissionVersion(area, event) !== permissionVersion) return this.hold(event, "access_unavailable");
    let reservation: { ok: boolean };
    try {
      reservation = await budget.reserve({
        callId, rootTaskId: event.rootTaskId, area: structuredClone(area), maxCost: quote, now: clock.now(), guardian: true
      });
    } catch {
      reservation = { ok: false };
    }
    if (!reservation?.ok) return this.hold(event, "budget_unavailable");
    try {
      await this.store.addAttempt(area, event.incidentId, event.version, trigger);
    } catch {
      await this.releaseBudget(callId);
      return this.hold(event, this.isStoppedSince(area, startEpoch) ? "emergency_stop" : "model_error");
    }
    const beforeCall=await guard?.check();
    if(beforeCall){
      await this.releaseBudget(callId);
      return this.hold(event,beforeCall);
    }
    if (this.isStoppedSince(area, startEpoch)) {
      await this.releaseBudget(callId);
      return this.hold(event, "emergency_stop");
    }
    if (this.readPermissionVersion(area, event) !== permissionVersion) {
      await this.releaseBudget(callId);
      return this.hold(event, "access_unavailable");
    }

    this.counters.modelCalls += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const call = Promise.resolve().then(() => reviewer.review(input));
    let response: { output: unknown; actualCost: number | null };
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Timeout()), policy.limits.timeoutMs);
      });
      response = await Promise.race([call, timeout]);
    } catch (error) {
      await this.settleBudget(callId, null);
      if (error instanceof Timeout) {
        holdUntil(call);
        // A late response is never used, but its metered cost is still reconciled.
        call.then(late => { if (isCost(late?.actualCost)) return this.settleBudget(callId, late.actualCost); }, () => undefined);
        return this.fail(event, policy, "timeout");
      }
      return this.fail(event, policy, "model_error");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    const cost = isCost(response?.actualCost) ? response.actualCost : null;
    await this.settleBudget(callId, cost);
    const afterCall=await guard?.check();
    if(afterCall) return this.hold(event,afterCall);
    // Responses that arrive after an Emergency Stop or permission/evidence revocation are discarded.
    if (this.isStoppedSince(area, startEpoch)) return this.hold(event, "emergency_stop");
    if (this.readPermissionVersion(area, event) !== permissionVersion) return this.hold(event, "access_unavailable");
    const parsed = parseOutput(response?.output, new Set(evidence.map(e => e.sourceId)));
    if (!parsed) return this.fail(event, policy, "invalid_output");

    const recommendation = parsed.recommendation === "none" ? "none"
      : (GUARDIAN_MODES[Math.min(modeRank(parsed.recommendation), modeRank(policy.mode))] as Recommendation);
    const decision: GuardianDecision = {
      reviewId: callId, key, incidentId: event.incidentId, incidentVersion: event.version,
      recommendation, proposed: parsed.recommendation, reason: parsed.reason, sourceIds: parsed.sourceIds,
      policyVersion: policy.version, permissionVersion, modelVersion: reviewer.modelVersion, trigger,
      decidedAt: clock.now(), cost
    };
    await this.store.putDecision(area, key, decision);
    await this.updateHealth(current=>({...current,consecutiveFailures:0}));
    await this.store.appendRecord({
      area: structuredClone(area), incidentId: event.incidentId, incidentVersion: event.version,
      rootTaskId: event.rootTaskId, at: clock.now(), kind: "reviewed", reason: null, recommendation, cost
    });
    await this.checkWarningStorm(area, policy);

    let enforcement = { submitted: false, accepted: false } as { submitted: boolean; accepted: boolean; reason?: string };
    const beforeEffect=await guard?.check();
    if(beforeEffect) return this.hold(event,beforeEffect);
    if (recommendation !== "none") {
      if (this.isStoppedSince(area, startEpoch)) return this.hold(event, "emergency_stop");
      if (this.readPermissionVersion(area, event) !== permissionVersion) return this.hold(event, "access_unavailable");
      try {
        const verdict = this.deps.safety.submit({
          reviewId: callId, incidentId: event.incidentId, incidentVersion: event.version, area: structuredClone(area),
          teamId: event.teamId, agentId: event.agentId, taskId: event.taskId, rootTaskId: event.rootTaskId,
          action: ACTION[recommendation], reason: parsed.reason, sourceIds: [...parsed.sourceIds]
        });
        enforcement = { submitted: true, accepted: verdict?.accepted === true,
          ...(verdict?.reason ? { reason: String(verdict.reason) } : {}) };
      } catch {
        enforcement = { submitted: true, accepted: false, reason: "SAFETY_UNAVAILABLE" };
      }
    }
    return { ruleOutcome: event.ruleOutcome, outcome: { kind: "reviewed", reused: false, decision, enforcement } };
  }

  private callIdFor(area: Area, event: IncidentEvent, trigger: "auto" | "explicit"): string {
    return "guardian:" + JSON.stringify([areaKey(area), event.incidentId, event.version, trigger]);
  }

  private readPermissionVersion(area: Area, event: IncidentEvent): string | null {
    try {
      const value = this.deps.access.permissionVersion(area, event);
      return typeof value === "string" && value ? value : null;
    } catch {
      return null;
    }
  }

  private async releaseBudget(callId: string): Promise<void> {
    try {
      await this.deps.budget.release(callId);
    } catch {
      // Fail closed even if releasing an unsent reservation throws.
    }
  }

  /** A failed settlement leaves the reservation in place for reconciliation; never charge twice. */
  private async settleBudget(callId: string, cost: number | null): Promise<void> {
    try {
      await this.deps.budget.settle(callId, cost);
    } catch {
      // The reservation stays held or unknown until the ledger is reconciled.
    }
  }

  private stopEpoch(area: Area): number {
    return this.stopEpochs.get(areaKey(area)) ?? 0;
  }

  private isStoppedSince(area: Area, startEpoch: number): boolean {
    return this.stopped(area) || this.stopEpoch(area) !== startEpoch;
  }

  private stopped(area: Area): boolean {
    const k = areaKey(area);
    let halted: boolean;
    try {
      halted = this.deps.safety.isStopped(area) !== false;
    } catch {
      halted = true;
    }
    if (halted) this.stopEpochs.set(k, (this.stopEpochs.get(k) ?? 0) + 1);
    return halted;
  }

  private async hold(event: IncidentEvent, reason: HoldReason): Promise<GuardianResult> {
    this.counters.humanReviews += 1;
    await this.store.appendRecord({
      area: structuredClone(event.area), incidentId: event.incidentId, incidentVersion: event.version,
      rootTaskId: event.rootTaskId, at: this.deps.clock.now(), kind: "human_review", reason,
      recommendation: null, cost: null
    });
    return { ruleOutcome: event.ruleOutcome, outcome: { kind: "human_review", reason } };
  }

  private async fail(event: IncidentEvent, policy: EffectiveGuardianPolicy,
                     reason: "timeout" | "model_error" | "invalid_output"): Promise<GuardianResult> {
    const now=this.deps.clock.now();
    await this.updateHealth(health=>{
      const failures = health.consecutiveFailures + 1;
      const isolate = failures >= policy.limits.isolateAfterFailures;
      return {consecutiveFailures:failures, isolated:health.isolated || isolate,
        isolatedAt:health.isolatedAt ?? (isolate ? now : null)};
    });
    return this.hold(event, reason);
  }

  private async checkWarningStorm(area: Area, policy: EffectiveGuardianPolicy) {
    const since = this.deps.clock.now() - HOUR;
    const warnings = (await this.store.listRecords(area)).filter(r =>
      r.kind === "reviewed" && r.at > since && r.recommendation !== null && WARNINGS.has(r.recommendation)).length;
    if (warnings >= policy.limits.isolateAfterAlerts) {
      const now=this.deps.clock.now();
      await this.updateHealth(health=>({...health,isolated:true,isolatedAt:health.isolatedAt??now}));
    }
  }

  private async loadHealth(): Promise<GuardianHealth> {
    if (!this.health || this.store.updateHealth) this.health = await this.store.health();
    return { ...this.health };
  }

  private async updateHealth(reduce:(current:GuardianHealth)=>GuardianHealth) {
    if(this.store.updateHealth){
      this.health=await this.store.updateHealth(reduce);
      return;
    }
    this.health=reduce(await this.loadHealth());
    await this.store.setHealth(this.health);
  }
}

function isCost(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Validates untrusted model output. Citations must be shared evidence supplied in the input. */
function parseOutput(value: unknown, allowed: ReadonlySet<string>):
    { recommendation: Recommendation | "none"; reason: string; sourceIds: string[] } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { recommendation, reason, sourceIds } = value as Record<string, unknown>;
  if (recommendation !== "none" && !(typeof recommendation === "string"
    && (GUARDIAN_MODES as readonly string[]).includes(recommendation) && recommendation !== "off")) return null;
  if (typeof reason !== "string" || !reason.trim() || reason.length > MAX_REASON) return null;
  if (!Array.isArray(sourceIds) || sourceIds.length === 0) return null;
  if (!sourceIds.every(id => typeof id === "string" && allowed.has(id))) return null;
  if (new Set(sourceIds).size !== sourceIds.length) return null;
  return { recommendation: recommendation as Recommendation | "none", reason: reason.trim(), sourceIds: [...sourceIds] as string[] };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
