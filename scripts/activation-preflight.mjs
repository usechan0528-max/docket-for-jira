// Offline inspection only. Read the locally built policy and gates, never credentials or a live site.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parse} from "yaml";
import {inspectBuild} from "./forge-preflight.mjs";
import {FIRST_INTEGRATION_GATES} from "../dist/forge/hosts/common.js";
import {FIRST_INTEGRATION_LAYER,JIRA_WRITE_ACTIONS} from "../dist/domain/policy/catalog.js";

export function inspectActivation(manifest) {
  const failures=inspectBuild(manifest,false).filter(code=>code!=="NOT_LOGGED_IN");
  const blockedActions=[...JIRA_WRITE_ACTIONS].filter(action=>FIRST_INTEGRATION_LAYER.modes[action]==="disabled");
  const writesDisabled=FIRST_INTEGRATION_GATES.jiraWrites===false &&
    blockedActions.length>0 && blockedActions.length===JIRA_WRITE_ACTIONS.size;
  const guardianDisabled=FIRST_INTEGRATION_GATES.guardian===false;
  if(!writesDisabled) failures.push("JIRA_WRITE_BOUNDARY_CHANGED");
  if(!guardianDisabled) failures.push("GUARDIAN_BOUNDARY_CHANGED");
  const delivery=manifest.modules?.scheduledTrigger?.find(t=>t.key==="scheduled-messages");
  if(delivery?.interval!=="fiveMinute" || !manifest.modules?.function?.some(
    f=>f.key===delivery.function && f.handler==="delivery.tick")) failures.push("DELIVERY_TRIGGER_MISSING");
  return {mode:"offline",liveReady:false,identityChecked:false,writesDisabled,guardianDisabled,
    blockedActions,failures,requiredEvidence:["site_permissions_and_revocation","confirmed_write_and_reconciliation",
      "guardian_observe_comparison","shared_limits_and_stop","billing_and_isolation"]};
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const result=inspectActivation(parse(readFileSync("manifest.yml","utf8")));
  console.log(JSON.stringify(result,null,2));
  process.exitCode=result.failures.length?1:0;
}
