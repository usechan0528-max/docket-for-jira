import {createHash} from "node:crypto";
import {getAppContext} from "@forge/api";
import {z} from "zod";
import {modelSources,shareableSources} from "../domain/requests/sources";
import {activation} from "./activation";
import type {Caller} from "./hosts/common";
import {ProjectRecords,runtimeSettings} from "./hosts/project";
import {runApprovedIssue,type BackgroundGrant,type ProjectEventDeps} from "./hosts/project-events";
import {judgeModel} from "./judge-model";
import {primaryProvider} from "./judging";
import {pushProject} from "./project-queue";
import type {IssueFetch,ProjectJiraPort} from "./project/types";
import type {RevisionStore} from "./storage";

type Reader=typeof import("./interactive").automaticGrant;
type Approval={cloudId:string;expires:number;claimed:boolean;version:number};
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const resource=(issueId:string,id:string)=>"approved-description:"+issueId+":"+id;
const id=z.string().regex(/^[1-9]\d{0,17}$/);
const snapshotId=z.string().regex(/^[a-f0-9]{64}$/);
export const approvedSnapshot=z.strictObject({type:z.literal("approvedSnapshot"),projectId:id,issueId:id,snapshotId});
const confirmation=z.strictObject({action:z.literal("analysis.queueSnapshot"),issueKey:z.string().max(64),
  provider:z.literal("claude"),confirmedSynthetic:z.literal(true),confirmTransfer:z.literal(true),snapshotId});
const autoConfirm=confirmation.extend({action:z.literal("analysis.autoQA"),expiresAt:z.number().int().positive()});
const autoConfig=z.strictObject({installationId:z.string(),projectId:id,key:z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  expiresAt:z.number().int().positive()});
function configured(records:ProjectRecords){
  try{
    const cfg=autoConfig.parse(JSON.parse(process.env.DOCKET_AUTO_QA??"null"));
    const remaining=cfg.expiresAt-Date.now();
    if(cfg.installationId===records.installationId && cfg.projectId===records.projectId &&
      remaining>0 && remaining<=86_400_000)return cfg;
  }catch{ /* No valid operator window. */ }
}
type Automatic={issueId:string;issueKey:string;cloudId:string;version:number;expiresAt:number;settings:number;used:string[]};
const automaticKey="project:automatic-qa";
const clock=()=>new Date().toISOString();
function enabled(cloudId:string){
  return !!cloudId && hash(cloudId)===process.env.DOCKET_JUDGE_DEMO_SITE_HASH &&
    primaryProvider(getAppContext().environmentType)==="claude";
}

// The grant author can approve only their own plain description. Public comments, instructions,
// attachments and links cannot be added to this transfer, even between reservation and dispatch.
async function prepare(records:ProjectRecords,cloudId:string,issueId:string,reader:Reader,expected:{actor:string}|{version:number}){
  const {installationId,projectId,revisions}=records;
  if(!enabled(cloudId) || activation(installationId,projectId))return;
  const start=await records.settings(clock);
  const cfg=runtimeSettings(start.value);
  if(!cfg.enabled || cfg.paused || cfg.mode!=="automatic" || cfg.dailyLimit===0 || cfg.policy.instructionsText)return;
  const grant=await reader(revisions,installationId,projectId,expected);
  if(!grant || grant.model)return;
  const {accountId,version}=grant;
  const scope={installationId,projectId,issueId,cloudId};
  function snapshot(issue:IssueFetch){
    if(issue.kind!=="facts" || issue.labels.some(l=>cfg.excludedLabels.includes(l)))return;
    const f=issue.facts;
    if(!f.complete || f.issueId!==issueId || f.installationId!==installationId || f.projectId!==projectId)return;
    const shared=shareableSources(f);
    if(shared.length!==1 || shared[0]?.kind!=="description")return;
    const [source]=modelSources(shared);
    if(!source || source.authorId!==accountId || source.references.length || source.mentions.length ||
      Buffer.byteLength(source.text)>1024)return;
    const digest=hash(JSON.stringify([scope,"claude",version,start.rev,start.value.generation,
      cfg.policy.version,f.issueKey,source]));
    return {id:digest,text:source.text,issueKey:f.issueKey};
  }
  const current=await grant.jira.getIssue(issueId);
  const labeled=current.kind==="facts" && current.labels.includes("docket-review");
  const preview=snapshot(current);
  if(!preview)return;
  return {preview,grant,snapshot,scope,start,labeled};
}

export async function backgroundReview(store:RevisionStore,caller:Caller,reader:Reader,input?:unknown){
  const {cloudId,installationId,projectId,issueId,accountId}=caller;
  if(caller.moduleKey!=="docket-issue" || !projectId || !issueId)return;
  const command=input===undefined?undefined:z.union([confirmation,autoConfirm]).parse(input);
  const records=new ProjectRecords(store,installationId,projectId);
  const ready=await prepare(records,cloudId,issueId,reader,{actor:accountId});
  if(!ready)return;
  const {id,text,issueKey}=ready.preview;
  const key=resource(issueId,id);
  const cfg=ready.labeled?configured(records):undefined;
  if(cfg && issueKey.startsWith(cfg.key+"-")){
    const version=ready.grant.version;
    const settings=ready.start.rev;
    const expiresAt=cfg.expiresAt;
    const matches=(value:Automatic|null)=>value?.expiresAt===expiresAt && value.issueId===issueId &&
      value.issueKey===issueKey && value.version===version && value.cloudId===cloudId && value.settings===settings;
    if(!command){
      const stored=(await store.read<Automatic>(records.project,automaticKey))?.value??null;
      const active=matches(stored);
      if(active || !stored || stored.expiresAt!==expiresAt || stored.issueId===issueId)
        return {id,text,automatic:{active,expiresAt}};
    }
    if(command?.action==="analysis.autoQA" && command.expiresAt===expiresAt && command.issueKey===issueKey && command.snapshotId===id){
      const accepted=await store.transition<Automatic|null,boolean>(records.project,automaticKey,null,state=>{
        const previous=state?.expiresAt===expiresAt?state:null;
        if(previous && previous.issueId!==issueId)return {state,result:false};
        return {state:{cloudId,issueId,issueKey,version,expiresAt,settings,used:previous?.used??[]},result:true};
      });
      if(accepted)return {enabled:true};
    }
  }
  if(!command)return await store.read(records.project,key)?undefined:{id,text};
  if(command.action!=="analysis.queueSnapshot")return;
  if(command.issueKey!==issueKey || command.snapshotId!==id)return;
  const expires=Date.now()+600_000;
  const accepted=await store.transition<Approval|null,boolean>(records.project,key,null,state=>state?
    {state,result:false}:{state:{cloudId,expires,claimed:false,version:ready.grant.version},result:true});
  if(!accepted)return;
  await pushProject({type:"approvedSnapshot",projectId,issueId,snapshotId:id});
  return {queued:true};
}

// Only this internal message can spend the consent. Ordinary events and hourly checks never
// look up an approval. Claim before any provider call, including on concurrent redelivery.
export async function consumeApproval(deps:ProjectEventDeps,reader:Reader,body:z.infer<typeof approvedSnapshot>){
  const {projectId,issueId,snapshotId}=body;
  const records=new ProjectRecords(deps.revisions,deps.installationId,projectId);
  const key=resource(issueId,snapshotId);
  const row=await deps.revisions.read<Approval>(records.project,key);
  if(!row || row.value.claimed || row.value.expires<=Date.now())return;
  const {cloudId,expires,version}=row.value;
  const claimed=await deps.revisions.transition<Approval|null,boolean>(records.project,key,null,state=>
    !state || state.claimed || state.expires<=Date.now()?{state,result:false}:{state:{...state,claimed:true},result:true});
  if(!claimed)return;
  const ready=await prepare(records,cloudId,issueId,reader,{version});
  if(!ready || ready.preview.id!==snapshotId)return;
  const {scope,grant,snapshot,start}=ready;
  const jira:ProjectJiraPort={
    async listIssues(){throw Error("STOPPED");},
    async getIssue(id){
      if(id!==issueId)throw Error("STOPPED");
      const issue=await grant.jira.getIssue(id);
      if(snapshot(issue)?.id!==snapshotId)throw Error("STOPPED");
      return issue;
    }
  };
  const model=judgeModel("claude",scope,jira,async()=>{
    const live=await records.settings(clock);
    if(live.rev!==start.rev || !enabled(cloudId) || expires<=Date.now())throw Error("STOPPED");
    return runtimeSettings(live.value);
  });
  await runApprovedIssue(deps,projectId,issueId,{accountId:grant.accountId,jira,model});
}

// Explicit, expiring demo-only consent. Normal foreground and one-time reviews never use it.
export async function automaticReview(store:RevisionStore,installationId:string,projectId:string,reader:Reader):Promise<BackgroundGrant|null>{
  const grant=await reader(store,installationId,projectId);
  if(!grant || grant.model || activation(installationId,projectId))return grant;
  const records=new ProjectRecords(store,installationId,projectId);
  const cfg=configured(records);
  if(!cfg)return grant;
  const saved=(await store.read<Automatic>(records.project,automaticKey))?.value;
  if(!saved || saved.version!==grant.version || saved.expiresAt!==cfg.expiresAt ||
    !saved.issueKey.startsWith(cfg.key+"-") || !enabled(saved.cloudId))return grant;
  const {cloudId,issueId,issueKey,settings,version,expiresAt}=saved;
  const matches=(value:Automatic|null)=>value?.issueId===issueId && value.cloudId===cloudId &&
    value.version===version && value.settings===settings && value.issueKey===issueKey && value.expiresAt===expiresAt;
  const check=async()=>{
    const live=await records.settings(clock);
    const current=runtimeSettings(live.value);
    const active=configured(records);
    if(!active || active.expiresAt!==expiresAt || active.key!==cfg.key || !enabled(cloudId) ||
      live.rev!==settings || !current.enabled || current.paused || current.mode!=="automatic" ||
      current.dailyLimit===0 || current.policy.instructionsText ||
      !matches((await store.read<Automatic>(records.project,automaticKey))?.value??null))throw Error("STOPPED");
    return current;
  };
  const number=(facts:import("../domain/requests/types").IssueFacts)=>{
    if(!facts.complete || facts.issueId!==issueId || facts.issueKey!==issueKey ||
      facts.installationId!==installationId || facts.projectId!==projectId)return;
    const shared=shareableSources(facts);
    if(shared.length!==1 || shared[0]?.kind!=="description")return;
    const [source]=modelSources(shared);
    if(!source || source.authorId!==grant.accountId || source.references.length || source.mentions.length)return;
    return /^Docket QA ([123]): Please send the checkout report\.$/.exec(source.text)?.[1];
  };
  return {...grant,modelFor(facts){
    const n=number(facts);
    if(!n)return null;
    const jira:ProjectJiraPort={
      async listIssues(){throw Error("STOPPED");},
      async getIssue(id){
        if(id!==issueId)throw Error("STOPPED");
        const current=await grant.jira.getIssue(id);
        if(current.kind!=="facts" || !current.labels.includes("docket-review") || number(current.facts)!==n)throw Error("STOPPED");
        return current;
      }
    };
    const model=judgeModel("claude",{installationId,projectId,cloudId,issueId},jira,check);
    return {...model,interpreter:{...model.interpreter,async interpret(input){
      await check();
      await jira.getIssue(issueId);
      // Claim before central reservation. Never resend an uncertain delivery on a queue retry.
      const claimed=await store.transition<Automatic|null,boolean>(records.project,automaticKey,null,state=>
        !state || !matches(state) || state.used.includes(n)?{state,result:false}:
          {state:{...state,used:[...state.used,n]},result:true});
      if(!claimed)throw Error("STOPPED");
      return model.interpreter.interpret(input);
    }}};
  }};
}
