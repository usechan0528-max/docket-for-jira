import { advanceRun, initialLedger, runStatus, type Event, type Job, type Ledger, type Gate } from "../domain/runs";
import type { RevisionStore, Scope } from "./storage";

export interface Authorization extends Omit<Gate,"now"> {
  current():boolean;
  execute(signal?:AbortSignal):Promise<{cost:number|null;result:unknown}>;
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
    if (!record || !item || record.value.safety.stopped || item.stopEpoch !== record.value.safety.stopEpoch) return null;
    const {phase,result,...job}=item;
    return {job,phase,result};
  }

  // Never summarize only the readable subset of a run. Check every contributing
  // job against fresh authority and discard the snapshot if it changed during lookup.
  private async visible(matches:(job:Job)=>boolean) {
    const record=await this.store.read<Ledger>(this.scope,"ledger");
    if (!record || record.value.safety.stopped) return null;
    const jobs=record.value.jobs.filter(matches);
    if (!jobs.length || jobs.some(job=>job.stopEpoch!==record.value.safety.stopEpoch)) return null;
    const checks: Array<()=>boolean> = [];
    for (const {phase,result,...job} of jobs) {
      let grant:Authorization|null;
      try { grant=await this.refresh(structuredClone(job)); } catch { return null; }
      const allowed = () => grant?.authorized===true && grant.approvalValid===true &&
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
      const gate:Gate={...grant,now:this.clock(),authorized:grant.authorized === true && current(grant)};
      if (event.type==="hold" || event.type==="continue" || event.type==="cancel") {
        const job=state.jobs.find(j=>j.callId===event.callId);
        if (!job || state.safety.stopped || job.stopEpoch!==state.safety.stopEpoch ||
            job.inputVersion!==gate.inputVersion || !gate.approvalValid || job.deadline<=gate.now)
          throw Error("NOT_AVAILABLE");
      }
      return {state:advanceRun(state,event,gate),result:undefined};
    });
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

  async consume(callId:string) {
    const item=await this.find(callId);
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
      const live=await this.find(callId);
      if (live?.phase !== "running" || controller.signal.aborted || !current(grant) ||
          !grant.approvalValid || grant.inputVersion!==item.job.inputVersion ||
          this.clock()>=item.job.deadline) {
        outcome={type:"fail",callId,cost:0,reason:"permanent"};
      } else {
        const {cost,result}=await grant.execute(controller.signal);
        outcome={type:"finish",callId,cost,result};
      }
    } catch {
      outcome={type:"fail",callId,cost:null,reason:"unknown"};
    }
    this.active.delete(callId);
    // Even if access disappears, retain the bill and drop the proposal.
    let latest:Authorization|null;
    try { latest=await this.refresh(item.job); } catch { latest=null; }
    await this.dispatch(outcome,latest ?? unavailable());
  }
}
