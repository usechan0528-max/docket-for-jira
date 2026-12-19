import {createHash} from "node:crypto";
import {z} from "zod";
import {activeModels,modelAuthority,selectModel} from "./model";
import type {RuntimeProvider} from "./command-router";
import type {BudgetLimit} from "../domain/budget";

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

// A trusted operator authorizes one account, room and team. No Bridge override.
export const workflowRuntime:RuntimeProvider=async(actor,location,scope)=>{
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
    // Transport must bind a server-issued ticket before any enqueue.
    publish:async()=>{throw Error("NOT_AVAILABLE");},
    reports:{...p.reportSchedule,offsetMinutes:p.reportSchedule?.offsetMinutes ?? 0,allowDraft:p.allowDraft},
    authority:async(job,facts)=>{
      if(!current() || job.kind!=="model" || job.rootTaskId!==root || job.teamId!==p.teamId ||
         !p.targets.includes(job.target) || !facts || facts[0]?.sourceId!=="message:"+root ||
         facts.length!==job.sourceRefs.length || facts.some(({sourceId},i)=>
           job.sourceRefs[i]!==sourceId || (i>0 && !/^run:[a-f0-9]{64}$/.test(sourceId)))) return null;
      const limits:BudgetLimit[]=["installation","team:"+p.teamId,"agent:"+job.target,
        scope.area==="project"?"project:"+scope.projectId:"user:"+actor.accountId]
        .map(scope=>({scope,period:"day",cost:p.dailyCost,calls:p.dailyCalls}));
      limits.push({scope:"root:"+root,period:"lifetime",cost:p.rootCost,calls:p.rootCalls});
      const available=await activeModels([p.model]);
      return modelAuthority(async()=>({area,authorized:true,approvalValid:true,inputVersion:job.inputVersion,
        facts,mode,policies,available,costLimit,limits,current}))(job);
    }
  };
};
