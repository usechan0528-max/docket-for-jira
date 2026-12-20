import {productionRelayAccess} from "./forge/reply-access";
import {channelSources} from "./forge/channel-sources";
import api,{getAppContext,route} from "@forge/api";
import type {AsyncEvent} from "@forge/events";
import {revisions} from "./forge/database";
import {backgroundAccountAccess,backgroundProjectAccess} from "./forge/jira-evidence";
import {channelSnapshot} from "./forge/channels";
import {studioAgentContextPort} from "./forge/studio-agent-runtime";
import {StudioReportRuntime} from "./forge/studio-report-runtime";
import {createWorkflowRuntime} from "./forge/workflow-runtime";
import {consumeWorkflow,workflowProvider,type WorkflowPorts} from "./forge/workflow-runner";

const queue="docket-workflows";

/**
 * Current access of one account to issue references, checked as that account. Only "issue:KEY"
 * references reach here. A 401/403/404 is a definite no; anything else is unknown, so the report
 * is held rather than sent or dropped.
 */
async function issueAccess(subject:{installationId:string;accountId:string},refs:readonly string[]):Promise<boolean|"unknown"> {
  if(getAppContext().installationAri.installationId!==subject.installationId || !subject.accountId.trim() ||
    subject.accountId.length>255) return false;
  const user=api.asUser(subject.accountId);
  for(const ref of refs) {
    const key=/^issue:([A-Za-z][A-Za-z0-9_]*-\d{1,12}|\d{1,18})$/.exec(ref)?.[1];
    if(!key) return false;
    try {
      const response=await user.requestJira(route`/rest/api/3/issue/${key}?fields=id`);
      if([401,403,404].includes(response.status)) return false;
      if(!response.ok) return "unknown";
    } catch { return "unknown"; }
  }
  return true;
}

/** Proactive report delivery (P08): recipients are resolved again from the stored route on every decision. */
export const reportRuntime=new StudioReportRuntime(revisions,{
  room:async(owner,target)=>{
    const recheck=()=>target.scope.area==="personal" ? backgroundAccountAccess(owner)
      : backgroundProjectAccess({...owner,projectId:target.scope.projectId});
    const snapshot=await channelSnapshot(revisions,target.scope,owner,recheck,{workflowOnly:true,access:backgroundProjectAccess,
      roomId:target.roomId,scopeKey:target.scopeKey,sources:channelSources(revisions,target.scope)});
    return (await snapshot?.live(owner,target.roomId)) ?? null;
  },
  evidenceAccess:issueAccess
});

/** Bounded report pass for the existing scheduled trigger. */
export const reportsDue=(installationId:string)=>reportRuntime.tick(installationId,{maxOwners:10,maxIncidents:20});

const ports:WorkflowPorts={
  productionRelay:installationId=>productionRelayAccess(getAppContext(),installationId),
  reportEvents:reportRuntime,
  sources:scope=>channelSources(revisions,scope),
  runtime:createWorkflowRuntime({agentContext:studioAgentContextPort(revisions,backgroundProjectAccess),
    reports:{emit:(owner,report)=>reportRuntime.emit(owner,report)}}),
  account:backgroundAccountAccess,access:backgroundProjectAccess,
  async publish(ticket){
    const {Queue}=await import("@forge/events");
    await new Queue({key:queue}).push({body:{ticket},concurrency:{key:"docket-execution",limit:2}});
  }
};
export function workflowQueue(store:Parameters<typeof workflowProvider>[0],scope:Parameters<typeof workflowProvider>[1]){
  return workflowProvider(store,scope,ports);
}
export async function consume(event:AsyncEvent){
  if(event.queueName!==queue || !event.body || typeof event.body!=="object" ||
      !("ticket" in event.body) || Object.keys(event.body).length!==1) return;
  await consumeWorkflow(revisions,getAppContext().installationAri.installationId,event.body.ticket,ports);
}
