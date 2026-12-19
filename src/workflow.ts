import {channelSources} from "./forge/channel-sources";
import {getAppContext} from "@forge/api";
import type {AsyncEvent} from "@forge/events";
import {revisions} from "./forge/database";
import {backgroundAccountAccess,backgroundProjectAccess} from "./forge/jira-evidence";
import {studioAgentContextPort} from "./forge/studio-agent-runtime";
import {createWorkflowRuntime} from "./forge/workflow-runtime";
import {consumeWorkflow,workflowProvider,type WorkflowPorts} from "./forge/workflow-runner";

const queue="docket-workflows";
const ports:WorkflowPorts={
  sources:scope=>channelSources(revisions,scope),
  runtime:createWorkflowRuntime({agentContext:studioAgentContextPort(revisions,backgroundProjectAccess)}),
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
