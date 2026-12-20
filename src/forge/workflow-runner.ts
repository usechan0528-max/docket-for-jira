import {productionRelayRuntime} from "./production-relay";
import {channelGeneration} from "./channel-controls";
import {createHash} from "node:crypto";
import type {Ledger} from "../domain/runs";
import {channelSnapshot,type ChannelPorts} from "./channels";
import type {RuntimeProvider} from "./command-router";
import {MessengerWorkflow} from "./messenger-workflow";
import type {RevisionStore,Scope} from "./storage";

type Area=Exclude<Scope,{area:"execution"}>;
type Actor=Parameters<RuntimeProvider>[0];
type Ticket={actor:Actor;scope:Area;location:Parameters<RuntimeProvider>[1];callId:string};
type Publication={ticket:Ticket;published:boolean};
const key=({actor,scope,location,callId}:Ticket)=>createHash("sha256").update(JSON.stringify([
  actor.installationId,actor.accountId,scope.area,scope.area==="personal"?scope.ownerId:scope.projectId,
  location.scopeKey,location.roomId,location.messageId,callId
])).digest("hex");
const ledger=(installationId:string)=>({installationId,area:"execution" as const});

export interface WorkflowPorts {
  runtime:RuntimeProvider;
  productionRelay?:(installationId:string)=>import("./reply-access").RelayAccess|undefined;
  reportEvents?:import("./messenger-workflow").WorkflowRuntime["reportEvents"];
  sources?:(scope:Area)=>ChannelPorts["sources"];
  publish:(ticket:string)=>Promise<void>;
  access:ChannelPorts["access"];
  account:(actor:Actor)=>Promise<boolean>;
}

async function verifiedRoom(store:RevisionStore,scope:Area,actor:Actor,location:Ticket["location"],ports:WorkflowPorts) {
  const recheck=()=>scope.area==="personal" ? ports.account(actor) :
    ports.access({...actor,projectId:scope.projectId});
  const snapshot=await channelSnapshot(store,scope,actor,recheck,{
    workflowOnly:true,access:ports.access,roomId:location.roomId,scopeKey:location.scopeKey,
    sources:ports.sources?.(scope)
  });
  const grant=await snapshot?.live(actor,location.roomId);
  if(!grant?.current() || !grant.canSend) return null;
  for(const member of grant.room.members) {
    if(member.kind!=="human" || member.id===actor.accountId) continue;
    if(scope.area!=="project" || !await ports.access({
      installationId:scope.installationId,accountId:member.id,projectId:scope.projectId
    })) return null;
  }
  return grant;
}

export function workflowProvider(store:RevisionStore,scope:Area,ports:WorkflowPorts):RuntimeProvider {
  return async(actor,location)=>{
    if(actor.installationId!==scope.installationId ||
       (scope.area==="personal" && actor.accountId!==scope.ownerId)) return null;
    const standard=await ports.runtime(actor,location,scope);
    const production=scope.area==="personal" ? ports.productionRelay?.(scope.installationId) : undefined;
    if(!standard && !production) return null;
    const refresh=()=>verifiedRoom(store,scope,actor,location,ports);
    const room=await refresh();
    if(!room) return null;
    const runtime=production ? await productionRelayRuntime(store,actor,location,room,production,refresh,ports.reportEvents)
      ?? standard : standard;
    if(!runtime?.current()) return null;
    const send=async(callId:string,recover:boolean)=>{
      const ticket={actor,scope,location,callId};
      const id=key(ticket);
      const area=ledger(scope.installationId);
      const resource="workflow:"+id;
      if(recover){
        const old=(await store.read<Publication>(area,resource))?.value;
        if(!old || old.published || key(old.ticket)!==id || !runtime.current()) return;
      } else {
        await store.transition<Publication|null,void>(area,resource,null,old=>{
          if(old && key(old.ticket)!==id) throw Error("NOT_AVAILABLE");
          return {state:old??{ticket,published:false},result:undefined};
        });
      }
      // A transport timeout can happen after acceptance. Retry once under the same claim.
      try { await ports.publish(id); }
      catch {
        const room=await verifiedRoom(store,scope,actor,location,ports);
        const state=(await store.read<Ledger>(area,"ledger"))?.value;
        const job=state?.jobs.find(item=>item.callId===callId);
        if(!room?.current() || !runtime.current() || !job || job.phase!=="queued" ||
           job.deadline<=Date.now() || job.stopEpoch!==state?.safety.stopEpoch ||
           job.teamId!==room.room.teamId || !channelGeneration(state,room,job.taskId)) throw Error("NOT_AVAILABLE");
        await ports.publish(id);
      }
      await store.transition<Publication|null,void>(area,resource,null,old=>{
        if(!old || key(old.ticket)!==id) throw Error("NOT_AVAILABLE");
        return {state:{...old,published:true},result:undefined};
      });
    };
    return {...runtime,publish:callId=>send(callId,false),recover:callId=>send(callId,true)};
  };
}

export async function consumeWorkflow(store:RevisionStore,installationId:string,id:unknown,ports:WorkflowPorts) {
  if(typeof id!=="string" || !/^[a-f0-9]{64}$/.test(id)) return;
  const ticket=(await store.read<Publication>(ledger(installationId),"workflow:"+id))?.value.ticket;
  if(!ticket || key(ticket)!==id || ticket.scope.installationId!==installationId ||
    ticket.actor.installationId!==installationId) return;
  const {scope,actor,location,callId}=ticket;
  const runtime=await workflowProvider(store,scope,ports)(actor,location);
  if(!runtime) return;
  const service=new MessengerWorkflow(store,async(subject,roomId)=>{
    if(roomId!==location.roomId || subject.accountId!==actor.accountId ||
       subject.installationId!==installationId) return null;
    return verifiedRoom(store,scope,actor,location,ports);
  },Date.now,runtime);
  try {
    try {
      await service.dispatch(actor,location,"consume",callId);
    } catch(error) {
      if(!(error instanceof Error) || error.message!=="INVALID_TRANSITION") throw error;
      const current=await store.read<Ledger>(ledger(installationId),"ledger");
      const job=current?.value.jobs.find(item=>item.callId===callId);
      if(!job || job.phase==="queued") throw error;
      return;
    }
    const result=await service.dispatch(actor,location,"collect",callId);
    if(result && "pending" in result) {
      for(const next of result.pending) await service.dispatch(actor,location,"enqueue",next);
    }
  } catch(error) {
    // Superseded claims, duplicate deliveries and cancelled runs are never retried as new jobs.
    if(error instanceof Error && ["NOT_READY","NOT_AVAILABLE","STALE_INTENT","STOPPED",
      "UNSETTLED","REVIEW_REQUIRED","HELD","BUDGET_EXHAUSTED","LOW_PRIORITY_HELD"].includes(error.message)) return;
    throw error;
  }
}
