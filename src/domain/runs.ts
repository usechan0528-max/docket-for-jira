import { createHash } from "node:crypto";
import { z } from "zod";
import { checkExecution, failExecution, initialSafety, setStopped, type SafetyInput } from "./safety";
import { initialBudget, reserveCall, settleCall, type BudgetLimit } from "./budget";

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
export interface Ledger {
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
  | {type:"finish";callId:string;cost:number|null;result:unknown}
  | {type:"fail";callId:string;cost:number|null;reason:"transient"|"permanent"|"unknown"};

function check(state:Ledger,job:Job,gate:Gate,checkpoint:SafetyInput["checkpoint"],resultFingerprint?:string) {
  return checkExecution(state.safety,{...job,checkpoint,now:gate.now,
    authorized:gate.authorized && gate.inputVersion===job.inputVersion,
    approvalValid:gate.approvalValid,limits:gate.safetyLimits,appEvent:gate.appEvent,resultFingerprint});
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
    if (root && (job.deadline>root.deadline || root.teamId!==job.teamId)) throw Error("ROOT_MISMATCH");
    if (job.taskId!==job.rootTaskId && !family.some(j=>j.taskId===job.parentTaskId)) throw Error("INVALID_PARENT");
    if (new Set([...family.map(j=>j.taskId),job.taskId]).size>9) throw Error("CHILD_LIMIT");
    if (new Set([...family.map(j=>j.agentRunId),job.agentRunId]).size>10) throw Error("AGENT_LIMIT");
    if (family.some(j=>j.agentRunId===job.agentRunId && (j.target!==job.target || j.taskId!==job.taskId)))
      throw Error("AGENT_MISMATCH");
    const queued=check(state,job,gate,"enqueue");
    if (!queued.ok) throw Error(queued.reason);
    return {...state,safety:queued.state,jobs:[...state.jobs,{...job,phase:"queued"}]};
  }

  const job=state.jobs.find(j=>j.callId===event.callId);
  if (!job) throw Error("NOT_AVAILABLE");
  const move=(phase:RecordState["phase"],result?:RecordState["result"]) =>
    state.jobs.map(j=>j===job?{...j,phase,...(result?{result}:{})}:j);
  if (event.type==="finish" || event.type==="fail") {
    if (job.phase!=="running" && job.phase!=="cancelled") throw Error("INVALID_TRANSITION");
    const settled=settleCall(state.budget,job.callId,event.cost,gate.now);
    if (!settled.ok) throw Error(settled.reason);
    const next={...state,budget:settled.state};
    if (job.phase==="cancelled") return next;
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
  const reserved=reserveCall(state.budget,{rootTaskId:job.rootTaskId,callId:job.callId,
    limits:gate.limits,maxCost:gate.maxCost,now:gate.now,lowPriority:gate.lowPriority,guardian:job.kind==="guardian"});
  if (!reserved.ok) throw Error(reserved.reason);
  return {jobs:move("running"),safety:start.state,budget:reserved.state};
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
