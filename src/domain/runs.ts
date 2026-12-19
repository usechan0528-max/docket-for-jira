import type { ControlState, Area } from "./safety-center/types";
import { scopeKey } from "./safety-center/controls";
import { createHash } from "node:crypto";
import { z } from "zod";
import { checkExecution, failExecution, initialSafety, setStopped, type SafetyInput } from "./safety";
import { rootCeilings, initialBudget, reserveCall, settleCall, type Meter, type BudgetLimit } from "./budget";

const id = z.string().min(1).max(255);
const jobSchema = z.strictObject({
  rootTaskId:id, taskId:id, parentTaskId:id.optional(), runId:id, agentRunId:id, skillRunId:id,
  teamId:id, callId:id, action:id, target:id, inputVersion:id, path:z.array(id).min(1).max(4),
  sourceRefs:z.array(id).min(1).max(100), deadline:z.number().int().positive(),
  stopEpoch:z.number().int().nonnegative(), kind:z.enum(["model","tool","guardian"]),
  retryOf:id.optional()
});
export type Job = z.infer<typeof jobSchema>;
const proposal = z.strictObject({
  conclusion:z.string().trim().min(1).max(4096), uncertainty:z.string().trim().min(1).max(4096),
  nextAction:z.string().trim().min(1).max(4096), sourceIds:z.array(id).min(1).max(100)
});
type Hold = "paused"|"waiting-input"|"waiting-approval";
interface RecordState extends Job {
  phase: Hold|"queued"|"running"|"cancelled"|"completed"|"failed";
  result?:z.infer<typeof proposal>;
}
export interface Gate {
  quotedModel?:string;
  userId?:string;
  area?:Area;
  now:number;
  authorized:boolean;
  approvalValid:boolean;
  inputVersion:string;
  limits:BudgetLimit[];
  maxCost:number|null;
  lowPriority?:boolean;
  appEvent?:boolean;
  safetyLimits?:SafetyInput["limits"];
}
export type LocalLimit=BudgetLimit & {version:number};
export interface Ledger {
  localLimits?:Record<string,LocalLimit>;
  controls?:ControlState;
  admissions?:{callId:string;enqueuedAt:number;area?:Area;delegationDepth?:number;depthLimit?:number;initialLimits?:BudgetLimit[]}[];
  safety:ReturnType<typeof initialSafety>;
  budget:ReturnType<typeof initialBudget>;
  jobs:RecordState[];
}
export function initialLedger():Ledger {
  return {safety:initialSafety(),budget:initialBudget(),jobs:[]};
}
export type Event =
  | {type:"enqueue";job:Job}
  | {type:"stop"} | {type:"resume"}
  | {type:"start"|"continue"|"cancel";callId:string}
  | {type:"hold";callId:string;phase:Hold}
  | {type:"finish";callId:string;cost:number|null;meter?:Meter;result:unknown}
  | {type:"fail";callId:string;cost:number|null;reason:"transient"|"permanent"|"unknown"};

export function sameArea(state:Ledger,id:string,area?:Area) {
  const saved=state.admissions?.find(a=>a.callId===id)?.area;
  return saved ? !!area && scopeKey({kind:"area",area:saved})===scopeKey({kind:"area",area})
    : area===undefined;
}

export function runScopes(area:Area,job?:Job){
  const key=scopeKey({kind:"area",area});
  const ref=(kind:string,id:string)=>createHash("sha256").update(JSON.stringify([key,kind,id])).digest("hex");
  const scopes=[{kind:"area",ref:ref("area",""),id:""}];
  if(job) for(const [kind,id] of [["team",job.teamId],["agent",job.target],["task",job.taskId],["root",job.rootTaskId]] as const)
    if(id) scopes.push({kind,ref:ref(kind,id),id});
  return scopes;
}

export function admitted(state:Ledger,job:Job,enqueuedAt?:number,area?:Area) {
  if (!state.controls) return true;
  const saved=state.admissions?.find(a=>a.callId===job.callId);
  const at=saved?.enqueuedAt ?? enqueuedAt ?? 0;
  const scope=saved?.area ?? area;
  return Object.values(state.controls.scopes).every(control=>{
    if(control.area && scope && scopeKey({kind:"area",area:control.area})!==scopeKey({kind:"area",area:scope})) return true;
    const target=control.target;
    // Installation stops already fence every submission by the durable safety epoch.
    if (target.kind==="installation") return true;
    if (target.kind==="task" && target.taskId!==job.taskId && target.taskId!==job.rootTaskId) return true;
    if (target.kind==="team" && target.teamId!==job.teamId) return true;
    if (target.kind==="agent" && target.agentId!==job.target) return true;
    // Legacy work without an area cannot prove it is outside an area stop.
    if (target.kind==="area" && scope && scopeKey(target)!==scopeKey({kind:"area",area:scope})) return true;
    return control.state==="active" && (control.stoppedAt===null || at>control.stoppedAt);
  });
}

function check(state:Ledger,job:Job,gate:Gate,checkpoint:SafetyInput["checkpoint"],resultFingerprint?:string) {
  if (checkpoint!=="enqueue" && !sameArea(state,job.callId,gate.area))
    return {ok:false,state:state.safety,reason:"ACCESS_DENIED"};
  if (!admitted(state,job,checkpoint==="enqueue"?gate.now:undefined,gate.area))
    return {ok:false,state:state.safety,reason:"STOPPED"};
  const userId=gate.userId ?? (gate.area?.kind==="personal" ? gate.area.ownerAccountId : undefined);
  if (checkpoint!=="enqueue" && gate.safetyLimits?.maxDelegationDepth!==undefined) {
    const depth=state.admissions?.find(j=>j.callId===job.callId)?.delegationDepth;
    if (depth===undefined || !Number.isSafeInteger(gate.safetyLimits.maxDelegationDepth) ||
        depth>gate.safetyLimits.maxDelegationDepth)
      return {ok:false,state:state.safety,reason:"INVALID_PARENT"};
  }
  return checkExecution(state.safety,{...job,userId,checkpoint,now:gate.now,
    authorized:gate.authorized && gate.inputVersion===job.inputVersion,
    approvalValid:gate.approvalValid,limits:gate.safetyLimits,appEvent:gate.appEvent,resultFingerprint});
}

/** A lost worker must not block concurrency forever. Preserve the entire quote
 * until a late metered response or verified receipt resolves the unknown bill. */
export function expireRunning(state:Ledger,now:number) {
  let next=state;
  for (const job of state.jobs) {
    if (job.phase!=="running" || job.deadline>now) continue;
    const bill=settleCall(next.budget,job.callId,null,now);
    if (!bill.ok) continue;
    next={...next,budget:bill.state,safety:failExecution(next.safety,job.callId,now,"unknown"),
      jobs:next.jobs.map(item=>item===job ? {...item,phase:"failed" as const} : item)};
  }
  return next;
}

// A trusted server supplies the gate. Apply the whole transition in one storage CAS.
export function advanceRun(state:Ledger, event:Event, gate:Gate):Ledger {
  if (event.type==="stop" || event.type==="resume") {
    if (!gate.authorized) throw Error("ACCESS_DENIED");
    return {...state,safety:setStopped(state.safety,event.type==="stop")};
  }
  if (event.type==="enqueue") {
    const job=jobSchema.parse(event.job);
    if (job.path.at(-1)!==job.target) throw Error("INVALID_ROUTE");
    const family=state.jobs.filter(j=>j.rootTaskId===job.rootTaskId);
    const root=family[0];
    if (root && (job.deadline>root.deadline || root.teamId!==job.teamId || !sameArea(state,root.callId,gate.area))) throw Error("ROOT_MISMATCH");
    const existing=family.find(j=>j.taskId===job.taskId);
    if ((existing && existing.parentTaskId!==job.parentTaskId) ||
        (job.taskId===job.rootTaskId && job.parentTaskId!==undefined)) throw Error("INVALID_PARENT");
    let ancestor=job;
    const requested=gate.safetyLimits?.maxDelegationDepth ?? 3;
    if (!Number.isSafeInteger(requested) || requested<0) throw Error("INVALID_PARENT");
    const ceiling=(id?:string)=>state.admissions?.find(a=>a.callId===id)?.depthLimit ?? 3;
    let depthLimit=Math.min(3,requested,ceiling(root?.callId));
    let delegationDepth=0;
    for (;ancestor.taskId!==job.rootTaskId;delegationDepth++) {
      const parent=family.find(j=>j.taskId===ancestor.parentTaskId);
      depthLimit=Math.min(depthLimit,ceiling(parent?.callId));
      if (!parent || delegationDepth>=depthLimit || ancestor.deadline>parent.deadline) throw Error("INVALID_PARENT");
      ancestor=parent;
    }
    if (new Set([...family.map(j=>j.taskId),job.taskId]).size>9) throw Error("CHILD_LIMIT");
    if (new Set([...family.map(j=>j.agentRunId),job.agentRunId]).size>10) throw Error("AGENT_LIMIT");
    if (family.some(j=>j.agentRunId===job.agentRunId && (j.target!==job.target || j.taskId!==job.taskId)))
      throw Error("AGENT_MISMATCH");
    const queued=check(state,job,gate,"enqueue");
    if (!queued.ok) throw Error(queued.reason);
    return {...state,safety:queued.state,admissions:[...(state.admissions??[]),
      {callId:job.callId,enqueuedAt:gate.now,area:gate.area,delegationDepth,depthLimit,
        ...(!root?{initialLimits:rootCeilings(gate.limits,job.rootTaskId)}:{})}],jobs:[...state.jobs,{...job,phase:"queued"}]};
  }

  const job=state.jobs.find(j=>j.callId===event.callId);
  if (!job) throw Error("NOT_AVAILABLE");
  const move=(phase:RecordState["phase"],result?:RecordState["result"]) =>
    state.jobs.map(j=>j===job?{...j,phase,...(result?{result}:{})}:j);
  if (event.type==="finish" || event.type==="fail") {
    const expired=job.phase==="failed" && job.deadline<=gate.now &&
      state.budget.calls.some(call=>call.id===job.callId && call.status==="unknown");
    if (!expired && job.phase!=="running" && job.phase!=="cancelled") throw Error("INVALID_TRANSITION");
    const settled=settleCall(state.budget,job.callId,event.cost,gate.now);
    if (!settled.ok) throw Error(settled.reason);
    const meter=event.type==="finish" ? event.meter : undefined;
    const budget=meter ? {calls:settled.state.calls.map(call=>call.id===job.callId ?
      {...call,meter} : call)} : settled.state;
    const next={...state,budget};
    if (expired || job.phase==="cancelled") return next;
    const parsed=proposal.safeParse(event.type==="finish"?event.result:null);
    const output=parsed.success?parsed.data:null;
    const fingerprint=output?createHash("sha256").update(JSON.stringify(output)).digest("hex"):undefined;
    const checked=check(state,job,gate,"commit",fingerprint);
    if (!checked.ok || !output || output.sourceIds.some(ref=>!job.sourceRefs.includes(ref))) {
      const reason=event.type==="fail" && checked.ok?event.reason:"permanent";
      return {...next,jobs:move("failed"),safety:failExecution(state.safety,job.callId,gate.now,reason)};
    }
    return {...next,jobs:move("completed",output),safety:checked.state};
  }

  if (!gate.authorized || ["cancelled","completed","failed"].includes(job.phase)) throw Error("NOT_AVAILABLE");
  if (event.type==="cancel") return {...state,jobs:move("cancelled"),
    safety:failExecution(state.safety,job.callId,gate.now,"cancelled")};
  if (event.type==="hold" && job.phase==="queued") return {...state,jobs:move(event.phase)};
  if (event.type==="continue" && ["paused","waiting-input","waiting-approval"].includes(job.phase)) {
    const resume=check(state,job,gate,"start");
    if (!resume.ok) throw Error(resume.reason);
    return {...state,jobs:move("queued")};
  }
  if (event.type!=="start" || job.phase!=="queued") throw Error("INVALID_TRANSITION");
  const start=check(state,job,gate,"start");
  if (!start.ok) throw Error(start.reason);
  // Local ceilings are additive. They never replace the root or installation limits.
  const local=gate.area ? runScopes(gate.area,job).flatMap(({ref})=>{
    const limit=state.localLimits?.[ref];
    return limit?[limit]:[];
  }):[];
  const first=state.jobs.find(j=>j.rootTaskId===job.rootTaskId);
  const original=state.admissions?.find(a=>a.callId===first?.callId)?.initialLimits ?? [];
  const reserved=reserveCall(state.budget,{rootTaskId:job.rootTaskId,callId:job.callId,
    quotedModel:gate.quotedModel,limits:[...gate.limits,...local,...original],maxCost:gate.maxCost,now:gate.now,lowPriority:gate.lowPriority,guardian:job.kind==="guardian"});
  if (!reserved.ok) throw Error(reserved.reason);
  return {...state,jobs:move("running"),safety:start.state,budget:reserved.state};
}

export function runStatus(ledger:Ledger,runId:string) {
  const jobs=ledger.jobs.filter(j=>j.runId===runId && !ledger.jobs.some(next=>next.retryOf===j.callId));
  if (!jobs.length) return "unavailable";
  const active=jobs.find(j=>!["completed","failed","cancelled"].includes(j.phase));
  if (active) return active.phase;
  if (jobs.every(j=>j.phase==="completed")) return "completed";
  if (jobs.some(j=>j.phase==="completed")) return "partial";
  return jobs.every(j=>j.phase==="cancelled")?"cancelled":"failed";
}
