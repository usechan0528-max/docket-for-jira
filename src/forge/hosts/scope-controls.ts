import {z} from "zod";
import {usageFor} from "../../domain/budget";
import {initialLedger,runScopes,type Ledger} from "../../domain/runs";
import {initialControlState,scopeKey,emergencyActive} from "../../domain/safety-center/controls";
import {buildUsageView} from "../../domain/safety-center/usage";
import type {ControlTarget,UsageEntry} from "../../domain/safety-center/types";
import {forgePermissions} from "../permissions";
import type {RevisionStore} from "../storage";
import {fail,ok,type Caller} from "./common";

const ref=z.string().regex(/^[a-f0-9]{64}$/);
const count=z.number().int().nonnegative().safe();
const command=z.union([
  z.strictObject({action:z.literal("limit"),ref,expectedVersion:count,period:z.enum(["day","week","month"]),
    calls:count.optional(),cost:count.optional()}).refine(v=>v.calls!==undefined || v.cost!==undefined),
  z.strictObject({action:z.literal("terminate"),ref,expectedVersion:count}),
  z.strictObject({action:z.literal("status")}),
  z.strictObject({action:z.enum(["pause","resume"]),ref:ref.optional(),expectedVersion:z.number().int().nonnegative()})
]);

function usage(state:Ledger,key:string){
  const areas=new Map(state.admissions?.map(a=>[a.callId,a.area]));
  const jobs=new Map(state.jobs.map(job=>[job.callId,job]));
  const entries:UsageEntry[]=[];
  const currencies=new Set<string>();
  if(process.env.DOCKET_CURRENCY) currencies.add(process.env.DOCKET_CURRENCY);
  for(const call of state.budget.calls){
    const area=areas.get(call.id),job=jobs.get(call.id);
    if(!area || !job || scopeKey({kind:"area",area})!==key) continue;
    if(call.evidence) currencies.add(call.evidence.currency);
    entries.push({callId:call.id,area,kind:job.kind,rootTaskId:job.rootTaskId,
      model:call.meter?.model??null,inputTokens:call.meter?.inputTokens??null,outputTokens:call.meter?.outputTokens??null,
      startedAt:call.at,endedAt:call.endedAt??null,status:call.status,reservedCost:call.maxCost,
      settledCost:call.actualCost??null,confirmedCost:call.confirmedCost??null});
  }
  const [unit]=currencies;
  const currency=currencies.size===1 && unit && /^[A-Z]{3}$/.test(unit)?unit:"unknown";
  const now=Date.now();
  const view=buildUsageView({entries,limits:[],prices:[],currency,now});
  function totals(period:keyof typeof view.periods){
    const summary=view.periods[period];
    const from=Date.parse(summary.from);
    const unknown=entries.filter(e=>e.status==="unknown" && e.startedAt>=from && e.startedAt<=now);
    return {...summary,held:unknown.reduce((sum,e)=>sum+e.reservedCost,0),unresolved:unknown.length};
  }
  const periods={day:totals("day"),week:totals("week"),month:totals("month")};
  const monthEnd=currency==="unknown" || periods.month.cost.unmeasuredCalls ||
    periods.month.cost.reserved ? null : view.forecast.monthEnd;
  return {currency,monthEnd,periods};
}

// Area controls only affect admission. A resume cannot dispatch work or clear a wider stop.
export async function scopeControls(store:RevisionStore,caller:Caller,input:unknown){
  const parsed=command.safeParse(input);
  if(!parsed.success) return fail("INVALID_INPUT");
  const {installationId,accountId,projectId,moduleKey}=caller;
  const personal=moduleKey==="docket-global";
  if(!personal && (moduleKey!=="docket-project" || !projectId)) return fail();
  const allowed=async()=>personal || !!projectId &&
    (await forgePermissions(accountId).project(accountId,projectId))?.admin===true;
  if(!await allowed()) return fail();
  const target:ControlTarget={kind:"area",area:personal ?
    {kind:"personal",installationId,ownerAccountId:accountId} :
    {kind:"project",installationId,projectId:projectId!}};
  const key=scopeKey(target);
  const scope={area:"execution" as const,installationId};
  const area=target.area;
  function directory(state:Ledger){
    const ids=new Set(state.admissions?.filter(a=>a.area && scopeKey({kind:"area",area:a.area})===key).map(a=>a.callId));
    const targets=new Map(runScopes(area).map(t=>[t.ref,t]));
    const calls=new Map<string,string[]>();
    for(const job of state.jobs){
      if(!ids.has(job.callId)) continue;
      for(const item of runScopes(area,job)){
        targets.set(item.ref,item);
        const list=calls.get(item.ref)??[];
        list.push(job.callId);
        calls.set(item.ref,list);
      }
    }
    return {targets,calls};
  }
  const snapshot=(state:Ledger)=>{
    const targets=[...directory(state).targets.values()].map(({ref,kind})=>{
      const control=state.controls?.scopes[ref];
      const limit=state.localLimits?.[ref];
      const used=limit && usageFor(state.budget,limit,Date.now());
      const cost=used ? used.reserved+used.charged : 0;
      const percent=(value:number,max?:number)=>max===undefined?0:max===0?100:Math.floor(100*value/max);
      const level=Math.max(percent(used?.calls??0,limit?.calls),percent(cost,limit?.cost));
      return {ref,kind,state:control?.state??"active",version:control?.version??0,
        ...(limit?{limit,used:{calls:used!.calls,cost,unknown:used!.unknown},threshold:level>=100?100:level>=90?90:level>=70?70:0}:{})};
    });
    const current=state.controls?.scopes[key];
    return {...usage(state,key),targets,paused:current?.state==="paused",version:current?.version??0,
      siteStopped:state.safety.stopped || !!state.controls && emergencyActive(state.controls),
      guardian:personal?"off":"unknown"};
  };
  async function respond(data:ReturnType<typeof snapshot>){
    if(!personal){
      try{
        const {guardianPreferences}=await import("./guardian-preferences.js");
        const policy=await guardianPreferences(store,caller,{action:"status"});
        if(policy.ok) data.guardian=policy.data.effective;
      }catch{ /* Keep controls available when preferences cannot be loaded. */ }
    }
    return await allowed()?ok(data):fail();
  }
  const request=parsed.data;
  if(request.action==="status"){
    const state=(await store.read<Ledger>(scope,"ledger"))?.value ?? initialLedger();
    return respond(snapshot(state));
  }
  const result=await store.transition(scope,"ledger",initialLedger(),state=>{
    const controls=state.controls??initialControlState(installationId);
    const {targets,calls}=directory(state);
    const selected=request.ref?targets.get(request.ref):undefined;
    if(request.ref && !selected) throw Error("NOT_AVAILABLE");
    if(request.action==="limit"){
      if(!selected || selected.kind==="task") throw Error("NOT_AVAILABLE");
      const previous=state.localLimits?.[request.ref];
      if((previous?.version??0)!==request.expectedVersion) throw Error("VERSION_CONFLICT");
      const limit={scope:request.ref,period:request.period,calls:request.calls,cost:request.cost,version:request.expectedVersion+1};
      // Include earlier usage even when the first limit is configured mid-period.
      const prior=new Set(calls.get(request.ref));
      const budget={calls:state.budget.calls.map(c=>prior.has(c.id) && !c.scopes.includes(request.ref)?
        {...c,scopes:[...c.scopes,request.ref]}:c)};
      const next={...state,budget,localLimits:{...state.localLimits,[request.ref]:limit}};
      return {state:next,result:snapshot(next)};
    }
    const subject:ControlTarget|undefined=!selected?target:
      selected.kind==="team"?{kind:"team",teamId:selected.id}:
      selected.kind==="agent"?{kind:"agent",agentId:selected.id}:
      selected.kind==="task"?{kind:"task",taskId:selected.id}:undefined;
    if(!subject) throw Error("NOT_AVAILABLE");
    const slot=request.ref??key;
    const current=controls.scopes[slot];
    const pause=request.action==="pause";
    if((current?.version??0)!==request.expectedVersion || current?.state==="terminated" ||
       (request.action!=="terminate" && (current?.state==="paused")===pause)) throw Error("VERSION_CONFLICT");
    if(request.action==="resume" && (state.safety.stopped || !!state.controls && emergencyActive(state.controls))) throw Error("STOPPED");
    const now=Date.now();
    const change={target:subject,area,version:request.expectedVersion+1,state:request.action==="terminate"?"terminated" as const:pause?"paused" as const:"active" as const,
      changedAt:now,changedBy:accountId,stoppedAt:request.action!=="resume"?now:current?.stoppedAt??null};
    const next={...state,controls:{...controls,revision:controls.revision+1,stopEpoch:controls.stopEpoch+1,
      scopes:{...controls.scopes,[slot]:change}}};
    return {state:next,result:snapshot(next)};
  });
  return respond(result);
}
