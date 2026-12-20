import { initialControlState, scopeKey } from "../domain/safety-center/controls";
import { sameArea, admitted, advanceRun, expireRunning, initialLedger, runStatus, type Event, type Job, type Ledger, type Gate } from "../domain/runs";
import { isDeepStrictEqual } from "node:util";
import type { Meter } from "../domain/budget";
import type { RevisionStore, Scope } from "./storage";

export interface Authorization extends Omit<Gate,"now"> {
  pricing?:import("./model").ModelSelection;
  guard?:{resource:string;version:number};
  current():boolean;
  execute(signal?:AbortSignal,record?:(meter:Meter)=>void):Promise<{cost:number|null;result:unknown}>;
}
export type Authority = (job:Job)=>Promise<Authorization|null>;
// Management authority is separate from every job, including Guardian and admin jobs.
export type ManagementAuthority = (action:"stop"|"resume"|"status", installationId:string) =>
  Promise<{current():boolean}|null>;

function current(grant:{current():boolean}|null) {
  try { return grant?.current() === true; } catch { return false; }
}

type Publisher = (callId:string)=>Promise<void>;
const unavailable = ():Authorization=>({
  authorized:false,approvalValid:false,inputVersion:"",maxCost:null,limits:[],current:()=>false,
  execute:async()=>{throw Error("NOT_AVAILABLE");}
});

/** Internal use only. Never accept a gate or an installation id from Bridge payloads. */
export class RunService {
  private scope:Scope;
  private readonly active = new Map<string,{epoch:number;controller:AbortController}>();
  constructor(private store:RevisionStore,installationId:string,private publish:Publisher,
    private refresh:Authority=async()=>null,private clock:()=>number=Date.now,
    private management:ManagementAuthority=async()=>null) {
    this.scope={installationId,area:"execution"};
  }

  async safetyStatus() {
    const manager = await this.management("status",this.scope.installationId);
    if (!current(manager)) throw Error("NOT_AVAILABLE");
    const record = await this.store.read<Ledger>(this.scope,"ledger");
    if (!current(manager)) throw Error("NOT_AVAILABLE");
    const {stopped,stopEpoch} = record?.value.safety ?? initialLedger().safety;
    return {stopped,stopEpoch};
  }

  private async changeSafety(type:"stop"|"resume",expectedEpoch:number) {
    const manager = await this.management(type,this.scope.installationId);
    if (!current(manager)) throw Error("NOT_AVAILABLE");
    const status = await this.store.transition(this.scope,"ledger",initialLedger(),state=>{
      if (!current(manager)) throw Error("NOT_AVAILABLE");
      if (state.safety.stopEpoch !== expectedEpoch) throw Error("VERSION_CONFLICT");
      const next = advanceRun(state,{type},{...unavailable(),now:this.clock(),authorized:true});
      const {stopped,stopEpoch} = next.safety;
      if (state.safety.stopped!==stopped) {
        const controls=state.controls ?? initialControlState(this.scope.installationId);
        const target={kind:"installation" as const};
        const key=scopeKey(target);
        const prior=controls.scopes[key];
        const now=this.clock();
        next.controls={...controls,revision:controls.revision+1,stopEpoch:controls.stopEpoch+1,
          scopes:{...controls.scopes,[key]:{target,version:(prior?.version??0)+1,
            state:stopped?"paused":"active",changedAt:now,changedBy:"installation-admin",
            stoppedAt:stopped?now:prior?.stoppedAt??null}}};
      }
      return {state:next,result:{stopped,stopEpoch}};
    });
    // Best effort in this process. Remote workers are fenced by the persisted epoch.
    if (status.stopped) {
      for (const {epoch,controller} of this.active.values()) {
        if (epoch < status.stopEpoch) controller.abort();
      }
    }
    return status;
  }

  emergencyStop(expectedEpoch:number) { return this.changeSafety("stop",expectedEpoch); }
  resume(expectedEpoch:number) { return this.changeSafety("resume",expectedEpoch); }

  private async find(callId:string) {
    const record=await this.store.read<Ledger>(this.scope,"ledger");
    const item=record?.value.jobs.find(j=>j.callId===callId);
    if (!record || !item || !admitted(record.value,item) || record.value.safety.stopped || item.stopEpoch !== record.value.safety.stopEpoch) return null;
    const {phase,result,...job}=item;
    return {job,phase,result};
  }

  // Never summarize only the readable subset of a run. Check every contributing
  // job against fresh authority and discard the snapshot if it changed during lookup.
  private async visible(matches:(job:Job)=>boolean) {
    const record=await this.store.read<Ledger>(this.scope,"ledger");
    if (!record || record.value.safety.stopped) return null;
    const jobs=record.value.jobs.filter(matches);
    if (!jobs.length || jobs.some(job=>!admitted(record.value,job) || job.stopEpoch!==record.value.safety.stopEpoch)) return null;
    const checks: Array<()=>boolean> = [];
    for (const {phase,result,...job} of jobs) {
      let grant:Authorization|null;
      try { grant=await this.refresh(structuredClone(job)); } catch { return null; }
      const allowed = () => grant?.authorized===true && grant.approvalValid===true && sameArea(record.value,job.callId,grant.area) &&
        grant.inputVersion===job.inputVersion && this.clock()<job.deadline && current(grant);
      if (!allowed()) return null;
      checks.push(allowed);
    }
    const latest=await this.store.read<Ledger>(this.scope,"ledger");
    if (latest?.version!==record.version || !checks.every(check=>check())) return null;
    return {ledger:record.value,jobs};
  }

  async read(callId:string) {
    const snapshot=await this.visible(job=>job.callId===callId);
    const item=snapshot?.jobs[0];
    if (!item) return null;
    const {phase,result,...job}=item;
    return {job,phase,result};
  }

  async status(runId:string) {
    const snapshot=await this.visible(job=>job.runId===runId);
    return snapshot ? runStatus(snapshot.ledger,runId) : "unavailable";
  }

  private async dispatch(event:Event,grant:Authorization) {
    await this.store.transition(this.scope,"ledger",initialLedger(),state=>{
      const gate:Gate={...grant,now:this.clock(),authorized:grant.authorized === true && current(grant) &&
        (!grant.area || grant.area.installationId===this.scope.installationId)};
      if (event.type==="hold" || event.type==="continue" || event.type==="cancel") {
        const job=state.jobs.find(j=>j.callId===event.callId);
        if (!job || state.safety.stopped || job.stopEpoch!==state.safety.stopEpoch ||
            job.inputVersion!==gate.inputVersion || !gate.approvalValid || job.deadline<=gate.now)
          throw Error("NOT_AVAILABLE");
      }
      const ledger=event.type==="start" ? expireRunning(state,gate.now) : state;
      return {state:advanceRun(ledger,event,gate),result:undefined};
    },grant.guard);
  }

  async enqueue(job:Job) {
    const grant=await this.refresh(job);
    if (!grant) throw Error("NOT_AVAILABLE");
    await this.dispatch({type:"enqueue",job},grant);
    // Ambiguous queue errors leave the original ID intact. Redelivery cannot start it twice.
    await this.publish(job.callId);
  }

  async control(callId:string,command:"paused"|"waiting-input"|"waiting-approval"|"cancel"|"continue") {
    const item=await this.find(callId);
    if (!item) throw Error("NOT_AVAILABLE");
    const grant=await this.refresh(item.job);
    if (!grant) throw Error("NOT_AVAILABLE");
    await this.dispatch(command==="continue" || command==="cancel" ?
      {type:command,callId} : {type:"hold",phase:command,callId},grant);
    if (command==="continue") await this.publish(callId);
  }

  // Remote workers cannot share an AbortController. Poll only while an external
  // operation is active. Commit fencing remains mandatory for non-cooperative SDKs.
  private monitor(job:Job,controller:AbortController) {
    let closed=false;
    const schedule=()=>setTimeout(async()=>{
      const live=await this.find(job.callId).catch(()=>null);
      if (closed || controller.signal.aborted) return;
      if (live?.phase!=="running" || job.deadline<=this.clock()) controller.abort();
      else timer=schedule();
    },Math.min(5000,Math.max(1,job.deadline-this.clock())));
    let timer=schedule();
    return ()=>{closed=true;clearTimeout(timer);};
  }

  async consume(callId:string) {
    const item=await this.find(callId);
    if (item?.phase==="running" && item.job.deadline<=this.clock()) {
      await this.store.transition(this.scope,"ledger",initialLedger(),state=>({
        state:expireRunning(state,this.clock()),result:undefined
      }));
      return;
    }
    if (item?.phase!=="queued") return;
    const grant=await this.refresh(item.job);
    if (!grant) {
      // Without an offline grant the only allowed mutation is parking this queued job.
      await this.store.transition(this.scope,"ledger",initialLedger(),state=>({
        state:{...state,jobs:state.jobs.map(j=>j.callId===callId && j.phase==="queued" &&
          !state.safety.stopped && state.safety.stopEpoch===j.stopEpoch ?
          {...j,phase:"waiting-input" as const}:j)},result:undefined
      }));
      return;
    }
    await this.dispatch({type:"start",callId},grant);
    const controller=new AbortController();
    this.active.set(callId,{epoch:item.job.stopEpoch,controller});
    let outcome:Event;
    try {
      // A SQL reservation can race a revocation. Reload permissions and compare
      // the effective quote before spending, then fence a concurrent remote stop.
      const fresh=await this.refresh(item.job).catch(()=>null);
      const live=await this.find(callId);
      if (live?.phase !== "running" || controller.signal.aborted || !current(grant) ||
          !fresh?.authorized || !current(fresh) || !fresh.approvalValid || fresh.appEvent ||
          fresh.userId!==grant.userId || fresh.inputVersion!==item.job.inputVersion || fresh.maxCost!==grant.maxCost ||
          !isDeepStrictEqual(fresh.pricing,grant.pricing) ||
          !isDeepStrictEqual(fresh.limits,grant.limits) || !isDeepStrictEqual(fresh.safetyLimits,grant.safetyLimits) ||
          !isDeepStrictEqual(fresh.area,grant.area) || fresh.lowPriority!==grant.lowPriority ||
          this.clock()>=item.job.deadline) {
        outcome={type:"fail",callId,cost:0,reason:"permanent"};
      } else {
        let meter:Meter|undefined;
        const close=this.monitor(item.job,controller);
        try {
          const {cost,result}=await fresh.execute(controller.signal,value=>{meter=value;});
          outcome={type:"finish",callId,cost,result:controller.signal.aborted?null:result,meter};
        } finally { close(); }
      }
    } catch {
      outcome={type:"fail",callId,cost:null,reason:"unknown"};
    }
    this.active.delete(callId);
    // Even if access disappears, retain the bill and drop the proposal.
    let latest:Authorization|null;
    try { latest=await this.refresh(item.job); } catch { latest=null; }
    try {
      await this.dispatch(outcome,latest ?? unavailable());
    } catch (error) {
      // The grant may have been revoked between refresh and guarded commit.
      if (!latest?.guard || !(error instanceof Error) || error.message!=="NOT_AVAILABLE") throw error;
      await this.dispatch(outcome,unavailable());
    }
  }
}
