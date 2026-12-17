import { advanceRun, initialLedger, type Event, type Job, type Ledger, type Gate } from "../domain/runs";
import type { RevisionStore, Scope } from "./storage";

export interface Authorization extends Omit<Gate,"now"> {
  current():boolean;
  execute():Promise<{cost:number|null;result:unknown}>;
}
export type Authority = (job:Job)=>Promise<Authorization|null>;
type Publisher = (callId:string)=>Promise<void>;
const unavailable = ():Authorization=>({
  authorized:false,approvalValid:false,inputVersion:"",maxCost:null,limits:[],current:()=>false,
  execute:async()=>{throw Error("NOT_AVAILABLE");}
});

/** Internal use only. Never accept a gate or an installation id from Bridge payloads. */
export class RunService {
  private scope:Scope;
  constructor(private store:RevisionStore,installationId:string,private publish:Publisher,
    private refresh:Authority=async()=>null,private clock:()=>number=Date.now) {
    this.scope={installationId,area:"execution"};
  }

  private async find(callId:string) {
    const record=await this.store.read<Ledger>(this.scope,"ledger");
    const item=record?.value.jobs.find(j=>j.callId===callId);
    if (!item) return null;
    const {phase,result,...job}=item;
    return {job,phase,result};
  }

  async read(callId:string) {
    const item=await this.find(callId);
    if (!item) return null;
    const grant=await this.refresh(item.job);
    if (!grant?.authorized || !grant.current() || grant.inputVersion!==item.job.inputVersion) return null;
    return item;
  }

  private async dispatch(event:Event,grant:Authorization) {
    await this.store.transition(this.scope,"ledger",initialLedger(),state=>{
      const gate:Gate={...grant,now:this.clock(),authorized:grant.authorized && grant.current()};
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
        state:{...state,jobs:state.jobs.map(j=>j.callId===callId && j.phase==="queued" ?
          {...j,phase:"waiting-input" as const}:j)},result:undefined
      }));
      return;
    }
    await this.dispatch({type:"start",callId},grant);
    let outcome:Event;
    try {
      if (!grant.current()) throw Error("REVOKED");
      const {cost,result}=await grant.execute();
      outcome={type:"finish",callId,cost,result};
    } catch {
      outcome={type:"fail",callId,cost:null,reason:"unknown"};
    }
    // Even if access disappears, retain the bill and drop the proposal.
    const latest=await this.refresh(item.job).catch(()=>null);
    await this.dispatch(outcome,latest ?? unavailable());
  }
}
