import {snapshotGrant,revision,consentResource,type Snapshots} from "./snapshot-grant";
import {activation,writeAccess} from "./activation";
import {conversionChoices} from "./hosts/conversion-choices";
import {contentHash} from "../domain/actions";
import {guardianPreferences} from "./hosts/guardian-preferences";
import {judgeModel} from "./judge-model";
import {backgroundReview} from "./background-review";
import {primaryProvider} from "./judging";
import {scopeControls} from "./hosts/scope-controls";
import {authorizedProject} from "./sol-project";
import {pushProject} from "./project-queue";
import {activeTestControls,eventControls,testEventsHost} from "./test-controls";
import {ALL_ROLES} from "../domain/library/catalog";
import {projectEventHandler,queuedProjectEvent} from "./hosts/project-events";
import {trialSender,trialPhases,trialResource,trialState,runRole,projectModel,type TrialLedger} from "./sol";
import {transmit} from "./sol-transport";
import {reserveAttempt,verifyAnalysis} from "./openai-check";
import api, {route,getAppContext} from "@forge/api";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {callerFrom,fail,guarded,ok,type Caller} from "./hosts/common";
import {projectHost,projectWorkSource,ProjectRecords,runtimeSettings,type ProjectHostDeps} from "./hosts/project";
import {workspaceFor,workspaceHost,type WorkspaceHostDeps} from "./hosts/workspace";
import {liveApprovals} from "./action-policy";
import {actionIdFor,jiraActionsHost,type JiraActionsHostDeps} from "./hosts/jira-actions";
import {FIRST_INTEGRATION_GATES} from "./hosts/common";
import {revisionControlStore} from "./hosts/safety";
import {approvalsHost,type ApprovalReportSink} from "./hosts/approvals";
import {resolveJiraIssue,jiraChoices,forgeJiraWorkPort,forgeJiraGateway,forgeTargetResolver,forgeCurrentFields,forgeCreateMeta} from "./hosts/jira-write-forge";
import {reviewQueue} from "./review-runtime";
import {authorizeRelease} from "./review-grant";
import {releaseReviewHost} from "./hosts/release-review";
import {ReleaseTeamStore} from "./release-store";
import {releaseJira} from "./release-jira";
import {forgePermissions} from "./permissions";
import {projectEvidence} from "./project-evidence";
import {withNames} from "./people";
import {studioTeamDirectory} from "./studio-feed";
import type {RevisionStore} from "./storage";
import type {Ledger} from "../domain/runs";
import {initialLedger} from "../domain/runs";
import {scopeKey,stopCheck} from "../domain/safety-center/controls";

const now=()=>new Date().toISOString();
const disabled=():never=>{throw Error("DISABLED");};
// Deterministic facts remain available. No synthetic estimates or paid requests.
export const rulesOnly:Pick<ProjectHostDeps,"budget"|"interpreter"|"clock">={
  clock:now,interpreter:{role:"reviewer",modelVersion:"disabled",interpret:disabled},
  budget:{reserve:()=>({ok:false,reason:"not_authorized"}),settle:disabled,release:disabled}
};
type Grant={accountId:string;epoch:number|string;generation:number};
const resource="project:offline-reader";
const project=(installationId:string,projectId:string)=>({area:"project" as const,installationId,projectId});
async function projectFence(store:RevisionStore,installationId:string,projectId:string) {
  const row=await store.read<Ledger>({area:"execution",installationId},"ledger");
  const {controls,safety}=row?.value ?? initialLedger();
  if(safety.stopped || (controls && stopCheck(controls)({kind:"project",installationId,projectId}))) return null;
  const projectKey=scopeKey({kind:"area",area:{kind:"project",installationId,projectId}});
  const installKey=scopeKey({kind:"installation"});
  return {
    legacy:controls?.stopEpoch ?? safety.stopEpoch,
    scoped:JSON.stringify([safety.stopEpoch,controls?.scopes[installKey]?.version??0,controls?.scopes[projectKey]?.version??0])
  };
}

async function epoch(store:RevisionStore,installationId:string,projectId:string) {
  return (await projectFence(store,installationId,projectId))?.legacy ?? null;
}

export async function authorizeBackground(store:RevisionStore,context:unknown,enable:boolean) {
  const caller=callerFrom(context,"docket-settings");
  if(!caller?.projectId) return false;
  const {installationId,projectId,accountId}=caller;
  if(!(await forgePermissions(accountId).project(accountId,projectId))?.admin) return false;
  const current=await projectFence(store,installationId,projectId);
  if(enable && current===null) return false;
  const generation=(await new ProjectRecords(store,installationId,projectId).settings(now)).value.generation;
  await store.transition<Grant|null,void>(project(installationId,projectId),resource,null,()=>({
    state:enable?{accountId,epoch:current!.scoped,generation}:null,result:undefined
  }));
  return true;
}

export async function automaticGrant(store:RevisionStore,installationId:string,projectId:string,
  expectedGrant?:{actor:string}|{version:number}) {
  const scope=project(installationId,projectId);
  const saved=await store.read<Grant|null>(scope,resource);
  if(!saved?.value || (expectedGrant && ("actor" in expectedGrant?
    saved.value.accountId!==expectedGrant.actor:saved.version!==expectedGrant.version)))return null;
  const {accountId,epoch:expected,generation}=saved.value;
  const user=()=>api.asUser(accountId);
  let stage="settings",status=0;
  async function check() {
    const settings=await new ProjectRecords(store,installationId,projectId).settings(now);
    stage="generation";
    if(settings.value.generation!==generation) throw Error("STOPPED");
    stage="epoch";
    const fence=await projectFence(store,installationId,projectId);
    // Existing grants retain their original global revocation boundary until renewed.
    if(!fence || expected!==(typeof expected==="number"?fence.legacy:fence.scoped)) throw Error("STOPPED");
    stage="revision";
    if((await store.read(scope,resource))?.version!==saved!.version) throw Error("STOPPED");
    stage="request";
    const response=await user().requestJira(route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`,
      {headers:{Accept:"application/json"}});
    stage="http";
    status=response.status;
    const perms=response.ok && (await response.json())?.permissions;
    if(perms?.ADMINISTER_PROJECTS?.havePermission!==true || perms?.BROWSE_PROJECTS?.havePermission!==true)
      throw Error("NOT_AVAILABLE");
  }
  try { await check(); } catch {
    if(process.env.DOCKET_PROJECT_GRANTS) console.warn("Docket project background permission unavailable",stage,status);
    return null;
  }
  const source=projectEvidence(scope,undefined,user);
  const validate=async()=>{
    await check();
    if(!integrationEnabled(installationId))throw Error("DISABLED");
    const settings=(await new ProjectRecords(store,installationId,projectId).settings(now)).value;
    if(!settings.enabled || settings.paused || settings.mode!=="automatic")throw Error("STOPPED");
    const res=await user().requestJira(route`/rest/api/3/issue/DEMO-1?fields=project,summary,status,creator`);
    const item=res.ok && await res.json();
    if(typeof item?.id!=="string" || !item.id || item.key!=="DEMO-1" || item.fields?.project?.id!==projectId ||
       item.fields?.summary!=="Docket QA – Completion Check" || item.fields?.status?.name!=="미해결" ||
       item.fields?.creator?.accountId!==accountId)throw Error("NOT_AVAILABLE");
    return item.id as string;
  };
  const model=integrationEnabled(installationId)?
    projectModel(trialSender(store,installationId,"Project",validate,transmit)):
    authorizedProject(store,{installationId,projectId,accountId,generation},source,async()=>{
      await check();
      return runtimeSettings((await new ProjectRecords(store,installationId,projectId).settings(now)).value);
    },async key=>{
      if(!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key))throw Error("NOT_AVAILABLE");
      const response=await user().requestJira(route`/rest/api/3/issue/${key}?fields=project`);
      const item=response.ok && await response.json();
      if(item?.key!==key || item.fields?.project?.id!==projectId)throw Error("NOT_AVAILABLE");
      return item.id;
    });
  return {model,validate,accountId,version:saved.version,jira:{
    async listIssues(id:string,cursor:string|null) {
      await check();const page=await source.listIssues(id,cursor);await check();return page;
    },
    async getIssue(id:string) {
      await check();const issue=await source.getIssue(id);await check();return issue;
    }
  }};
}

export function workspaceDeps(store:RevisionStore,caller:Caller):WorkspaceHostDeps {
  return {revisions:store,clock:{now},directory:studioTeamDirectory(store,caller),
    jira:()=>forgeJiraWorkPort(),requests:projectWorkSource({
      ...rulesOnly,revisions:store,permissions:forgePermissions(caller.accountId),
      jira:(_,projectId)=>projectEvidence({installationId:caller.installationId,projectId})
    },caller),
    runs:{async stopTask(scope,taskId) {
      if(scope.ownerId!==caller.accountId || scope.installationId!==caller.installationId) disabled();
      const target={kind:"task" as const,taskId};
      const key=scopeKey(target);
      await store.transition({installationId:scope.installationId,area:"execution"},"ledger",initialLedger(),state=>{
        const c=state.controls ?? {installationId:scope.installationId,revision:0,stopEpoch:0,scopes:{}};
        const old=c.scopes[key];
        const time=Date.now();
        const control={target,state:"terminated" as const,version:(old?.version??0)+1,
          changedAt:time,stoppedAt:time,changedBy:caller.accountId};
        return {state:{...state,controls:{...c,revision:c.revision+1,stopEpoch:c.stopEpoch+1,
          scopes:{...c.scopes,[key]:control}}},result:undefined};
      });
    }}};
}

const request=z.object({action:z.string()}).passthrough();
export function interactive(store:RevisionStore,moduleKey:string,context:unknown,routeName:string,input:unknown,
  reportSink?:ApprovalReportSink) {
  return guarded<unknown>(async()=>{
    const caller=callerFrom(context,moduleKey);
    const parsed=request.safeParse(input);
    if(!caller || !parsed.success) return fail();
    const {installationId,accountId,projectId}=caller;
    const {action}=parsed.data;
    const global=moduleKey==="docket-global";
    if(routeName==="guardian.preferences") return guardianPreferences(store,caller,input);
    if(routeName==="safety.scope") return scopeControls(store,caller,input);
    if(routeName==="workspace.call" && global && action==="waitingOn.detail") {
      const link=z.strictObject({
        action:z.literal("waitingOn.detail"),detailProjectId:z.string().regex(/^[1-9]\d{0,254}$/),
        requestId:z.string().trim().min(1).max(256),timeZone:z.string().min(1).max(64).optional()
      }).safeParse(input);
      if(!link.success) return fail();
      const {detailProjectId, ...query}=link.data;
      // Only this read goes through the project host, which checks browse and source access.
      return projectHost({...rulesOnly,revisions:store,permissions:forgePermissions(accountId),
        jira:()=>projectEvidence({installationId,projectId:detailProjectId})},
        {...caller,projectId:detailProjectId},query);
    }
    if(routeName==="workspace.call" && global && action==="teams") {
      const items=await studioTeamDirectory(store,caller).personalTeams(installationId,accountId);
      return ok({items});
    }
    if(routeName==="workspace.call" && global)
      return workspaceHost(workspaceDeps(store,caller),caller,input);
    const enabled=activation(installationId,projectId);
    const access=writeAccess(installationId,projectId);
    let canWrite=!!access?.writes;
    if(access?.reviewer && routeName==="jira.actions" && global && action.startsWith("convert") && action!=="convertReconcile"){
      const target=z.object({projectId:z.string().regex(/^[1-9]\d{0,17}$/)}).parse(input);
      canWrite=(await forgePermissions(accountId).project(accountId,target.projectId))?.admin===true;
    }
    const jiraDeps=():JiraActionsHostDeps=>({
      gates:{...FIRST_INTEGRATION_GATES,jiraWrites:canWrite},revisions:store,jira:forgeJiraGateway(caller),
      resolver:forgeTargetResolver(caller),fields:forgeCurrentFields,createMeta:forgeCreateMeta,
      controls:revisionControlStore(store),approvals:liveApprovals(store,caller,reportSink),
      tasks:owner=>workspaceFor(workspaceDeps(store,owner),owner)
    });
    if(routeName==="jira.actions" && global) {
      if(action==="creationProjects" || action==="creationTypes")
        return access?conversionChoices(access,input):fail("DISABLED");
      if(action==="resolveIssue"){
        const cmd=z.strictObject({action:z.literal("resolveIssue"),issueKey:z.string()}).parse(input);
        const issue=await resolveJiraIssue(cmd.issueKey,accountId,access);
        return issue?ok(issue):fail("NOT_AVAILABLE");
      }
      if(action==="choices"){
        if(!access) return fail("DISABLED");
        const cmd=z.strictObject({action:z.literal("choices"),issueId:z.string().regex(/^[1-9]\d{0,17}$/),
          kind:z.enum(["priority","transition"])}).parse(input);
        const choices=await jiraChoices(cmd.issueId,cmd.kind,access.projectId,access.key,accountId);
        return choices?ok(choices):fail("NOT_AVAILABLE");
      }
      const review=["pending","draft","get","preview","reconcile","convertPreview","convertReconcile"];
      const gated=["confirm","convertConfirm","convertRequestApproval","requestApproval"];
      if(!review.includes(action) && !(canWrite && gated.includes(action)))
        return fail("DISABLED");
      return jiraActionsHost(jiraDeps(),caller,input);
    }
    if(routeName==="approval.call" && (global || moduleKey==="docket-project")) {
      if(action==="requestTeamMemory" && !global && projectId)
        return approvalsHost(liveApprovals(store,caller,reportSink),caller,input);
      const detailProjectId=z.string().regex(/^[1-9]\d{0,254}$/).optional();
      const confirmation={detailProjectId,
        requestId:z.string().trim().min(1).max(128),confirmed:z.literal(true),
        expectedVersion:z.number().int().positive(),idempotencyKey:z.string().min(8).max(128)
      };
      const approval=z.discriminatedUnion("action",[
        z.strictObject({action:z.literal("list"),offset:z.number().int().nonnegative().optional(),limit:z.number().int().positive().max(100).optional(),filter:z.enum(["all","awaiting_me","requested_by_me"]).optional()}),
        z.strictObject({action:z.literal("get"),requestId:confirmation.requestId,detailProjectId}),
        z.strictObject({action:z.literal("decide"),...confirmation,
          decision:z.enum(["approve","reject","request_changes"]),comment:z.string().trim().min(1).max(2000).optional()}),
        z.strictObject({action:z.literal("cancel"),...confirmation})
      ]).safeParse(input);
      if(!approval.success || (!global && !projectId)) return fail();
      const {confirmed:_,detailProjectId:linked,...command}={
        confirmed:undefined as boolean|undefined,detailProjectId:undefined as string|undefined,...approval.data
      };
      if(linked && (!global || !(await forgePermissions(accountId).project(accountId,linked))?.browse)) return fail();
      if(global && command.action==="list"){
        const ids=new Set(await ProjectRecords.indexed(store,installationId));
        const scopes:({kind:"personal"}|{kind:"project";projectId:string})[]=[{kind:"personal"}];
        for(const id of ids){
          if(!detailProjectId.safeParse(id).success || !(await forgePermissions(accountId).project(accountId,id))?.browse) continue;
          scopes.push({kind:"project",projectId:id});
        }
        return approvalsHost(liveApprovals(store,caller,reportSink),{...caller,projectId:undefined},{...command,scopes});
      }
      const bound=global?{...caller,projectId:linked}:caller;
      const query=global && !linked && command.action!=="list" ? {...command,scope:{kind:"personal"}} : command;
      return approvalsHost(liveApprovals(store,bound,reportSink),bound,query);
    }
    if(!projectId || !["docket-project","docket-settings","docket-issue"].includes(moduleKey)) return fail();
    if(routeName==="release.review" && moduleKey==="docket-project") {
      if(action==="room.open") return fail();
      if(action.startsWith("review.") && action!=="review.status" && await epoch(store,installationId,projectId)===null)
        return fail("STOPPED");
      return releaseReviewHost({...(enabled?.reviews?{authorize:task=>authorizeRelease(store,task)}:{}),store:actor=>new ReleaseTeamStore(store,actor),queue:reviewQueue(store,caller),
        clock:{now},ids:{next:prefix=>prefix+"-"+randomUUID()},
        reader:subject=>releaseJira({...subject,policy:async()=>runtimeSettings(
          (await new ProjectRecords(store,installationId,projectId).settings(now)).value).policy})},caller,input);
    }
    if(routeName!=="project.call") return fail();
    if(moduleKey==="docket-project" && action==="followUp.status"){
      const cmd=z.strictObject({action:z.literal("followUp.status"),requestId:z.string().min(1).max(256),
        expectedVersion:z.number().int().nonnegative(),actionId:z.string(),payloadHash:z.string(),
        draftVersion:z.number().int().positive().default(1)}).parse(input);
      const actionId=actionIdFor(caller,"follow-"+contentHash([projectId,cmd.requestId,cmd.expectedVersion]));
      if(actionId!==cmd.actionId) return fail();
      const result=await jiraActionsHost(jiraDeps(),caller,{action:"get",actionId});
      if(!result.ok) return result;
      const saved=z.object({payloadHash:z.literal(cmd.payloadHash),draftVersion:z.literal(cmd.draftVersion),
        dispatch:z.object({status:z.string()}).nullable()}).parse(result.data);
      return ok({status:saved.dispatch?.status??"unknown"});
    }
    if(canWrite && moduleKey==="docket-project" && (action==="followUp.preview" || action==="followUp.post")){
      const base={requestId:z.string().trim().min(1).max(256)};
      const cmd=z.discriminatedUnion("action",[
        z.strictObject({...base,action:z.literal("followUp.preview")}),
        z.strictObject({...base,action:z.literal("followUp.post"),expectedVersion:z.number().int().nonnegative(),
          confirmed:z.literal(true),actionId:z.string().min(1).max(128),payloadHash:z.string().min(1).max(128),
          draftVersion:z.number().int().positive().default(1)})
      ]).parse(input);
      const issueId=cmd.requestId.split("/")[0]!;
      const refresh=(version?:number)=>projectHost({...rulesOnly,revisions:store,permissions:forgePermissions(accountId),
        jira:()=>projectEvidence({installationId,projectId})},caller,version===undefined?
        {action:"followUp.preview",requestId:cmd.requestId}:{action:"followUp.copy",requestId:cmd.requestId,expectedVersion:version});
      const fresh=await refresh(cmd.action==="followUp.post"?cmd.expectedVersion:undefined);
      if(!fresh.ok) return fresh;
      const {text,resultVersion}=z.object({text:z.string(),resultVersion:z.number()}).parse(fresh.data);
      if(!(await forgePermissions(accountId).project(accountId,projectId))?.admin)
        return cmd.action==="followUp.preview"?fresh:fail("NOT_AVAILABLE");
      const payload={kind:"comment",issueId,body:text};
      const idempotencyKey="follow-"+contentHash([projectId,cmd.requestId,resultVersion]);
      const deps={...jiraDeps(),followUp:{requestId:cmd.requestId,resultVersion,projectId,async current(){
        const updated=await refresh(resultVersion);
        return updated.ok && (updated.data as {text:string}).text===text && !!writeAccess(installationId,projectId)?.writes;
      }}};
      if(cmd.action==="followUp.post"){
        if(cmd.actionId!==actionIdFor(caller,idempotencyKey) || contentHash(payload)!==cmd.payloadHash) return fail("STALE_DRAFT");
        return jiraActionsHost(deps,caller,{action:"confirm",actionId:cmd.actionId,payloadHash:cmd.payloadHash,
          draftVersion:cmd.draftVersion,confirmed:true,idempotencyKey:"post-"+cmd.actionId});
      }
      const prepared=await jiraActionsHost(deps,caller,{action:"draft",idempotencyKey,payload});
      if(!prepared.ok) return fresh;
      const {actionId,payloadHash,dispatch,draftVersion}=z.object({actionId:z.string(),payloadHash:z.string(),draftVersion:z.number().int().positive(),
        dispatch:z.object({status:z.string()}).nullable()}).parse(prepared.data);
      if(dispatch && ["sending","succeeded","unknown"].includes(dispatch.status)) return fresh;
      return ok({text,resultVersion,posting:{actionId,payloadHash,draftVersion}});
    }
    if(action==="analysis.consent" && enabled?.reviews && moduleKey==="docket-project"){
      const {issueKey}=z.strictObject({action:z.literal("analysis.consent"),confirmed:z.literal(true),
        issueKey:z.string().max(64).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/)}).parse(input);
      if(!issueKey.startsWith(enabled.key+"-") || !(await forgePermissions(accountId).project(accountId,projectId))?.admin) return fail();
      const res=await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`);
      const issue=res.ok && await res.json();
      if(issue?.key!==issueKey || issue.fields?.project?.id!==projectId) return fail();
      const live=await projectEvidence({installationId,projectId}).getIssue(issue.id);
      if(live.kind!=="facts") return fail();
      const snapshot=snapshotGrant(enabled,accountId,live.facts,live.labels);
      const records=new ProjectRecords(store,installationId,projectId);
      const settings=(await records.settings(now)).value;
      if(!snapshot || !settings.enabled || settings.paused || await epoch(store,installationId,projectId)===null) return fail();
      const revisionId=revision(live.facts);
      const changed=await store.transition<Snapshots,boolean>(records.project,consentResource,{},state=>({
        state:{...state,[issueKey]:{snapshot,revision:revisionId,generation:settings.generation}},
        result:state[issueKey]?.revision!==revisionId || state[issueKey]?.generation!==settings.generation ||
          state[issueKey]?.snapshot.accountHash!==snapshot.accountHash ||
          state[issueKey]?.snapshot.expiresAt!==snapshot.expiresAt}));
      if(changed && settings.mode==="automatic"){
        const event=queuedProjectEvent({eventType:"avi:jira:updated:issue",issue:{id:issue.id,fields:{project:{id:projectId}}},
          timestamp:contentHash([revisionId,settings.generation,snapshot.accountHash,snapshot.expiresAt])});
        if(event) await pushProject(event);
      }
      return ok({issueKey});
    }
    if(["sol.sync","sol.role","sol.usage"].includes(action)){
      if(!["docket-settings","docket-project"].includes(moduleKey) || !integrationEnabled(installationId) ||
         !(await forgePermissions(accountId).project(accountId,projectId))?.admin) return fail();
      const grant=await automaticGrant(store,installationId,projectId);
      if(!grant || grant.accountId!==accountId) return fail();
      await grant.validate();
      if(action==="sol.role"){
        const {role}=z.strictObject({action:z.literal("sol.role"),role:z.string()}).parse(input);
        const run=await runRole(role,trialSender(store,installationId,role,grant.validate,transmit));
        if(!run.output)return fail();
        await grant.validate();
        return ok({role,conclusion:run.output.conclusion});
      }
      if(action==="sol.sync"){
        const [outcome]=await projectEventHandler({...rulesOnly,installationId,revisions:store,
          backgroundGrant:async id=>id===projectId?grant:null},{type:"reconcile",projectId});
        if(outcome?.outcome!=="processed")return fail();
      }
      const ledger=await store.read<TrialLedger>({area:"execution",installationId},trialResource);
      const tracking=await new ProjectRecords(store,installationId,projectId).tracking();
      return ok({...ledger?.value??trialState(),phases:trialPhases(tracking.value.runtime?.issues??[],await grant.validate())});
    }
    const controls=activeTestControls(()=>getAppContext().environmentType,installationId);
    const testing=!!controls?.events && (moduleKey==="docket-settings" || moduleKey==="docket-project") && controls.installationId===installationId &&
      controls.projectId===projectId && controls.accountId===accountId;
    if(action.startsWith("test.")) {
      if(!testing || !(await forgePermissions(accountId).project(accountId,projectId))?.admin) return fail();
      const view=await testEventsHost(eventControls(store,installationId,projectId),{projectId,push:pushProject,
        async issueId(key) {
          const res=await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=project`);
          const issue=res.ok && await res.json();
          return issue?.key===key && issue.fields?.project?.id===projectId && typeof issue.id==="string" ? issue.id : null;
        }},input);
      return view?ok(view):fail("INVALID_INPUT");
    }
    if(moduleKey==="docket-issue" && action==="openai.verify") {
      if(!caller.issueId || !z.strictObject({action:z.literal("openai.verify")}).safeParse(input)
        || !trialEnabled(installationId)) return fail();
      const issueId=caller.issueId;
      const result=await verifyAnalysis({projectId,issueId,
        epoch:()=>epoch(store,installationId,projectId),
        read:async()=>{
          const res=await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}?fields=summary,status,project,creator`);
          const issue=res.ok && await res.json();
          return issue?.fields?.creator?.accountId===accountId?issue:null;
        },
        reserve:()=>store.transition({area:"execution",installationId},"openai-qa-v1",{used:0},
          state=>({state:{used:reserveAttempt(state.used)},result:true})),
        send:transmit});
      return ok(result);
    }
    if(action==="analysis.queueSnapshot" || action==="analysis.autoQA"){
      const accepted=await backgroundReview(store,caller,automaticGrant,input);
      return accepted?ok(accepted):fail("CONFIRMATION_REQUIRED");
    }
    if(moduleKey==="docket-issue" && (!caller.issueId || !["completionCheck","analysis.analyzeNow"].includes(action) ||
      (parsed.data.issueId!==undefined && parsed.data.issueId!==caller.issueId))) return fail();
    if(action==="background.set" && moduleKey!=="docket-issue") {
      const change=z.strictObject({action:z.literal("background.set"),enabled:z.boolean()}).parse(input);
      if(!await authorizeBackground(store,context,change.enabled))return fail();
      if(change.enabled && (enabled?.reviews || integrationEnabled(installationId) || process.env.DOCKET_SOL_PROJECT_GRANT)){
        // The first full check can take minutes: the queue consumer runs it, not this request.
        await pushProject({type:"reconcile",projectId,hop:0});
      }
      return ok({enabled:change.enabled});
    }
    if(action==="analysis.replay" && (moduleKey!=="docket-project" ||
       await epoch(store,installationId,projectId)===null))return fail("STOPPED");
    let command=input;
    if(action==="analysis.analyzeNow" || action==="completionCheck") {
      if(action==="analysis.analyzeNow" && await epoch(store,installationId,projectId)===null) return fail("STOPPED");
      const key=parsed.data.issueKey;
      if(key!==undefined) {
        if(typeof key!=="string" || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)) return fail();
        const res=await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=project`);
        const issue=res.ok && await res.json();
        if(issue?.key!==key || issue.fields?.project?.id!==projectId ||
           (caller.issueId && issue.id!==caller.issueId)) return fail();
        command={action,issueId:issue.id};
      } else if(caller.issueId) command={action,issueId:caller.issueId};
    }
    const managed=!!process.env.DOCKET_JUDGE_START && getAppContext().environmentType==="PRODUCTION";
    const chosen=managed?primaryProvider("PRODUCTION"):undefined;
    let judge:ReturnType<typeof judgeModel>|undefined;
    if(action==="analysis.analyzeNow" && (managed || parsed.data.provider!==undefined)){
      // The browser echoes the provider it displayed. It cannot choose a different destination.
      if(!chosen || parsed.data.provider!==chosen || moduleKey!=="docket-issue" || !caller.issueId ||
        parsed.data.confirmTransfer!==true)return fail("CONFIRMATION_REQUIRED");
      const fence=await projectFence(store,installationId,projectId);
      if(!fence)return fail("STOPPED");
      const records=new ProjectRecords(store,installationId,projectId);
      const start=await records.settings(now);
      judge=judgeModel(chosen,{installationId,projectId,cloudId:caller.cloudId,issueId:caller.issueId},
        projectEvidence({installationId,projectId}),async()=>{
          const live=await records.settings(now);
          if(live.rev!==start.rev || (await projectFence(store,installationId,projectId))?.scoped!==fence.scoped)
            throw Error("STOPPED");
          return runtimeSettings(live.value);
        });
    }
    let previewIssueId:string|undefined;
    if(action==="policy.preview" && parsed.data.sample!==undefined){
      const sample=z.strictObject({key:z.string().regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/),
        provider:z.enum(["claude","openai"]),confirmTransfer:z.literal(true)}).parse(parsed.data.sample);
      if(moduleKey!=="docket-project" || !chosen || chosen!==sample.provider ||
        !(await forgePermissions(accountId).project(accountId,projectId))?.admin)return fail("CONFIRMATION_REQUIRED");
      const {text}=z.object({text:z.string().max(4000)}).parse(parsed.data.draft);
      const res=await api.asUser().requestJira(route`/rest/api/3/issue/${sample.key}?fields=project`);
      const issue=res.ok && await res.json();
      if(issue?.fields?.project?.id!==projectId || issue.key!==sample.key ||
        typeof issue.id!=="string" || !/^[1-9]\d*$/.test(issue.id))return fail();
      previewIssueId=issue.id;
      const fence=await projectFence(store,installationId,projectId);
      if(!fence)return fail("STOPPED");
      const records=new ProjectRecords(store,installationId,projectId);
      const start=await records.settings(now);
      judge=judgeModel(chosen,{installationId,projectId,cloudId:caller.cloudId,issueId:issue.id},
        projectEvidence({installationId,projectId}),async()=>{
          const live=await records.settings(now);
          if(live.rev!==start.rev || (await projectFence(store,installationId,projectId))?.scoped!==fence.scoped ||
            !(await forgePermissions(accountId).project(accountId,projectId))?.admin)throw Error("STOPPED");
          return {...runtimeSettings(live.value),policy:{version:"preview",instructionsText:text,rules:{}}};
        });
    }
    const manual=!judge && action==="analysis.analyzeNow" && (integrationEnabled(installationId) || process.env.DOCKET_SOL_PROJECT_GRANT)?await automaticGrant(store,installationId,projectId):null;
    const scopedModel=judge??(manual?.accountId===accountId?manual?.model:undefined);
    const people=new Map<string,string>();
    const answered=await projectHost({...rulesOnly,...scopedModel,...(previewIssueId?{previewIssueId}:{}),useProjectModel:!scopedModel,
      revisions:store,permissions:forgePermissions(accountId),
      jira:()=>projectEvidence({installationId,projectId},undefined,undefined,people)},caller,command);
    if(judge?.held())return fail("BUDGET_HELD");
    if(judge && answered.ok && (answered.data as {outcome:string}).outcome==="failed")return fail();
    // Label the account ids already in the answer with the names this reader was shown.
    const result=answered.ok?{...answered,data:withNames(answered.data,people)}:answered;
    if(moduleKey==="docket-issue" && action==="completionCheck" && result.ok && managed){
      const preview=chosen==="claude"?await backgroundReview(store,caller,automaticGrant).catch(()=>undefined):undefined;
      return ok({...result.data as object,analysisProvider:chosen??null,...(preview?{backgroundReview:preview}:{})});
    }
    if(moduleKey==="docket-project" && action==="completionCheck" && result.ok && managed)
      return ok({...result.data as object,analyzeInIssue:true});
    if(action==="settings.view" && result.ok && chosen && moduleKey==="docket-project" && (result.data as {canEdit?:boolean}).canEdit)
      return ok({...result.data as object,projectId,previewProvider:chosen,
        ...(enabled?.reviews?{reviewProject:enabled.key,judging:enabled.judging}:{}),...(testing?{testControls:true}:{})});
    if(action==="settings.view" && result.ok && enabled?.reviews && moduleKey==="docket-project" && (result.data as {canEdit?:boolean}).canEdit)
      return ok({...result.data as object,reviewProject:enabled.key,judging:enabled.judging,...(testing?{testControls:true}:{})});
    if(action==="settings.view" && result.ok && testing && (result.data as {canEdit?:boolean}).canEdit)
      return ok({...result.data as object,testControls:true});
    if(action==="settings.view" && result.ok && integrationEnabled(installationId) &&
        (context as {extension?:{project?:{key?:string}}}).extension?.project?.key==="DEMO")
      return ok({...result.data as object,roles:ALL_ROLES.map(r=>r.id)});
    if(moduleKey==="docket-issue" && action==="completionCheck" && parsed.data.issueKey==="DEMO-1"
      && result.ok && trialEnabled(installationId)) return ok({...result.data as object,trial:true});
    return result;
  });
}

function trialEnabled(installationId:string){
  return !!process.env.OPENAI_API_KEY && process.env.OPENAI_QA_INSTALLATION===installationId
    && getAppContext().environmentType.toLowerCase()==="development";
}

function integrationEnabled(installationId:string){
  return trialEnabled(installationId) && Date.now()<Number(process.env.DOCKET_SOL_UNTIL);
}
