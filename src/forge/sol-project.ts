import {isDeepStrictEqual} from "node:util";
import {z} from "zod";
import {modelSources,shareableSources,type BudgetPort,type InterpretationInput,
  type Interpreter} from "../domain/requests/index.js";
import {activeTestControls} from "./test-controls.js";
import {EXTRACTION_RULES,interpretShared,verifySharedInput} from "./shared-evidence.js";
import {selection,transmit,type Send} from "./sol-transport.js";
import type {RuntimeSettings} from "./project/runtime.js";
import type {ProjectJiraPort} from "./project/types.js";
import type {RevisionStore} from "./storage.js";
import {intentBudget} from "./sol.js";

const unavailable=():never=>{throw Error("NOT_AVAILABLE");};
export function sharedInterpreter(read:(input:InterpretationInput)=>Promise<InterpretationInput|null>,send:Send):Interpreter{
  return {role:"reviewer",modelVersion:selection.model+":"+EXTRACTION_RULES,async interpret(input){
    const fresh=async()=>{if(!isDeepStrictEqual(input,await read(input)))unavailable();};
    const parsed=await interpretShared(input,async body=>{await fresh();return send(body);});
    await fresh();
    return parsed;
  }};
}

const positive=z.number().int().positive().safe();
const grant=z.strictObject({installationId:z.string().min(1),projectId:z.string().min(1),accountId:z.string().min(1),
  generation:z.number().int().nonnegative(),expiresAt:positive,dailyCalls:positive.max(10000),dailyMicroUsd:positive,
  // Optional allow-list: issues outside it are held and never sent to the model.
  issueIds:z.array(z.string().regex(/^[1-9]\d{0,17}$/)).min(1).max(200).optional()});

// The approved reader and generation bind a single project. A config change invalidates in-flight work.
export function authorizedProject(store:RevisionStore,scope:{installationId:string;projectId:string;accountId:string;generation:number},
  jira:ProjectJiraPort,settings:()=>Promise<RuntimeSettings>,resolve:(key:string)=>Promise<string>){
  const raw=process.env.DOCKET_SOL_PROJECT_GRANT;
  if(!raw || process.env.DOCKET_SOL_GRANTS!=="enabled" || !process.env.OPENAI_API_KEY)return;
  const config=grant.safeParse((()=>{try{return JSON.parse(raw);}catch{return null;}})());
  if(!config.success)return;
  const p=config.data;
  if(p.installationId!==scope.installationId || p.accountId!==scope.accountId ||
     p.projectId!==scope.projectId || p.generation!==scope.generation)return;
  const current=()=>process.env.DOCKET_SOL_PROJECT_GRANT===raw && Date.now()<p.expiresAt &&
    process.env.DOCKET_SOL_GRANTS==="enabled";
  if(!current())return;
  const allowed=(issueId:string)=>!p.issueIds || p.issueIds.includes(issueId);
  async function read(input:InterpretationInput){
    if(!current())return null;
    const cfg=await settings();
    if(!cfg.enabled||cfg.paused||cfg.dailyLimit===0)return null;
    const issueId=await resolve(input.issueKey);
    if(!allowed(issueId))return null;
    const issue=await jira.getIssue(issueId);
    if(issue.kind!=="facts" || issue.facts.issueId!==issueId || !issue.facts.complete || issue.facts.installationId!==scope.installationId ||
      issue.facts.projectId!==scope.projectId || issue.labels.some(l=>cfg.excludedLabels.includes(l))||!current())return null;
    return {issueKey:issue.facts.issueKey,policyVersion:cfg.policy.version,
      sources:modelSources(shareableSources(issue.facts)),
      ...(cfg.policy.instructionsText?{instructions:cfg.policy.instructionsText}:{})};
  }
  const send:Send=async body=>{
    const day=new Date().toISOString().slice(0,10);
    const resource="sol-project:"+scope.projectId+":"+day;
    // Reserve the full ceiling even on timeout or a malformed response.
    await store.transition({area:"execution",installationId:scope.installationId},resource,
      {calls:0,cost:0},state=>{
        if(!current()||state.calls>=p.dailyCalls||state.cost+selection.maxCost>p.dailyMicroUsd)throw Error("BUDGET_HELD");
        return {state:{calls:state.calls+1,cost:state.cost+selection.maxCost},result:true};
      });
    if(!current())return unavailable();
    if(process.env.DOCKET_TEST_CONTROLS){
      const {getAppContext}=await import("@forge/api");
      const controls=activeTestControls(()=>getAppContext().environmentType,scope.installationId);
      if(controls?.excludeCanary && controls.installationId===scope.installationId &&
        controls.projectId===scope.projectId && controls.accountId===scope.accountId){
        const counts=verifySharedInput(body,controls.excludeCanary);
        console.info("Docket shared input checked",counts.sources,counts.referencedSources);
      }
    }
    if(!current())return unavailable();
    return transmit(body);
  };
  const intent=intentBudget();
  // The runtime names the issue in the root task id; an issue outside the grant is held before any model input is built.
  const budget:BudgetPort={...intent,reserve:request=>
    allowed(request.rootTaskId.slice(request.rootTaskId.lastIndexOf(":")+1)) ? intent.reserve(request) : {ok:false,reason:"not_authorized"}};
  return {budget,interpreter:sharedInterpreter(read,send)};
}
