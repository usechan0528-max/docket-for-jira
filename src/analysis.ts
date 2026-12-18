import {reconcileConfiguredBilling} from "./forge/billing-evidence";
import {getAppContext} from "@forge/api";
import {revisions} from "./forge/database";
import {automaticGrant,rulesOnly} from "./forge/interactive";
import {projectEventHandler} from "./forge/hosts/project-events";

function processEvent(event:unknown) {
  const installationId=getAppContext().installationAri.installationId;
  return projectEventHandler({...rulesOnly,installationId,revisions,
    backgroundGrant:projectId=>automaticGrant(revisions,installationId,projectId)
  },event);
}
export async function intake(event:unknown) {
  if(event && typeof event==="object" && "eventType" in event && !("type" in event && event.type==="reconcile"))
  {
    const outcomes=await processEvent(event);
    if(process.env.DOCKET_PROJECT_GRANTS) console.info("Docket project event",outcomes.map(o=>o.outcome).join(",") || "untracked");
  }
}
export async function reconcile() {
  await Promise.all([processEvent({type:"reconcile"}),
    reconcileConfiguredBilling(revisions,getAppContext().installationAri.installationId)]);
}
