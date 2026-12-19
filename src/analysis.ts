import {reconcileConfiguredBilling} from "./forge/billing-evidence";
import {getAppContext} from "@forge/api";
import {revisions} from "./forge/database";
import {automaticGrant,rulesOnly} from "./forge/interactive";
import type {AsyncEvent} from "@forge/events";
import {queuedProjectEvent,projectEventHandler} from "./forge/hosts/project-events";

function processEvent(event:unknown) {
  const installationId=getAppContext().installationAri.installationId;
  return projectEventHandler({...rulesOnly,installationId,revisions,
    backgroundGrant:projectId=>automaticGrant(revisions,installationId,projectId)
  },event);
}
const queue="docket-projects";
export async function intake(event:unknown) {
  const body=queuedProjectEvent(event);
  if(!body) return;
  const {Queue}=await import("@forge/events");
  await new Queue({key:queue}).push({body,concurrency:{key:"project-analysis",limit:1}});
}
export async function consume(event:AsyncEvent) {
  if(event.queueName!==queue || !queuedProjectEvent(event.body)) return;
  const outcomes=await processEvent(event.body);
  if(process.env.DOCKET_PROJECT_GRANTS) console.info("Docket project event",outcomes.map(o=>o.outcome).join(",") || "untracked");
}
export async function reconcile() {
  await Promise.all([processEvent({type:"reconcile"}),
    reconcileConfiguredBilling(revisions,getAppContext().installationAri.installationId)]);
}
