import {z} from "zod";
import {initialLedger,type Ledger} from "../../domain/runs";
import {initialControlState,scopeKey,emergencyActive} from "../../domain/safety-center/controls";
import {buildUsageView} from "../../domain/safety-center/usage";
import type {ControlTarget,UsageEntry} from "../../domain/safety-center/types";
import {forgePermissions} from "../permissions";
import type {RevisionStore} from "../storage";
import {fail,ok,type Caller,FIRST_INTEGRATION_GATES} from "./common";

const command=z.union([
  z.strictObject({action:z.literal("status")}),
  z.strictObject({action:z.enum(["pause","resume"]),expectedVersion:z.number().int().nonnegative()})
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
  const snapshot=(state:Ledger)=>{
    const current=state.controls?.scopes[key];
    return {...usage(state,key),paused:current?.state==="paused",version:current?.version??0,
      siteStopped:state.safety.stopped || !!state.controls && emergencyActive(state.controls),
      guardian:FIRST_INTEGRATION_GATES.guardian?"unknown":"off"};
  };
  const request=parsed.data;
  if(request.action==="status"){
    const state=(await store.read<Ledger>(scope,"ledger"))?.value ?? initialLedger();
    return await allowed()?ok(snapshot(state)):fail();
  }
  const result=await store.transition(scope,"ledger",initialLedger(),state=>{
    const controls=state.controls??initialControlState(installationId);
    const current=controls.scopes[key];
    const pause=request.action==="pause";
    if((current?.version??0)!==request.expectedVersion || current?.state==="terminated" ||
       (current?.state==="paused")===pause) throw Error("VERSION_CONFLICT");
    if(!pause && (state.safety.stopped || !!state.controls && emergencyActive(state.controls))) throw Error("STOPPED");
    const now=Date.now();
    const change={target,version:request.expectedVersion+1,state:pause?"paused" as const:"active" as const,
      changedAt:now,changedBy:accountId,stoppedAt:pause?now:current?.stoppedAt??null};
    const next={...state,controls:{...controls,revision:controls.revision+1,stopEpoch:controls.stopEpoch+1,
      scopes:{...controls.scopes,[key]:change}}};
    return {state:next,result:snapshot(next)};
  });
  return await allowed()?ok(result):fail();
}
