import {agentExecutionMessages,topicTerms,type AgentExecutionInput} from "./studio-agent-context";
import {createHash} from "node:crypto";
import {z} from "zod";
import {activeModels,modelAuthority,selectModel} from "./model";
import type {RuntimeProvider} from "./command-router";
import type {BudgetLimit} from "../domain/budget";
import type {WorkflowRuntime} from "./messenger-workflow";

const id=z.string().trim().min(1).max(255);
const positive=z.number().int().positive();
const minuteOfDay=z.number().int().min(0).max(1439);
const reportSchedule=z.strictObject({
  offsetMinutes:z.number().int().min(-840).max(840).default(0),
  quiet:z.strictObject({startMinute:minuteOfDay,endMinute:minuteOfDay}).optional(),
  urgentOverride:z.boolean().optional(),
  reminderMs:z.number().int().nonnegative().optional(),
  escalateAfterMs:z.number().int().nonnegative().optional(),
  snoozeUntil:z.number().int().nonnegative().optional()
});
const policy=z.strictObject({
  externalTransfer:z.literal("anthropic"),
  installationId:id,accountId:id,teamId:id,area:z.enum(["personal","project"]),
  projectId:id.optional(),roomId:id,targets:z.array(id).min(1).max(32),expiresAt:positive,
  model:z.string().regex(/^claude-[a-z0-9-]+$/),inputRate:positive,outputRate:positive,
  maxInputTokens:positive,maxOutputTokens:positive,dailyCost:positive,dailyCalls:positive,
  rootCost:positive,rootCalls:positive,allowDraft:z.boolean(),reportSchedule:reportSchedule.optional()
});

type RoomScope=NonNullable<Parameters<RuntimeProvider>[2]>;
/**
 * Resolves what one deployed agent receives for a run (see resolveAgentExecution). The room's team is
 * the deployment. Null or a throw refuses the run. Called before authority is granted, right before
 * the model is called and again before its result is kept.
 */
export type AgentContextPort=(request:{actor:Parameters<RuntimeProvider>[0];scope:RoomScope;deploymentId:string;
  agentId:string;rootTaskId:string;
  /** Terms from the authorized request text that rank knowledge excerpts. Fixed for one job. */
  topic?:readonly string[]})=>Promise<AgentExecutionInput|null>;
export interface WorkflowRuntimePorts {
  agentContext?:AgentContextPort;
  /** Proactive report delivery for events this run produces (P08). It spends no model budget. */
  reports?:NonNullable<WorkflowRuntime["reportEvents"]>;
}

// A trusted operator authorizes one account, room and team. No Bridge override.
export const workflowRuntime:RuntimeProvider=(actor,location,scope)=>createWorkflowRuntime()(actor,location,scope);

/** With an agent context port, a run is authorized only for an agent whose current context resolves,
 * and its result is dropped (its cost is still settled) when that context changed while it ran. */
export function createWorkflowRuntime(ports:WorkflowRuntimePorts={}):RuntimeProvider { return async(actor,location,scope)=>{
  const raw=process.env.DOCKET_MODEL_GRANT;
  if(!raw || !scope || scope.installationId!==actor.installationId) return null;
  let p:z.infer<typeof policy>;
  try { p=policy.parse(JSON.parse(raw)); } catch { return null; }
  const current=()=>process.env.DOCKET_MODEL_GRANT===raw && Date.now()<p.expiresAt;
  if(!current() || actor.installationId!==p.installationId || actor.accountId!==p.accountId ||
    p.roomId!==location.roomId || scope.area!==p.area ||
    (scope.area==="personal" ? scope.ownerId!==actor.accountId || !!p.projectId : p.projectId!==scope.projectId)) return null;
  const area=scope.area==="personal"
    ? {kind:"personal" as const,installationId:p.installationId,ownerAccountId:p.accountId}
    : {kind:"project" as const,installationId:p.installationId,projectId:scope.projectId};
  const root=createHash("sha256").update(JSON.stringify([p.installationId,p.accountId,p.teamId,p.roomId,location.messageId])).digest("hex");
  const mode="Standard" as const;
  const policies=[{...p,mode}];
  const costLimit=Math.min(p.rootCost,p.dailyCost);
  const selection=selectModel(mode,policies,[p.model],costLimit);
  if(!selection?.maxCost) return null;
  return {
    current,budgetAvailable:current,
    relayAllowed:(team,targets)=>current() && team===p.teamId && targets.every(id=>p.targets.includes(id)) &&
      targets.length<=Math.min(p.rootCalls,p.dailyCalls) && targets.length*selection.maxCost<=costLimit,
    // Transport must bind a server-issued ticket before any enqueue.
    publish:async()=>{throw Error("NOT_AVAILABLE");},
    reports:{...p.reportSchedule,offsetMinutes:p.reportSchedule?.offsetMinutes ?? 0,allowDraft:p.allowDraft},
    ...(ports.reports ? {reportEvents:ports.reports} : {}),
    authority:async(job,facts)=>{
      if(!current() || job.kind!=="model" || job.rootTaskId!==root || job.teamId!==p.teamId ||
         !p.targets.includes(job.target) || !facts || facts[0]?.sourceId!=="message:"+root ||
         facts.length!==job.sourceRefs.length || facts.some(({sourceId},i)=>
           job.sourceRefs[i]!==sourceId || (i>0 && !/^run:[a-f0-9]{64}$/.test(sourceId)))) return null;
      const limits:BudgetLimit[]=["installation","team:"+p.teamId,"agent:"+job.target,
        scope.area==="project"?"project:"+scope.projectId:"user:"+actor.accountId]
        .map(scope=>({scope,period:"day",cost:p.dailyCost,calls:p.dailyCalls}));
      limits.push({scope:"root:"+root,period:"lifetime",cost:p.rootCost,calls:p.rootCalls});
      // Only the original request message ranks excerpts; earlier run outputs never steer retrieval.
      const topic=topicTerms(String((facts[0] as {text?:unknown}).text ?? ""));
      const resolve=ports.agentContext && (()=>ports.agentContext!({actor,scope,deploymentId:job.teamId,
        agentId:job.target,rootTaskId:root,topic}));
      const context=resolve ? await resolve().catch(()=>null) : undefined;
      if(context===null || (context && !/^[a-f0-9]{64}$/.test(context.digest))) return null;
      const agentPrompt=context ? agentExecutionMessages(context) : undefined;
      // A payload that cannot fit the granted input ceiling is refused here: nothing is reserved or sent.
      if(agentPrompt && Buffer.byteLength(JSON.stringify([agentPrompt.system,{facts,reference:agentPrompt.reference}]),"utf8")>
        p.maxInputTokens) return null;
      const available=await activeModels([p.model]);
      const granted=await modelAuthority(async()=>({area,authorized:true,approvalValid:true,inputVersion:job.inputVersion,
        facts,mode,policies,available,costLimit,limits,current,agentPrompt}))(job);
      if(!granted || !context || !resolve) return granted;
      const same=async()=>{ try { return (await resolve())?.digest===context.digest; } catch { return false; } };
      return {...granted,execute:async(signal,record)=>{
        // A withdrawn skill, source, memory, instruction or project ends the run before any spend.
        if(!await same()) return {cost:0,result:null};
        const outcome=await granted.execute(signal,record);
        // The spend happened and is settled. A result built on context that changed meanwhile is not kept.
        return await same() ? outcome : {cost:outcome.cost,result:null};
      }};
    }
  };
}; }
