import {createHash,randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {z} from "zod";
import {advanceRun,initialLedger,type Ledger,type Gate} from "../domain/runs";
import {quoteCost,type BudgetLimit,type Meter} from "../domain/budget";
import {DEFAULT_LIMITS,stageLeaseMs,type JiraReader,type ReleaseTask} from "../domain/release-team";
import {admit} from "../domain/safety-center/controls";
import type {Caller} from "./hosts/common";
import {releaseReviewWorker,type BudgetLedger,type ReviewJob,type ReviewQueue,type ReviewModelPort,type WorkerOutcome} from "./hosts/release-review";
import {ReleaseTeamStore} from "./release-store";
import type {RevisionStore} from "./storage";

export const REVIEW_QUEUE="docket-reviews";
const ticketSchema=z.strictObject({key:z.string().regex(/^[a-f0-9]{64}$/),version:z.number().int().positive()});
type Ticket=z.infer<typeof ticketSchema>;
type Entry={job:ReviewJob;projectId:string;teamId:string;version:number;epoch:number;created:number;deadline:number;
  claimedAt?:number;resumedAt?:number;status:"queued"|"claimed"|"parked"|"done"};
type Actor=Pick<Caller,"installationId"|"accountId"|"projectId">;
const scope=(installationId:string)=>({installationId,area:"execution" as const});
const keyOf=(actor:Actor,id:string)=>createHash("sha256").update(JSON.stringify([
  actor.installationId,actor.accountId,actor.projectId,id
])).digest("hex");
const resource=(key:string)=>"review-ticket:"+key;
const reject=():never=>{throw Error("NOT_AVAILABLE");};
export async function publishReview(ticket:Ticket,delayInSeconds=0){
  const {Queue}=await import("@forge/events");
  await new Queue({key:REVIEW_QUEUE}).push({body:ticket,delayInSeconds,concurrency:{key:"docket-execution",limit:2}});
}
function permitted(ledger:Ledger,entry:Entry){
  if(ledger.safety.stopped || ledger.safety.stopEpoch!==entry.epoch || entry.deadline<=Date.now()) return false;
  const {installationId,ownerAccountId,taskId}=entry.job;
  const controls=ledger.controls;
  if(!controls) return true;
  return ["pm","qa"].every(agentId=>[
    {kind:"personal" as const,installationId,ownerAccountId},
    {kind:"project" as const,installationId,projectId:entry.projectId}
  ].every(area=>admit(controls,{area,agentId,taskId,teamId:entry.teamId,enqueuedAt:entry.created}).ok));
}

async function mark(store:RevisionStore,site:string,ticket:Ticket,status:Entry["status"],claimedAt?:number){
  return store.transition<Entry|null,Entry>(scope(site),resource(ticket.key),null,current=>{
    if(!current || current.claimedAt!==claimedAt || current.version!==ticket.version || (current.status!=="claimed" &&
      !(current.status==="queued" && status==="parked"))) return reject();
    const state={...current,status};
    return {state,result:state};
  });
}

export function reviewQueue(store:RevisionStore,caller:Actor,send=publishReview):ReviewQueue {
  const {installationId:site,accountId,projectId}=caller;
  const read=async(id:string)=>(await store.read<Entry>(scope(site),resource(keyOf(caller,id))))?.value;
  async function issue(job:ReviewJob,status:"queued"|"parked"){
    if(!projectId || job.installationId!==site || accountId!==job.ownerAccountId || job.taskId!==job.rootTaskId) return reject();
    const task=await new ReleaseTeamStore(store,caller).getTask(site,job.taskId);
    if(!task || task.state!=="working" || task.projectId!==projectId || task.ownerAccountId!==accountId) return reject();
    const ticket={key:keyOf(caller,task.taskId),version:task.version};
    const ledger=(await store.read<Ledger>(scope(site),"ledger"))?.value ?? initialLedger();
    const created=Date.parse(task.createdAt);
    if(!Number.isSafeInteger(created)) return reject();
    const entry:Entry={job,projectId,teamId:task.teamId,version:task.version,created,deadline:created+86400000,
      epoch:ledger.safety.stopEpoch,status};
    const queued=await store.transition<Entry|null,boolean>(scope(site),resource(ticket.key),null,old=>{
      if(old && old.version>=task.version) return {state:old,result:false};
      if(!permitted(ledger,entry) || (old && old.epoch!==entry.epoch)) entry.status="parked";
      return {state:entry,result:entry.status==="queued"};
    });
    if(queued) try {await send(ticket);} catch {
      await mark(store,site,ticket,"parked");
    }
  }
  // A parked ticket has no pending delivery. Only its owner can ask for one more, and only while
  // the stop epoch, deadline and controls that applied when it was queued still hold.
  async function resume(installation:string,id:string){
    if(installation!==site || !projectId) return false;
    const task=await new ReleaseTeamStore(store,caller).getTask(site,id);
    if(!task || task.state!=="working" || task.projectId!==projectId || task.ownerAccountId!==accountId) return false;
    const key=keyOf(caller,task.taskId);
    const ledger=(await store.read<Ledger>(scope(site),"ledger"))?.value ?? initialLedger();
    const lease=stageLeaseMs(DEFAULT_LIMITS);
    const now=Date.now();
    const ticket=await store.transition<Entry|null,(Ticket&{delay:number})|null>(scope(site),resource(key),null,old=>{
      if(!old || !permitted(ledger,old)) return {state:old,result:null};
      const started=task.version!==old.version;
      // A stage that already started is never re-run: the delivery waits out the lease and closes it.
      const wait=started ? Math.max(0,Math.ceil((Math.max(Date.parse(task.updatedAt),old.claimedAt ?? old.created)+lease-now)/1000))+5 : 0;
      const result={key,version:old.version,delay:Math.min(wait,900)};
      if(old.status==="parked" && !started){
        const {claimedAt:_claimed,...rest}=old;
        return {state:{...rest,status:"queued",resumedAt:now},result};
      }
      // The task is still working although its delivery ended (parked or finished without a result),
      // or a claimed delivery was lost. Ask for one recovery delivery per lease.
      const idle=old.status!=="queued" && started && now>(old.resumedAt ?? 0)+lease+60000 &&
        (old.status!=="claimed" || (now>(old.claimedAt ?? old.created)+lease+60000 && now-Date.parse(task.updatedAt)>lease+60000));
      if(!idle) return {state:old,result:null};
      return {state:{...old,status:"claimed",claimedAt:old.claimedAt ?? old.created,resumedAt:now},result};
    });
    if(!ticket) return false;
    const {delay,...body}=ticket;
    try {await send(body,delay);} catch {
      if(!delay) await mark(store,site,body,"parked");
      return false;
    }
    return true;
  }
  return {
    push:job=>issue(job,"queued"),park:job=>issue(job,"parked"),resume,
    unpark:async()=>reject(),
    parked:async(installation,id)=>installation===site && (await read(id))?.status==="parked"
  };
}

export interface ReviewGrant {
  reader:JiraReader;
  model:ReviewModelPort;
  limits:BudgetLimit[];
  unitCost:number;
  quote?:number;
  price?:{inputRate:number;outputRate:number};
  meter?:(role:string)=>Meter|undefined;
  current():boolean;
}

// The synchronous domain budget session calls write before invoking a model.
// Replay only its deltas through A's state machine; never replace the shared ledger.
function sharedBudget(store:RevisionStore,entry:Entry,grant:ReviewGrant,task:ReleaseTask):BudgetLedger {
  const {installationId:site,rootTaskId,ownerAccountId}=entry.job;
  const {teamId,taskId,inputVersion}=task;
  const limits=structuredClone(grant.limits);
  let snapshot:Ledger|undefined;
  let version:number|null=null;
  return {
    unitCost:grant.unitCost,quote:grant.quote,
    limits:async(id,root)=>id===site && root===rootTaskId?limits:reject(),
    async read(id){
      if(id!==site) return reject();
      const row=await store.read<Ledger>(scope(site),"ledger");
      snapshot=row?.value ?? initialLedger();
      version=row?.version ?? null;
      return {state:structuredClone(snapshot.budget),version};
    },
    async write(id,budget,expected){
      if(id!==site || expected!==version || !snapshot) return false;
      const before=snapshot;
      const stage=await new ReleaseTeamStore(store,{installationId:site,accountId:ownerAccountId}).getTask(site,taskId);
      try {
        return await store.transition(scope(site),"ledger",initialLedger(),current=>{
          if(!isDeepStrictEqual(current,before)) throw Error("VERSION_CONFLICT");
          let state=current;
          for(const call of budget.calls){
            const previous=current.budget.calls.find(c=>c.id===call.id);
            if(previous && isDeepStrictEqual(previous,call)) continue;
            const gate:Gate={area:{kind:"personal",installationId:site,ownerAccountId},inputVersion,
              now:call.at,authorized:true,approvalValid:true,maxCost:grant.quote ?? call.maxCost,limits};
            const callId=call.id;
            if(!previous){
              if(call.status!=="reserved" || !permitted(current,entry) || !grant.current()) return reject();
              const role=stage?.stages.qa.status==="running" ? "qa"
                : stage?.stages.pm.status==="running" ? "pm" : reject();
              // Each stage attempt the owner asked for is its own operation. The stage attempt cap, the
              // root call limits and the failure breaker still bound it; an unknown bill stays reserved.
              gate.quotedModel=role==="qa"?grant.model.qaModelVersion:grant.model.pmModelVersion;
              const attempt=stage!.stages[role].attempts;
              if(attempt>1) gate.inputVersion=inputVersion+"#"+attempt;
              state=advanceRun(state,{type:"enqueue",job:{taskId,rootTaskId,teamId,callId,inputVersion:gate.inputVersion,
                kind:"model",action:"review:"+role,target:role,path:[role],sourceRefs:[task.issueId],
                runId:taskId,agentRunId:role+":"+taskId,skillRunId:taskId,
                stopEpoch:entry.epoch,deadline:entry.deadline}},gate);
              state=advanceRun(state,{type:"start",callId},gate);
            } else {
              const job=state.jobs.find(j=>j.callId===callId);
              if(!job || job.rootTaskId!==rootTaskId || job.teamId!==teamId || call.status!=="settled") return reject();
              gate.inputVersion=job.inputVersion;
              gate.now=Date.now();
              gate.authorized=permitted(state,entry) && grant.current();
              // A release after timeout is not proof that the provider did not bill.
              const meter=grant.meter?.(job.target);
              const cost=grant.quote===undefined ? (call.actualCost || null) : meter && grant.price ?
                quoteCost(meter.inputTokens,meter.outputTokens,grant.price.inputRate,grant.price.outputRate) : null;
              state=advanceRun(state,cost!==null ? {type:"finish",callId,cost,meter,result:call.actualCost ? {
                conclusion:"Review stage returned",uncertainty:"See the validated report",nextAction:"Review results",sourceIds:[task.issueId]
              } : null} : {type:"fail",callId,cost:null,reason:"unknown"},gate);
            }
          }
          return {state,result:true};
        });
      }catch{return false;}
    }
  };
}

export async function consumeReview(store:RevisionStore,site:string,input:unknown,
  resolve?:(task:ReleaseTask)=>Promise<ReviewGrant|null>,
  defer?:(ticket:Ticket,delayInSeconds:number)=>Promise<void>):Promise<WorkerOutcome>{
  const parsed=ticketSchema.safeParse(input);
  if(!parsed.success) return "invalid";
  const ticket=parsed.data;
  const previous=(await store.read<Entry>(scope(site),resource(ticket.key)))?.value;
  if(!previous || previous.version!==ticket.version || previous.job.installationId!==site ||
     (previous.status!=="queued" && previous.status!=="claimed")) return "skipped";
  const recovery=previous.status==="claimed";
  const lease=stageLeaseMs(DEFAULT_LIMITS);
  const now=Date.now();
  if(recovery && now<=(previous.claimedAt ?? previous.created)+lease) return "skipped";
  // Enqueue before claiming. If Forge rejects the push, its delivery can retry this same ticket.
  // The watchdog carries no task data and is a no-op after a successful completion.
  if(previous.deadline>now) await defer?.(ticket,Math.ceil(lease/1000)+30);
  const actor={installationId:site,accountId:previous.job.ownerAccountId,projectId:previous.projectId};
  const release=new ReleaseTeamStore(store,actor);
  if(recovery && previous.deadline>now) {
    const task=await release.getTask(site,previous.job.taskId);
    // A stage can renew its own lease after the ticket was claimed.
    if(task?.state==="working" && now-Date.parse(task.updatedAt)<=lease) return "skipped";
  }
  const skipped=Symbol();
  let entry:Entry;
  try {
    entry=await store.transition<Entry|null,Entry>(scope(site),resource(ticket.key),null,old=>{
      if(!old || !isDeepStrictEqual(old,previous)) throw skipped;
      const state={...old,claimedAt:now,status:"claimed" as const};
      return {state,result:state};
    });
  } catch(error){if(error===skipped) return "skipped";throw error;}
  const owns=async()=>{
    const current=(await store.read<Entry>(scope(site),resource(ticket.key)))?.value;
    return current?.status==="claimed" && current.version===ticket.version && current.claimedAt===now;
  };
  async function park(){
    if(!await owns()) return "skipped" as const;
    await mark(store,site,ticket,"parked",now);
    return "parked" as const;
  }
  try {
    const task=await release.getTask(site,entry.job.taskId);
    if(!task || task.state!=="working" || (recovery ? task.version<ticket.version : task.version!==ticket.version) ||
       task.ownerAccountId!==actor.accountId || task.projectId!==entry.projectId ||
       task.teamId!==entry.teamId || task.rootTaskId!==entry.job.rootTaskId || !resolve) return park();
    // Only the original stage, or its continuation after QA, can use the old delivery.
    if(task.version!==ticket.version && task.stages.qa.status!=="running" && task.stages.pm.status!=="running" &&
       !(task.stages.qa.status==="done" && task.stages.pm.status==="pending")) return park();
    const enabled=async()=>await owns() && permitted((await store.read<Ledger>(scope(site),"ledger"))?.value ?? initialLedger(),entry);
    if(!await enabled()) return park();
    const grant=await resolve(task);
    if(!grant?.current() || !Number.isSafeInteger(grant.unitCost) || grant.unitCost<=0) return park();
    const check=async()=>{
      if(!grant.current() || !await enabled() ||
         !await grant.reader.canBrowseProject(actor.accountId,site,actor.projectId) ||
         !await grant.reader.canViewIssue(actor.accountId,site,task.issueId)) reject();
    };
    const model:ReviewModelPort={
      qaModelVersion:grant.model.qaModelVersion,pmModelVersion:grant.model.pmModelVersion,
      async interpret(input){await check();const result=await grant.model.interpret(input);await check();return result;},
      async synthesize(input){await check();const result=await grant.model.synthesize(input);await check();return result;}
    };
    const queue=reviewQueue(store,actor);
    // Check recipient access again before committing any task, message or report.
    // The release row and execution generation are fenced in the same SQL write.
    const fenced = new Proxy(store,{
      get(target,property){
        if(property!=="transition") return Reflect.get(target,property,target);
        const guarded:RevisionStore["transition"]=async (owner,key,initial,reduce)=>{
          await check();
          const control=await store.read<Ledger>(scope(site),"ledger");
          if(!permitted(control?.value ?? initialLedger(),entry)) return reject();
          const row=await store.read(owner,key);
          if(!row) return reject();
          return store.transition(owner,key,initial,reduce,{
            resource:key,version:row.version,executionVersion:control?.version ?? 0
          });
        };
        return guarded;
      }
    });
    const bound=new ReleaseTeamStore(fenced,actor,()=>grant.current());
    const result=await releaseReviewWorker({store:()=>bound,backgroundAccess:async()=>grant.reader,
      model,budget:sharedBudget(store,entry,grant,task),queue:{...queue,unpark:async()=>check()},
      clock:{now:()=>new Date().toISOString()},ids:{next:prefix=>prefix+"-"+randomUUID()}},entry.job);
    await mark(store,site,ticket,"done",now);
    return result;
  } catch{return park();}
}
