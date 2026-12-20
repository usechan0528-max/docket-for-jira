import {randomUUID} from "node:crypto";
import api,{route} from "@forge/api";
import {z} from "zod";
import {handleGuardianConfigure,resolvePolicy} from "../../domain/guardian";
import {GUARDIAN_MODES,type Area,type InstallationGuardianPolicy} from "../../domain/guardian/types";
import {forgePermissions} from "../permissions";
import type {RevisionStore} from "../storage";
import {revisionGuardianPolicyStore} from "./guardian";
import {activation} from "../activation";
import {observation} from "../guardian-runtime";
import {fail,ok,ids,type Caller} from "./common";

const positive=z.number().int().positive().safe();
const fields={expectedVersion:ids.version,idempotencyKey:ids.key,mode:z.enum(GUARDIAN_MODES)};
const schema=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("status")}),
  z.strictObject({action:z.literal("area"),...fields,installationVersion:positive}),
  z.strictObject({action:z.literal("installation"),...fields,personal:z.boolean(),project:z.boolean(),
    limits:z.strictObject({maxCostPerReview:positive,maxConcurrent:positive,timeoutMs:positive,
      isolateAfterFailures:positive,isolateAfterAlerts:positive})})
]);

// Version zero is an unconfigured site. The first administrator save requires every ceiling.
const empty:InstallationGuardianPolicy={version:0,adjustable:{personal:[],project:[]},
  settings:{mode:"off",reporting:"activity",sensitivity:"standard",extraRules:[],
    limits:{maxCostPerReview:0,maxConcurrent:0,timeoutMs:0,isolateAfterFailures:0,isolateAfterAlerts:0}}};

async function siteAdmin(){
  try{
    const result=await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    return result.ok && (await result.json())?.permissions?.ADMINISTER?.havePermission===true;
  }catch{return false;}
}

// The preferences endpoint has no reviewer, model, execution or budget ports.
export async function guardianPreferences(store:RevisionStore,caller:Caller,input:unknown){
  const parsed=schema.safeParse(input);
  if(!parsed.success) return fail("INVALID_INPUT");
  const {installationId,accountId,projectId,moduleKey}=caller;
  const personal=moduleKey==="docket-global";
  if(!personal && (moduleKey!=="docket-project" || !projectId)) return fail();
  const allowed=async()=>personal || !!projectId &&
    (await forgePermissions(accountId).project(accountId,projectId))?.admin===true;
  if(!await allowed()) return fail();
  const area:Area=personal?{kind:"personal",installationId,ownerAccountId:accountId}:
    {kind:"project",installationId,projectId:projectId!};
  const enabled=activation(installationId,projectId)?.guardian===true;
  const policies=revisionGuardianPolicyStore(store,enabled?observation:empty);
  const request=parsed.data;
  const admin=personal && await siteAdmin();
  if(request.action!=="status"){
    const site=await policies.getInstallation(installationId);
    if(request.action==="installation" && !admin) return fail();
    if(request.action==="area" && request.installationVersion!==site.version) return fail("VERSION_CONFLICT");
    const targetRef=request.action==="installation"?{level:"installation"}:
      area.kind==="project"?{level:"project",projectId:area.projectId}:{level:"personal"};
    const settings=request.action==="installation"?{
      settings:{mode:request.mode,limits:request.limits},
      adjustable:{...site.adjustable,...Object.fromEntries((["personal","project"] as const).map(level=>[
        level,[...site.adjustable[level].filter(f=>f!=="mode"),...(request[level]?["mode"]:[])]
      ]))}
    }:{settings:{mode:request.mode}};
    const result=await handleGuardianConfigure({installationId,accountId,jiraAdmin:admin,
      projectAdminOf:area.kind==="project"?[area.projectId]:[]},{
      targetRef,requestId:randomUUID(),expectedVersion:request.expectedVersion,
      idempotencyKey:request.idempotencyKey,input:settings
    },{store:policies,clock:{now:Date.now}});
    if(!result.ok) return fail(result.code==="VERSION_CONFLICT"?"VERSION_CONFLICT":"NOT_AVAILABLE");
  }
  const site=await policies.getInstallation(installationId);
  const local=await policies.getOverride(area);
  const policy=resolvePolicy(site,local,area);
  if(!await allowed()) return fail();
  const canManageSite=admin && await siteAdmin();
  return ok({configured:policy.mode,effective:(enabled && !personal)?policy.mode:"off",
    gated:!(enabled && !personal),ceiling:site.settings.mode,installationVersion:site.version,
    version:local?.version??0,adjustable:site.adjustable[area.kind].includes("mode"),canManageSite,
    ...(canManageSite?{installation:{limits:site.settings.limits,personal:site.adjustable.personal.includes("mode"),
      project:site.adjustable.project.includes("mode")}}:{})});
}
