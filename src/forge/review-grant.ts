import {activation,judgingLimit} from "./activation";
import {revision,snapshotGrant} from "./snapshot-grant";
import {createHash} from "node:crypto";
import api from "@forge/api";
import {isDeepStrictEqual} from "node:util";
import {z} from "zod";
import type {ReleaseTask} from "../domain/release-team";
import {sourceBasis} from "../domain/release-team/qa";
import type {BudgetLimit,Meter} from "../domain/budget";
import {priceDate,activeModels,reviewCompletion,selectModel} from "./model";
import {backgroundProjectAccess} from "./jira-evidence";
import {ProjectRecords,runtimeSettings} from "./hosts/project";
import {projectEvidence} from "./project-evidence";
import type {ReviewGrant} from "./review-runtime";
import type {RevisionStore} from "./storage";
import {SOL} from "./sol-transport";

const id=z.string().trim().min(1).max(255);
const positive=z.number().int().positive();
const scope={
  installationId:id,accountId:id,teamId:id,projectId:id,issueId:id,generation:z.number().int().nonnegative(),
  expiresAt:positive,asOf:priceDate.optional(),inputRate:positive,outputRate:positive,
  maxInputTokens:positive,maxOutputTokens:positive,dailyCost:positive,dailyCalls:positive,rootCost:positive,rootCalls:positive
};
// The grant names its provider. A model of one provider is never accepted under the other.
const config=z.discriminatedUnion("externalTransfer",[
  z.strictObject({externalTransfer:z.literal("anthropic"),model:z.string().regex(/^claude-[a-z0-9-]+$/),...scope}),
  z.strictObject({externalTransfer:z.literal("openai"),model:z.literal(SOL),...scope})
]);

export function releaseConsentKey(t:ReleaseTask){
  return "release-consent:"+createHash("sha256").update(JSON.stringify([t.installationId,t.ownerAccountId,
    t.teamId,t.projectId,t.issueId,t.taskId,t.rootTaskId])).digest("hex");
}
const personal=(t:ReleaseTask)=>({area:"personal" as const,installationId:t.installationId,ownerId:t.ownerAccountId});
type Consent={revision:string;generation:number;expires:number|null;deadline?:number};

export async function authorizeRelease(store:RevisionStore,task:ReleaseTask){
  const {installationId,projectId,issueId,ownerAccountId}=task;
  const active=activation(installationId,projectId);
  if(!active?.reviews || task.state!=="working") return false;
  const settings=(await new ProjectRecords(store,installationId,projectId).settings(()=>new Date().toISOString())).value;
  const issue=await projectEvidence({installationId,projectId}).getIssue(issueId);
  if(!settings.enabled || settings.paused || issue.kind!=="facts" || issue.facts.issueKey!==task.issueKey ||
    !snapshotGrant(active,ownerAccountId,issue.facts,issue.labels)) return false;
  const data={revision:revision(issue.facts),generation:settings.generation,expires:active.expires,
    deadline:active.expires ?? Date.now()+86400000};
  await store.transition<Consent|null,void>(personal(task),releaseConsentKey(task),null,()=>({state:data,result:undefined}));
  return true;
}

// A personal release task cannot inherit the administrator's project reader.
export async function approvedReview(store:RevisionStore,task:ReleaseTask):Promise<ReviewGrant|null>{
  const raw=process.env.DOCKET_REVIEW_GRANT;
  const {ownerAccountId:accountId,installationId,projectId,issueId,teamId,rootTaskId}=task;
  const active=activation(installationId,projectId);
  const consent=!raw && active?.reviews ?
    (await store.read<Consent>(personal(task),releaseConsentKey(task)))?.value : null;
  if(!raw && (!consent || consent.expires!==active?.expires)) return null;
  let p:z.infer<typeof config>;
  try{p=config.parse(raw?JSON.parse(raw):{installationId,accountId,teamId,projectId,issueId,
    generation:consent?.generation,expiresAt:consent?.expires ?? consent?.deadline,externalTransfer:"anthropic",
    model:"claude-haiku-4-5-20251001",inputRate:1,outputRate:5,maxInputTokens:16000,maxOutputTokens:3000,
    dailyCost:active?.judging?80000000:4000000,dailyCalls:active?.judging?80000:60,rootCost:124000,rootCalls:4});}catch{return null;}
  const current=()=>{
    if(process.env.DOCKET_REVIEW_GRANT!==raw || Date.now()>=p.expiresAt) return false;
    if(!consent) return true;
    const live=activation(installationId,projectId);
    return !!live?.reviews && live.expires===consent.expires && live.key===active?.key;
  };
  if(!current() || installationId!==p.installationId || projectId!==p.projectId ||
     accountId!==p.accountId || teamId!==p.teamId || issueId!==p.issueId) return null;
  const records=new ProjectRecords(store,installationId,projectId);
  const user=()=>api.asUser(accountId);
  const jira=projectEvidence({installationId,projectId},undefined,user);
  const browse=async(owner:string,site:string,project:string)=>current() && owner===accountId &&
    site===installationId && project===projectId && await backgroundProjectAccess({accountId,installationId,projectId});
  async function load(){
    if(!await browse(accountId,installationId,projectId)) return null;
    const record=(await records.settings(()=>new Date().toISOString())).value;
    const settings=runtimeSettings(record);
    if(!settings.enabled || settings.paused || record.generation!==p.generation) return null;
    const issue=await jira.getIssue(issueId);
    if(issue.kind!=="facts" || issue.labels.some(label=>settings.excludedLabels.includes(label))) return null;
    const {facts}=issue;
    if(consent && (!active || !snapshotGrant(active,accountId,facts,issue.labels) || revision(facts)!==consent.revision)) return null;
    if(!current() || !facts.complete || facts.projectId!==projectId || facts.issueId!==issueId ||
      facts.installationId!==installationId || facts.issueKey!==task.issueKey) return null;
    return {facts,policy:settings.policy,dailyLimit:settings.dailyLimit};
  }
  const original=await load();
  if(!original || original.dailyLimit===0 || (task.qa &&
    !isDeepStrictEqual(task.qa.basis,sourceBasis(original.facts,original.policy.version)))) return null;
  const selected=selectModel("Standard",[{...p,mode:"Standard"}],await activeModels([p.model],consent?projectId:undefined),Math.min(p.rootCost,p.dailyCost));
  if(!selected?.maxCost || !current()) return null;
  const visible=async(owner:string,site:string,id:string)=>owner===accountId && site===installationId &&
    id===issueId && isDeepStrictEqual(original,await load());
  const meters=new Map<string,Meter>();
  const invoke=async(role:"qa"|"pm",input:unknown)=>{
    if(!current() || meters.has(role)) throw Error("NOT_AVAILABLE");
    return reviewCompletion(selected,role,input,meter=>meters.set(role,meter),false,consent?projectId:undefined);
  };
  const development=!!consent && active?.judging===false;
  const limits:BudgetLimit[]=["installation","project:"+projectId,"user:"+accountId,"team:"+teamId]
    .map(scope=>({scope,period:"day",cost:p.dailyCost,...(development?{}:{calls:p.dailyCalls})}));
  if(consent) limits.push(...judgingLimit(active));
  if(original.dailyLimit!=null) limits.push({scope:"project:"+projectId,period:"day",calls:original.dailyLimit});
  limits.push({scope:"root:"+rootTaskId,period:"lifetime",cost:p.rootCost,...(development?{}:{calls:p.rootCalls})});
  return {current,unitCost:1,limits,quote:selected.maxCost,price:{inputRate:p.inputRate,outputRate:p.outputRate},
    meter:role=>meters.get(role),
    reader:{canBrowseProject:browse,canViewIssue:visible,
      readIssue:async(owner,ref)=>ref.issueKey===task.issueKey && await visible(owner,ref.installationId,issueId)
        ? structuredClone(original.facts):null,
      effectivePolicy:async(site,project)=>{
        if(project!==projectId || !await visible(accountId,site,issueId)) throw Error("NOT_AVAILABLE");
        return structuredClone(original.policy);
      }},
    model:{qaModelVersion:p.model,pmModelVersion:p.model,
      interpret:input=>invoke("qa",input),synthesize:input=>invoke("pm",input)}};
}
