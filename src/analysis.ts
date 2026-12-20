import {reconcileConfiguredBilling} from "./forge/billing-evidence";
import {getAppContext} from "@forge/api";
import {revisions} from "./forge/database";
import {projectGuardian} from "./forge/guardian-runtime";
import {automaticGrant,rulesOnly} from "./forge/interactive";
import {approvedSnapshot,consumeApproval,automaticReview} from "./forge/background-review";
import type {AsyncEvent} from "@forge/events";
import {queuedProjectEvent,projectEventHandler,type ProjectEventDeps} from "./forge/hosts/project-events";
import {consumeProject,pushProject,PROJECT_QUEUE} from "./forge/project-queue";
import {ProjectRecords} from "./forge/hosts/project";
import {activeTestControls} from "./forge/test-controls";

function processEvent(event:unknown,observe?:ProjectEventDeps["observe"]) {
  const installationId=getAppContext().installationAri.installationId;
  return projectEventHandler({...rulesOnly,installationId,revisions,
    backgroundGrant:projectId=>automaticReview(revisions,installationId,projectId,automaticGrant),
    guardianFor:(projectId,grant)=>projectGuardian(revisions,installationId,projectId,grant),
    ...(observe?{observe}:{})
  },event);
}
export async function intake(event:unknown) {
  const body=queuedProjectEvent(event);
  if(body) await pushProject(body);
}
export async function consume(event:AsyncEvent) {
  if(event.queueName!==PROJECT_QUEUE) return;
  const context=getAppContext();
  const installationId=context.installationAri.installationId;
  const approved=approvedSnapshot.safeParse(event.body);
  if(approved.success){
    await consumeApproval({...rulesOnly,installationId,revisions,backgroundGrant:async()=>null,
      guardianFor:(projectId,grant)=>projectGuardian(revisions,installationId,projectId,grant)},automaticGrant,approved.data);
    return;
  }
  const outcomes=await consumeProject({store:revisions,installationId,push:pushProject,
    projects:()=>ProjectRecords.indexed(revisions,installationId),
    controls:activeTestControls(()=>context.environmentType,installationId),process:processEvent},event.body);
  if(outcomes && process.env.DOCKET_PROJECT_GRANTS) console.info("Docket project event",outcomes.map(o=>o.outcome).join(",") || "untracked");
}
export async function reconcile() {
  // The hourly trigger only queues the check: analysis runs in the queue consumer, within its time limit.
  await Promise.all([pushProject({type:"reconcile"}),
    reconcileConfiguredBilling(revisions,getAppContext().installationAri.installationId)]);
}
