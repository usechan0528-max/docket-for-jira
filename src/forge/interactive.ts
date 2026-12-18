import {reserveAttempt,verifyAnalysis} from "./openai-check";
import api, {route,getAppContext,fetch} from "@forge/api";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {callerFrom,fail,guarded,ok,type Caller} from "./hosts/common";
import {projectHost,ProjectRecords,runtimeSettings,type ProjectHostDeps} from "./hosts/project";
import {workspaceFor,workspaceHost,type WorkspaceHostDeps} from "./hosts/workspace";
import {liveApprovals} from "./action-policy";
import {jiraActionsHost} from "./hosts/jira-actions";
import {FIRST_INTEGRATION_GATES} from "./hosts/common";
import {revisionControlStore} from "./hosts/safety";
import {approvalsHost} from "./hosts/approvals";
import {forgeJiraWorkPort,forgeJiraGateway,forgeTargetResolver,forgeCurrentFields,forgeCreateMeta} from "./hosts/jira-write-forge";
import {reviewQueue} from "./review-runtime";
import {releaseReviewHost} from "./hosts/release-review";
import {ReleaseTeamStore} from "./release-store";
import {releaseJira} from "./release-jira";
import {forgePermissions} from "./permissions";
import {projectEvidence} from "./project-evidence";
import {reader} from "./jira-evidence";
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
  budget:{reserve:()=>({ok:false,reason:"BUDGET_HELD"}),settle:disabled,release:disabled}
};
type Grant={accountId:string;epoch:number;generation:number};
const resource="project:offline-reader";
const project=(installationId:string,projectId:string)=>({area:"project" as const,installationId,projectId});
async function epoch(store:RevisionStore,installationId:string,projectId:string) {
  const row=await store.read<Ledger>({area:"execution",installationId},"ledger");
  const {controls,safety}=row?.value ?? initialLedger();
  if(safety.stopped || (controls && stopCheck(controls)({kind:"project",installationId,projectId}))) return null;
  return controls?.stopEpoch ?? safety.stopEpoch;
}

export async function authorizeBackground(store:RevisionStore,context:unknown,enable:boolean) {
  const caller=callerFrom(context,"docket-settings");
  if(!caller?.projectId) return false;
  const {installationId,projectId,accountId}=caller;
  if(!(await forgePermissions(accountId).project(accountId,projectId))?.admin) return false;
  const current=await epoch(store,installationId,projectId);
  if(enable && current===null) return false;
  const generation=(await new ProjectRecords(store,installationId,projectId).settings(now)).value.generation;
  await store.transition<Grant|null,void>(project(installationId,projectId),resource,null,()=>({
    state:enable?{accountId,epoch:current!,generation}:null,result:undefined
  }));
  return true;
}

export async function automaticGrant(store:RevisionStore,installationId:string,projectId:string) {
  const scope=project(installationId,projectId);
  const saved=await store.read<Grant|null>(scope,resource);
  if(!saved?.value) return null;
  const {accountId,epoch:expected,generation}=saved.value;
  const user=()=>api.asUser(accountId);
  async function check() {
    const settings=await new ProjectRecords(store,installationId,projectId).settings(now);
    if(settings.value.generation!==generation || expected!==await epoch(store,installationId,projectId) ||
      (await store.read(scope,resource))?.version!==saved!.version) throw Error("STOPPED");
    const response=await user().requestJira(route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`);
    const perms=response.ok && (await response.json())?.permissions;
    if(perms?.ADMINISTER_PROJECTS?.havePermission!==true || perms?.BROWSE_PROJECTS?.havePermission!==true)
      throw Error("NOT_AVAILABLE");
  }
  try { await check(); } catch { return null; }
  const source=projectEvidence(scope,undefined,user,reader(user));
  return {jira:{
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
    jira:()=>forgeJiraWorkPort(),requests:{requestsFor:async()=>[]},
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
export function interactive(store:RevisionStore,moduleKey:string,context:unknown,routeName:string,input:unknown) {
  return guarded<unknown>(async()=>{
    const caller=callerFrom(context,moduleKey);
    const parsed=request.safeParse(input);
    if(!caller || !parsed.success) return fail();
    const {installationId,accountId,projectId}=caller;
    const {action}=parsed.data;
    const global=moduleKey==="docket-global";
    if(routeName==="workspace.call" && global && action==="teams") {
      const items=await studioTeamDirectory(store,caller).personalTeams(installationId,accountId);
      return ok({items});
    }
    if(routeName==="workspace.call" && global)
      return workspaceHost(workspaceDeps(store,caller),caller,input);
    if(routeName==="jira.actions" && global) {
      if(action!=="draft" && action!=="preview") return fail("DISABLED");
      return jiraActionsHost({
        gates:FIRST_INTEGRATION_GATES,revisions:store,jira:forgeJiraGateway(caller),
        resolver:forgeTargetResolver(caller),fields:forgeCurrentFields,createMeta:forgeCreateMeta,
        controls:revisionControlStore(store),approvals:liveApprovals(store,caller),
        tasks:owner=>workspaceFor(workspaceDeps(store,owner),owner)
      },caller,input);
    }
    if(routeName==="approval.call" && (global || moduleKey==="docket-project")) {
      if(!z.strictObject({action:z.literal("list")}).safeParse(input).success || (!global && !projectId)) return fail();
      return approvalsHost(liveApprovals(store,caller),
        global?{...caller,projectId:undefined}:caller,input);
    }
    if(!projectId || !["docket-project","docket-settings","docket-issue"].includes(moduleKey)) return fail();
    if(routeName==="release.review" && moduleKey==="docket-project") {
      if(action==="room.open") return fail();
      if(action.startsWith("review.") && action!=="review.status" && await epoch(store,installationId,projectId)===null)
        return fail("STOPPED");
      return releaseReviewHost({store:actor=>new ReleaseTeamStore(store,actor),queue:reviewQueue(store,caller),
        clock:{now},ids:{next:prefix=>prefix+"-"+randomUUID()},
        reader:subject=>releaseJira({...subject,policy:async()=>runtimeSettings(
          (await new ProjectRecords(store,installationId,projectId).settings(now)).value).policy})},caller,input);
    }
    if(routeName!=="project.call") return fail();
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
        send:async body=>{
          const res=await fetch("https://api.openai.com/v1/responses",{method:"POST",redirect:"error",
            signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json",
              Authorization:"Bearer "+process.env.OPENAI_API_KEY},body:JSON.stringify(body)});
          if(!res.ok){
            const code=await res.json().then((v:any)=>v?.error?.code).catch(()=>null);
            console.warn("OpenAI trial status",res.status,["insufficient_quota","model_not_found","invalid_api_key",
              "rate_limit_exceeded"].includes(code)?code:"request_failed");
            throw Error("NOT_AVAILABLE");
          }
          return res.json();
        }});
      return ok(result);
    }
    if(moduleKey==="docket-issue" && (!caller.issueId || !["completionCheck","analysis.analyzeNow"].includes(action) ||
      (parsed.data.issueId!==undefined && parsed.data.issueId!==caller.issueId))) return fail();
    if(action==="background.set" && moduleKey!=="docket-issue") {
      const change=z.strictObject({action:z.literal("background.set"),enabled:z.boolean()}).parse(input);
      return await authorizeBackground(store,context,change.enabled)?ok({enabled:change.enabled}):fail();
    }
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
    const result=await projectHost({...rulesOnly,revisions:store,permissions:forgePermissions(accountId),
      jira:()=>projectEvidence({installationId,projectId})},caller,command);
    if(moduleKey==="docket-issue" && action==="completionCheck" && parsed.data.issueKey==="DEMO-1"
      && result.ok && trialEnabled(installationId)) return ok({...result.data as object,trial:true});
    return result;
  });
}

function trialEnabled(installationId:string){
  return !!process.env.OPENAI_API_KEY && process.env.OPENAI_QA_INSTALLATION===installationId
    && getAppContext().environmentType.toLowerCase()==="development";
}
