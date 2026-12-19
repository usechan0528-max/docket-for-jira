import { isDeepStrictEqual } from "node:util";
import type { Job } from "../domain/runs";
import type { BudgetLimit } from "../domain/budget";
import { activeModels, modelAuthority, type ModelMode, type ModelPolicy } from "./model";
import type { RevisionStore } from "./storage";
import type { Authority } from "./worker";

type Identity = {installationId:string;accountId:string;projectId:string;issueId:string};
type Evidence = (identity:Identity)=>Promise<{ok:false}|{
  ok:true;projectId:string;issueId:string;revision:string;
  sources:readonly {sourceId:string;text:string}[]
}>;
export interface ProjectModelGrant extends Omit<Identity,"installationId"> {
  externalTransfer:"anthropic";
  expiresAt:number;
  job:Job;
  revision:string;
  policies:ModelPolicy[];
  mode:ModelMode;
  costLimit:number;
  limits:BudgetLimit[];
  lowPriority?:boolean;
}
const key=(id:string)=>"model-grant:"+id;

/** Trusted project analysis only. Issue after policy, approval and deployment checks.
 * Revoke on consent, approval, policy or deployment changes. Never rebind a call ID. */
export async function publishModelGrant(store:RevisionStore,installationId:string,callId:string,
  expectedVersion:number,grant:ProjectModelGrant|null) {
  if (grant) {
    const {job,projectId}=grant;
    const scopes=["installation","root:"+job.rootTaskId,"project:"+projectId,"team:"+job.teamId,"agent:"+job.target];
    if (expectedVersion!==0 || job.kind!=="model" || job.callId!==callId || !grant.accountId.trim() ||
        !grant.revision.trim() || !scopes.every(scope=>grant.limits.some(limit=>limit.scope===scope)) ||
        !grant.limits.some(limit=>limit.scope==="root:"+job.rootTaskId && limit.period==="lifetime"))
      throw Error("INVALID_GRANT");
  } else if (expectedVersion!==1) throw Error("INVALID_GRANT");
  const action=grant ? "authorize" : "revoke";
  const result=await store.commit({installationId,area:"execution"},key(callId),expectedVersion,
    {commandId:action,actor:"project-runtime",action,value:grant});
  return result.version;
}

export function offlineModelAuthority(store:RevisionStore,installationId:string,read:Evidence):Authority {
  const scope={installationId,area:"execution" as const};
  const authorize=modelAuthority(async job=>{
    if (job.kind!=="model" || job.deadline<=Date.now()) return null;
    const resource=key(job.callId);
    const record=await store.read<ProjectModelGrant|null>(scope,resource);
    const grant=record?.value;
    if (!grant || grant.externalTransfer!=="anthropic" || !Number.isSafeInteger(grant.expiresAt) ||
        Date.now()>=grant.expiresAt || record.version!==1 || !isDeepStrictEqual(grant.job,job)) return null;
    const {accountId,projectId,issueId,policies,mode,costLimit,limits,lowPriority}=grant;
    const available=await activeModels(policies.map(p=>p.model));
    const evidence=await read({installationId,accountId,projectId,issueId});
    if (!evidence.ok || evidence.issueId!==issueId || evidence.projectId!==projectId ||
        evidence.revision!==grant.revision) return null;
    const facts=evidence.sources.filter(s=>job.sourceRefs.includes(s.sourceId))
      .map(({sourceId,text})=>({sourceId,text}));
    if (facts.length!==job.sourceRefs.length) return null;
    if ((await store.read(scope,resource))?.version!==record.version) return null;
    return {area:{kind:"project" as const,installationId,projectId},facts,available,mode,policies,costLimit,limits,lowPriority,authorized:true,approvalValid:true,
      inputVersion:job.inputVersion,current:()=>Date.now()<Math.min(job.deadline,grant.expiresAt),guard:{resource,version:record.version}};
  });
  return job=>authorize(job).catch(()=>null);
}
