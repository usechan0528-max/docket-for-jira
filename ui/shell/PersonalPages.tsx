import { boundedRead, RevokeAccess, useVisibleRead } from "./access";
import { LoadingSkeleton } from "../components/Skeleton";
import { hostResult } from "./hostResult";
import { WorkView,workSnapshot,type TaskLayout,type OrderChange } from "./WorkView";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { MessengerAssignments } from "../messenger/Assignment";
import { z } from "zod";
import { Confirmation, StatusNote } from "../components/Workspace";
import {TaskActivity,activityFields} from "./TaskActivity";

const task = z.object({
  ...activityFields,jiraLinkUnavailable:z.boolean().optional(),jiraIssueId:z.string().nullish(),jiraIssueKey:z.string().optional(),
  id:z.string(), version:z.number().int().positive(), title:z.string(), dueDate:z.string().nullable(),
  status:z.enum(["open","done"]), trackedMinutes:z.number().nonnegative(),
  timer:z.object({startedAt:z.string()}).nullable(),
  access:z.object({mode:z.enum(["none","teams","agents","default_team"]),teamIds:z.array(z.string()),
    agentIds:z.array(z.string()).optional()})
});
const team = z.object({teamId:z.string(),name:z.string().optional(),
  members:z.array(z.object({agentId:z.string().min(1)})).optional()});
const approval = z.object({
  id:z.string(), status:z.string(), action:z.string(), risk:z.string(), reason:z.string(),
  privateDraft:z.object({actionId:z.string(),draftVersion:z.number(),payloadHash:z.string()}).optional(),
  target:z.object({projectId:z.string(),issueKey:z.string().optional()}),
  revision:z.number().int().positive().optional(),version:z.number().int().positive().optional(),
  requesterId:z.string().optional(),visibility:z.enum(["private","team","project"]).optional(),
  executor:z.object({kind:z.enum(["user","ai"]),userId:z.string(),agentId:z.string().optional()}).optional(),
  costEstimate:z.number().nonnegative().nullish(),createdAt:z.number().optional(),
  canDecide:z.boolean().optional(),canCancel:z.boolean().optional(),
  targetChanged:z.boolean().optional(),claimed:z.boolean().optional(),
  evidence:z.array(z.object({sourceId:z.string(),revision:z.string()})).default([]),
  history:z.array(z.object({actorId:z.string(),kind:z.string(),revision:z.number().int(),at:z.number(),
    note:z.string().optional(),agentId:z.string().optional()})).default([]),
  expiresAt:z.number(), requirements:z.array(z.object({
    id:z.string(), mode:z.enum(["single","all","any","sequential"]), satisfied:z.boolean(),
    approvedBy:z.array(z.string()), awaiting:z.array(z.string())
  })),
  diff:z.array(z.object({field:z.string(),before:z.unknown(),after:z.unknown()}))
});
type Task=z.infer<typeof task>;
type Team=z.infer<typeof team>;
type Approval=z.infer<typeof approval>&{postingVerified?:boolean};
type Decision={candidateId:string} & (
  {decision:"accept";settingsVersion:number}|{decision:"merge";taskId:string}|{decision:"ignore"}
);
type PlanningInput={
  capacityMinutes:number;
  projectChanges:{id:string;included:boolean;importance:number|null}[];
};
type Mutation=
  | {action:"decideCandidate";expectedVersion:number;input:Decision}
  | {action:"setDefaultTeam";expectedVersion:number;teamId:string|null}
  | {action:"setAccess";expectedVersion:number;input:{taskId:string;mode:"agents";agentIds:string[]}}
  | {action:"saveSmartList";expectedVersion:number;input:{id?:string;name:string;filters:Record<string,string[]>}}
  | {action:"deleteSmartList";expectedVersion:number;input:{id:string}}
  | {action:"applyMyDay";expectedVersion:number;input:{date:string;itemIds:string[]}}
  | {action:"savePreferences";expectedVersion:number;input:{lastView:TaskLayout}|OrderChange|PlanningInput}
  | {action:"quickAdd";expectedVersion:number;input:{text:string}}
  | {action:"command";taskId:string;expectedVersion:number;command:Record<string,unknown>}
  | {action:"setAccess";expectedVersion:number;input:{taskId:string;mode:"none"|"teams";teamIds?:string[]}};

async function request(route:"workspace.call"|"approval.call"|"jira.actions",payload:Record<string,unknown>) {
  const bridge=await import("@forge/bridge");
  let timeZone:string|undefined;
  if(route==="workspace.call" && ["myTasks","quickAdd","previewMyDay","applyMyDay"].includes(String(payload.action))) {
    try {
      const zone=(await bridge.view.getContext()).timezone;
      if(typeof zone==="string" && zone.trim() && zone.length<=100) timeZone=zone.trim();
    } catch { /* The workspace displays its UTC fallback when context is unavailable. */ }
  }
  const raw=await bridge.invoke<unknown>(route,timeZone ? {...payload,timeZone} : payload);
  const response=raw && typeof raw==="object" && "body" in raw ? raw.body : raw;
  const result=hostResult.parse(response);
  if(!result.ok) throw Error(result.code ?? "NOT_AVAILABLE");
  return result.data;
}

async function loadTaskList() {
  return z.object({items:z.array(task),defaults:z.object({
    teamId:z.string().nullable(),version:z.number().int().nonnegative()
  }).optional()}).parse(await request("workspace.call",{action:"list"}));
}
export async function loadTasks() {
  return (await loadTaskList()).items;
}
type ApprovalFilter="all"|"awaiting_me"|"requested_by_me";
export async function loadApprovals(filter:ApprovalFilter="all") {
  const payload=filter==="all"?{action:"list"}:{action:"list",filter};
  return z.object({items:z.array(approval)}).parse(await request("approval.call",payload)).items;
}
export async function loadApproval(requestId:string,project:string):Promise<Approval[]> {
  const item=approval.extend({targetChanged:z.boolean()}).parse(await request("approval.call",{action:"get",requestId,...(project?{detailProjectId:project}:{})}));
  if(item.id!==requestId) throw Error("NOT_AVAILABLE");
  const bound=item.privateDraft;
  if(item.visibility==="private" && item.claimed && bound && !project){
    const result=await request("jira.actions",{action:"get",actionId:bound.actionId});
    const verified=z.object({actionId:z.literal(bound.actionId),draftVersion:z.literal(bound.draftVersion),
      payloadHash:z.literal(bound.payloadHash),dispatch:z.object({status:z.literal("succeeded")})});
    return [{...item,postingVerified:verified.safeParse(result).success}];
  }
  return [item];
}
export async function submitTask(input:Mutation) {
  await request("workspace.call",{...input,idempotencyKey:crypto.randomUUID()});
}
export async function loadPersonal(smartListId="") {
  const [teams,list,work]=await Promise.all([
    request("workspace.call",{action:"teams"}).then(value=>
      z.object({items:z.array(team)}).parse(value).items).catch(()=>[]),
    loadTaskList(),
    request("workspace.call",smartListId ? {action:"myTasks",smartListId} :
      {action:"myTasks",filters:{statuses:["todo","in_progress","done"]}})
      .then(value=>workSnapshot.parse(value)).catch(()=>null)
  ]);
  const defaults=work ? {teamId:work.defaultTeamId,version:work.versions.settings} : list.defaults;
  return {teams,tasks:list.items,work,defaults};
}

/**
 * What a failed read shows. A confirmed denial of the approval inbox clears the screen as a
 * revocation. RESULT_UNKNOWN (an expired session or Jira outage) hides the data too, but it
 * must not claim that access was lost.
 */
export function readFailure(label:"tasks"|"approvals",code:string):"revoke"|string {
  if(label==="approvals" && code==="RESULT_UNKNOWN")
    return "Docket could not confirm your access to these requests right now. Refresh to try again.";
  if(label==="approvals") return "revoke";
  return "Access could not be verified. Refresh to try again.";
}

/**
 * How a failed confirmation or reconciliation is handled. Only an unconfirmed result locks the
 * draft to reconciliation; an explicit Jira refusal applied nothing and keeps the draft.
 */
export function approvalRequestFailure(code:string){
  if(code==="RESULT_UNKNOWN") return "Request status unconfirmed. Check the inbox before trying again.";
  if(code==="STALE_DRAFT" || code==="VERSION_CONFLICT") return "The draft changed. Refresh the preview before requesting approval.";
  return "Could not request approval. Check access and refresh the preview.";
}

const HELD="The hourly Jira change limit for this project was reached. Nothing was sent. Try again later.";
export function blockedNotice(code:string){
  if(code==="BUDGET_HELD") return HELD;
  if(code==="DUPLICATE") return "The same change is already being sent or its result is unverified. Use Find pending changes to check it first.";
  return "Change blocked. Check access and preview the latest issue.";
}

/** Why a reviewed change cannot be posted, in the order the server checks it. */
export function postingStatus(p:{writesEnabled:boolean;stale:boolean;permitted:boolean;limitReached?:boolean|undefined}){
  if(!p.writesEnabled) return "Jira changes are not enabled for this site or project.";
  if(p.stale) return "The issue changed after this preview. Preview it again.";
  if(!p.permitted) return "Your Jira permissions or the project policy do not allow this change.";
  if(p.limitReached) return "The hourly Jira change limit for this project was reached. Try again later.";
  return "Posting is disabled for this change.";
}

export function confirmFailure(action:"confirm"|"reconcile",code:string):"approval"|"blocked"|"refused"|"unknown" {
  if(code==="APPROVAL_REQUIRED") return "approval";
  if(code==="WRITE_FAILED") return "refused";
  if(action==="confirm" && ["STALE_DRAFT","STOPPED","DISABLED","BUDGET_HELD","DUPLICATE"].includes(code)) return "blocked";
  return "unknown";
}

// Clear old items before every request and ignore responses after navigation.
function usePage<T>(load:()=>Promise<T>, label:"tasks" | "approvals") {
  const [data,setData]=useState<T>();
  const [error,setError]=useState("");
  const serial=useRef(0);
  const writing=useRef(false);
  const revoke=React.useContext(RevokeAccess);
  const refresh=useCallback(async (mutation?:Mutation|(()=>Promise<void>),afterSave?:()=>void)=>{
    if(writing.current) return;
    const id=++serial.current;
    setData(undefined);
    setError("");
    try {
      if(mutation) {
        writing.current=true;
        if(typeof mutation==="function") await mutation();
        else await submitTask(mutation);
        if(afterSave && id===serial.current) {
          afterSave();
          return;
        }
      }
      const value=await (label==="approvals"?boundedRead(load()):load());
      if(id===serial.current) setData(value);
    } catch(e) {
      if(id!==serial.current) return;
      const code=e instanceof Error?e.message:"";
      const failure=readFailure(label,code);
      if(!mutation && failure==="revoke") return revoke();
      setError(!mutation ? failure
        : label==="approvals" ? "Decision unavailable. Refresh to verify the latest request before trying again."
        : code==="VERSION_CONFLICT" ? "Your tasks or plan changed. Refresh to review the latest version."
        : code==="INVALID_INPUT" ? "Check the task details and try again after refreshing."
        : "The change could not be confirmed. Refresh before trying again.");
    } finally { writing.current=false; }
  },[load,label,revoke]);
  useEffect(()=>{ void refresh(); return ()=>{ serial.current++; }; },[refresh]);
  const verify=useCallback(async ()=>{
    if(!data || writing.current) return;
    const id=++serial.current;
    try {
      const value=await boundedRead(load());
      if(id!==serial.current) return;
      if(JSON.stringify(value)===JSON.stringify(data)) return;
      if(label==="tasks") setData(value);
      else revoke();
    } catch(e) {
      if(id!==serial.current) return;
      const failure=readFailure(label,e instanceof Error?e.message:"");
      if(failure==="revoke") return revoke();
      // Stale content is never kept on screen while access is unconfirmed.
      setData(undefined);
      setError(failure);
    }
  },[load,data,revoke]);
  useVisibleRead(verify,!!data);
  return {data,refresh,notice:error ? <p role="alert">{error}</p> :
    !data ? <LoadingSkeleton layout={label}>Loading {label}…</LoadingSkeleton> : null};
}

const listStyle={display:"grid",gap:"var(--inset)",padding:0,listStyle:"none",margin:0} as const;
const rowStyle={display:"grid",gap:"var(--gap)",paddingBlockStart:"var(--inset)",
  borderTop:"1px solid var(--ds-border, #dcdfe4)"} as const;

function DefaultTeam({current,teams,save}:{
  current:string|null;teams:Team[];save:(id:string|null)=>void
}) {
  const selected=teams.find(t=>t.teamId===current);
  return <details>
    <summary>Default AI access for new tasks{current && " · "+(selected?.name ?? selected?.teamId ?? "Check team availability")}</summary>
    {!current && <p>AI access off</p>}
    <p>Changing the default leaves existing tasks unchanged. Notes and attachments stay private.</p>
    <div className="docket-fields">
      {current && <button type="button" onClick={()=>save(null)}>Remove default team</button>}
      {teams.filter(t=>t.teamId!==current).map(t=><Confirmation key={t.teamId}
        title="Change access for new tasks?" trigger={"Use "+(t.name ?? t.teamId)+" by default"}
        confirm="Set default team" onConfirm={()=>save(t.teamId)}>
        <p>Allow the personal team {t.name ?? t.teamId} to access new tasks until you change this setting.
          Existing tasks, notes and attachments are excluded.</p>
      </Confirmation>)}
      {!teams.length && <p>No personal teams available.</p>}
    </div>
  </details>;
}

function AgentAccess({item,teams,onSave}:{item:Task;teams:Team[];onSave:(input:Mutation)=>void}) {
  const [selected,setSelected]=useState<string[]>([]);
  const agents=new Map<string,string[]>();
  for(const team of teams) for(const {agentId} of team.members ?? []) {
    agents.set(agentId,[...(agents.get(agentId) ?? []),team.name ?? team.teamId]);
  }
  if(!agents.size) return null;
  const chosen=selected.filter(id=>agents.has(id));
  return <fieldset className="task-agents">
    <legend>Share only with selected agents</legend>
    {[...agents].map(([id,names])=><label key={id}>
      <input type="checkbox" checked={chosen.includes(id)} disabled={chosen.length>=20 && !chosen.includes(id)}
        onChange={event=>setSelected(event.target.checked?[...chosen,id]:chosen.filter(key=>key!==id))}/>
      {id} · {names.join(", ")}
    </label>)}
    {chosen.length>0 && <Confirmation title="Replace task access?" trigger="Review agent access"
      confirm="Share with selected agents" onConfirm={()=>onSave({action:"setAccess",expectedVersion:item.version,
        input:{taskId:item.id,mode:"agents",agentIds:chosen}})}>
      <p>Only these agents will have AI access to {item.title} across your personal teams.
        Notes and attachments stay private.</p>
      <ul>{chosen.map(id=><li key={id}>{id} · {agents.get(id)?.join(", ")}</li>)}</ul>
    </Confirmation>}
  </fieldset>;
}

const conversionPreview=z.object({
  taskId:z.string(),taskVersion:z.number().int(),projectId:z.string(),issueTypeId:z.string(),
  diff:z.array(z.object({name:z.string(),publicValue:z.string()})),missingRequired:z.array(z.string()),
  visibility:z.object({message:z.string()}),notIncluded:z.object({notes:z.number(),attachments:z.number()}),
  writesEnabled:z.boolean(),previewHash:z.string().optional(),ready:z.boolean().optional()
});

const creationPage=z.object({
  items:z.array(z.object({id:z.string().regex(/^[1-9]\d{0,17}$/),name:z.string().min(1).max(512)})).max(200),
  next:z.number().int().positive().optional()
});

function ConversionTarget({reset}:{reset:()=>void}){
  const [manual,setManual]=useState(false);
  const [projects,setProjects]=useState<z.infer<typeof creationPage>>({items:[]});
  const [projectId,setProjectId]=useState("");
  const [types,setTypes]=useState<z.infer<typeof creationPage>["items"]>([]);
  const [status,setStatus]=useState("");
  const [loading,setLoading]=useState(false);
  const serial=useRef(0);

  async function load(startAt:number,project?:string){
    const id=++serial.current;
    setLoading(true);
    setStatus(project?"Loading issue types…":"Loading Jira projects…");
    try{
      const page=creationPage.parse(await request("jira.actions",project?
        {action:"creationTypes",projectId:project}:{action:"creationProjects",startAt}));
      if(id!==serial.current) return;
      if(project){
        setTypes(page.items);
        setStatus(page.items.length?"":"No issue types available for this project.");
      }else{
        setProjects(prev=>({items:[...prev.items,...page.items],next:page.next}));
        setStatus(page.items.length?"":"No eligible projects on this page.");
      }
    }catch{
      if(id===serial.current) setStatus("Could not load Jira options. Check access or enter IDs manually.");
    }finally{
      if(id===serial.current) setLoading(false);
    }
  }
  useEffect(()=>{
    if(!manual) void load(0);
    return ()=>{serial.current++;};
  },[manual]);
  return <>
    {manual?<div className="docket-fields">
      <label>Project ID<input required name="project" inputMode="numeric" pattern="[1-9][0-9]{0,17}"/></label>
      <label>Issue type ID<input required name="type" inputMode="numeric" pattern="[1-9][0-9]{0,17}"/></label>
    </div>:<>
      <div className="docket-fields">
        <label>Jira project<select name="project" required value={projectId} onChange={e=>{
          const value=e.currentTarget.value;
          serial.current++;
          setProjectId(value);setTypes([]);setStatus("");setLoading(false);
          if(value) void load(0,value);
        }}>
          <option value="">Select a project</option>
          {projects.items.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>Issue type<select key={projectId} name="type" required defaultValue="">
          <option value="">Select an issue type</option>
          {types.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      </div>
      {status && <p role="status">{status}</p>}
    </>}
    <div className="docket-tools">
      {!manual && projects.next && !projectId && <button type="button" disabled={loading}
        onClick={()=>void load(projects.next!)}>Load more projects</button>}
      <button type="button" onClick={()=>{
        reset();setManual(!manual);setProjectId("");setTypes([]);setProjects({items:[]});setStatus("");
      }}>{manual?"Choose from Jira":"Enter IDs manually"}</button>
    </div>
  </>;
}

function Conversion({item}:{item:Task}){
  const [open,setOpen]=useState(false);
  const [preview,setPreview]=useState<z.infer<typeof conversionPreview> & {mapping:object;key:string}>();
  const [pending,setPending]=useState<number>();
  const busy=useRef(false);
  const [approval,setApproval]=useState(false);
  async function ask(review:NonNullable<typeof preview>){
    if(busy.current || review.taskVersion!==item.version || review.taskId!==item.id) return;
    busy.current=true;
    const id=++serial.current;
    try{
      const result=z.object({required:z.boolean()}).parse(await request("jira.actions",{
        action:"convertRequestApproval",confirmed:true,taskId:item.id,expectedVersion:review.taskVersion,
        projectId:review.projectId,issueTypeId:review.issueTypeId,mapping:review.mapping,
        previewHash:review.previewHash,idempotencyKey:"approval-"+review.key,reason:"Create the reviewed Jira issue."
      }));
      if(id!==serial.current) return;
      setApproval(false);
      setNotice(result.required?"Approval requested. Review creation again after approval.":"No additional approval required.");
    }catch{
      if(id===serial.current) setNotice("Approval request unavailable. Check the inbox and refresh the preview.");
    }finally{busy.current=false;}
  }
  async function submit(version:number,review?:typeof preview){
    if(busy.current || (review && (review.taskId!==item.id || item.version!==version))) return;
    busy.current=true;
    const id=++serial.current;
    setPreview(undefined);
    setNotice(review?"Creating Jira issue…":"Checking Jira…");
    try{
      const result=z.object({taskId:z.literal(item.id),linked:z.boolean(),issueKey:z.string()}).parse(
        await request("jira.actions",review?{
          action:"convertConfirm",confirmed:true,taskId:item.id,expectedVersion:version,
          projectId:review.projectId,issueTypeId:review.issueTypeId,mapping:review.mapping,
          previewHash:review.previewHash,idempotencyKey:review.key
        }:{action:"convertReconcile",taskId:item.id,draftVersion:version}));
      if(id!==serial.current) return;
      setPending(result.linked?undefined:version);
      setNotice(result.linked?"Linked "+result.issueKey+". Refresh tasks to see the issue.":"Issue created. Check again to finish linking.");
    }catch(error){
      if(id===serial.current){
        const code=error instanceof Error?error.message:"";
        const outcome=confirmFailure(review?"confirm":"reconcile",code);
        if(review && outcome!=="unknown"){
          setPreview(review);
          setApproval(outcome==="approval");
          setNotice(outcome==="approval"?"Project approval is required.":outcome==="refused"?
            "Jira refused creation. Check the public fields.":code==="BUDGET_HELD"?HELD:
            "Creation blocked. Refresh the preview and check access.");
          return;
        }
        setPending(version);
        setNotice("Unable to verify the result. Check Jira before starting another conversion.");
      }
    }finally{busy.current=false;}
  }
  const [notice,setNotice]=useState("");
  const serial=useRef(0);
  const reset=()=>{serial.current++;setPreview(undefined);setApproval(false);setNotice("");};
  if(item.jiraLinkUnavailable) return <p>Linked Jira issue unavailable</p>;
  if(item.jiraIssueId) return <p>Linked Jira issue · {item.jiraIssueKey ?? item.jiraIssueId}</p>;
  return <details onToggle={e=>{setOpen(e.currentTarget.open);if(!e.currentTarget.open) reset();}}>
    <summary>Convert to Jira</summary>
    <p>Preview the public summary from your task title. Notes, attachments, chats and memory stay private.</p>
    <form className="task-conversion" onChange={reset} onSubmit={async event=>{
      event.preventDefault();
      reset();
      const id=serial.current;
      const values=new FormData(event.currentTarget);
      const projectId=String(values.get("project")),issueTypeId=String(values.get("type"));
      const mapping={summary:{from:"title"},
        ...(values.has("body")?{description:{from:"description"}}:{}),
        ...(values.has("due")?{duedate:{from:"dueDate"}}:{}),
        ...(values.get("assignee")?{assignee:{value:String(values.get("assignee")).trim()}}:{})};
      setNotice("Checking project fields…");
      try{
        const result=conversionPreview.parse(await request("jira.actions",{
          action:"convertPreview",taskId:item.id,projectId,issueTypeId,mapping
        }));
        if(id!==serial.current) return;
        if(result.taskId!==item.id || result.taskVersion!==item.version ||
          result.projectId!==projectId || result.issueTypeId!==issueTypeId) throw Error("STALE_DRAFT");
        setPreview({...result,mapping,key:crypto.randomUUID()});
        setNotice("");
      }catch{
        if(id===serial.current) setNotice("Preview unavailable. Refresh tasks and check the project, issue type and selected fields.");
      }
    }}>
      {open && <ConversionTarget reset={reset}/>}
      <div className="docket-fields">
        <label>Assignee account ID (optional)<input name="assignee" maxLength={255}/></label>
      </div>
      <div className="docket-fields">
        <label><input type="checkbox" name="body"/> Include description</label>
        {item.dueDate && <label><input type="checkbox" name="due"/> Include due date</label>}
        <button type="submit">Preview public fields</button>
        <button type="button" onClick={()=>void submit(pending ?? item.version)}>Check Jira result</button>
      </div>
    </form>
    {notice && <p role="status">{notice}</p>}
    {preview && preview.taskId===item.id && preview.taskVersion===item.version && <section aria-label="Jira preview" style={{overflowWrap:"anywhere"}}>
      <strong>Project {preview.projectId} · Issue type {preview.issueTypeId}</strong>
      <p>{preview.visibility.message}</p>
      <dl>{preview.diff.map((field,index)=><React.Fragment key={index}>
        <dt>{field.name}</dt><dd style={{whiteSpace:"pre-wrap"}}>{field.publicValue}</dd>
      </React.Fragment>)}</dl>
      <p>Excluded · {preview.notIncluded.notes} notes · {preview.notIncluded.attachments} attachments</p>
      {!!preview.missingRequired.length && <p>Required fields: {preview.missingRequired.join(", ")}</p>}
      {approval && preview.writesEnabled && preview.ready && <Confirmation title="Share these fields for approval?"
        trigger="Review approval request" confirm="Request project approval" onConfirm={()=>void ask(preview)}>
        <p>Share only the displayed public fields with project reviewers. Creating the issue requires a separate confirmation.</p>
      </Confirmation>}
      {preview.writesEnabled && preview.ready && preview.previewHash ?
        <Confirmation title="Create and link this issue?" trigger="Review creation" confirm="Create Jira issue"
          onConfirm={()=>void submit(preview.taskVersion,preview)}>
          <p>Publish the displayed fields to project {preview.projectId} and link this task.</p>
        </Confirmation> : <p role="status">Preview only. No Jira issue was created.</p>}
    </section>}
  </details>;
}

export function TaskList({tasks,teams,onSave,date}:{
  date?:string|undefined;
  tasks:Task[];teams:Team[];onSave:(input:Mutation)=>void
}) {
  if(!tasks.length) return <StatusNote title="No personal tasks yet">Add your first task above.</StatusNote>;
  return <ul className="task-list" style={listStyle}>{tasks.map(item=>{
    const {id:taskId,version:expectedVersion}=item;
    const command=(type:string,fields:Record<string,unknown>={})=>
      onSave({action:"command",taskId,expectedVersion,command:{type,...fields}});
    const active=item.status==="open";
    return <li key={taskId} style={rowStyle}>
      <div className="docket-fields">
        <strong>{item.title}</strong><span>{active?"Open":"Done"}</span>
        {item.dueDate && <span>Due {item.dueDate}</span>}
        {item.trackedMinutes>0 && <span>{item.trackedMinutes} min tracked</span>}
        {item.access.mode!=="none" && <span>{item.access.mode==="agents"?
          "Selected agents · "+(item.access.agentIds ?? []).join(", "):
          (item.access.mode==="default_team"?"Default team · ":"AI access · ")+
          item.access.teamIds.map(id=>teams.find(t=>t.teamId===id)?.name ?? id).join(", ")}</span>}
      </div>
      <div className="docket-fields">
        {active && item.recurrence
          ? <Confirmation title="Complete the whole series?" trigger="Complete series" confirm="Complete series"
              onConfirm={()=>command("complete")}><p>This closes all remaining occurrences of {item.title}.</p></Confirmation>
          : <button type="button" onClick={()=>command(active?"complete":"reopen")}>{active?"Mark done":"Reopen"}</button>}
        {(active || item.timer) && <button type="button" onClick={()=>command(item.timer?"timer.stop":"timer.start")}>
          {item.timer?"Stop timer":"Start timer"}</button>}
        {item.access.mode!=="none" && <button type="button" onClick={()=>
          onSave({action:"setAccess",expectedVersion,input:{taskId,mode:"none"}})}>Revoke AI access</button>}
      </div>
      <div className="task-tools">
        <Conversion key={item.id} item={item}/>
        <TaskActivity item={item} command={command} date={date}/>
        <details>
          <summary>Edit task and access</summary>
          <form className="docket-fields task-edit" onSubmit={e=>{
            e.preventDefault();
            const values=new FormData(e.currentTarget);
            const due=e.currentTarget.elements.namedItem("dueDate") as HTMLInputElement;
            if (due.value && !z.iso.date().safeParse(due.value).success) {
              due.setCustomValidity("Enter a valid date in YYYY-MM-DD format.");
              due.reportValidity();
              return;
            }
            command("update",{patch:{title:String(values.get("title")).trim(),dueDate:due.value||null}});
          }}>
            <label>Task title<input required maxLength={255} name="title" defaultValue={item.title}/></label>
            <label>Due date<input type="text" placeholder="YYYY-MM-DD" maxLength={10} onInput={e=>e.currentTarget.setCustomValidity("")} name="dueDate" defaultValue={item.dueDate ?? ""}/></label>
            <button className="docket-primary" type="submit">Save changes</button>
          </form>
          {item.access.mode==="none" && <p className="task-access-state">AI access off</p>}
          {teams.length>0 && <div className="docket-fields task-share">{teams.map(t=>
            <Confirmation key={t.teamId} title="Replace task access?" trigger={"Share with "+(t.name ?? t.teamId)}
              confirm="Share task" onConfirm={()=>onSave({action:"setAccess",expectedVersion,
                input:{taskId,mode:"teams",teamIds:[t.teamId]}})}>
              <p>Only {t.name ?? t.teamId} will have AI access to {item.title}. Notes and attachments stay private.</p>
            </Confirmation>)}</div>}
          <AgentAccess item={item} teams={teams} onSave={onSave}/>
          <div className="task-delete">
            <Confirmation title="Delete this personal task?" trigger="Delete task" confirm="Confirm deletion"
              onConfirm={()=>command("delete")}>
              <p>{item.title}</p>
              <p>{item.recurrence && "This removes the entire series. "}AI access and active work on this task will stop.
                This action cannot be undone in My Tasks. Jira issues stay unchanged.</p>
            </Confirmation>
          </div>
        </details>
      </div>
    </li>;
  })}</ul>;
}

type SavedList=z.infer<typeof workSnapshot>["smartLists"][number];
function SmartListForm({teams,current,onSave}:{teams:Team[];current:SavedList|undefined;
  onSave:(name:string,filters:Record<string,string[]>)=>void}) {
  const changed=useRef(new Set<string>());
  const previous=(key:string)=>current?.filters[key] ?? [];
  const initial=(key:string)=>previous(key).length===1 ? previous(key)[0] : "";
  const field=(name:string,label:string,values:string[]) => <label>{label}
    <select name={name} defaultValue={initial(name)}><option value="">Any</option>
      {values.map(value=><option key={value} value={value}>{value==="jira"?"Jira":value.replaceAll("_"," ")}</option>)}
    </select>
  </label>;
  return <details>
    <summary>{current?"Edit Smart List":"Create Smart List"}</summary>
    <form className="docket-fields smart-list-form" onChange={event=>{
      const control=event.target;
      if(control instanceof HTMLInputElement || control instanceof HTMLSelectElement) changed.current.add(control.name);
    }} onSubmit={event=>{
      event.preventDefault();
      const values=new FormData(event.currentTarget);
      const name=String(values.get("name")).trim();
      const filters:Record<string,string[]>=current ? {...current.filters} : {statuses:["todo","in_progress","done"]};
      for(const key of ["sources","relations","due","statuses","priorities","teamIds","projectIds","assigneeIds"]){
        if(current && !changed.current.has(key)) continue;
        const value=String(values.get(key) ?? "").trim();
        if(value) filters[key]=[value];
        else if(key==="statuses") filters[key]=["todo","in_progress","done"];
        else delete filters[key];
      }
      if(name) onSave(name,filters);
    }}>
      <label>List name<input name="name" defaultValue={current?.name} required maxLength={100} pattern=".*\S.*"/></label>
      {field("sources","Work source",["personal","jira"])}
      {field("relations","Relation",["assigned","requested","promised","waiting","blocking_others","dependency","watching","needs_review"])}
      {field("due","Due window",["overdue","today","week","later","none"])}
      {field("statuses","Task status",["todo","in_progress","done"])}
      {field("priorities","Priority level",["highest","high","medium","low","lowest"])}
      <label>Personal team<select name="teamIds" defaultValue={initial("teamIds")}><option value="">Any</option>
        {teams.map(t=><option value={t.teamId} key={t.teamId}>{t.name ?? t.teamId}</option>)}
      </select></label>
      <label>Project ID<input name="projectIds" defaultValue={initial("projectIds")} maxLength={200}/></label>
      <label>Assignee account ID<input name="assigneeIds" defaultValue={initial("assigneeIds")} maxLength={200}/></label>
      <button type="submit">{current?"Update Smart List":"Save Smart List"}</button>
    </form>
  </details>;
}

const importancePercent=(value:number|null)=>value===null?"":String(Number((value*100).toFixed(8)));

function PlanningPreferences({work,onSave}:{
  work:z.infer<typeof workSnapshot>;onSave:(input:PlanningInput)=>void
}) {
  return <details className="planning-preferences">
    <summary>Planning preferences</summary>
    <form onSubmit={event=>{
      event.preventDefault();
      const form=new FormData(event.currentTarget);
      const projectChanges=work.projects.flatMap((project,i)=>{
        const included=form.has("include-"+i);
        const raw=form.get("importance-"+i);
        const importance=raw===importancePercent(project.importance) ? project.importance
          : raw==="" ? null : Number(raw)/100;
        if(included===project.included && importance===project.importance) return [];
        return [{id:project.id,included,importance}];
      });
      onSave({capacityMinutes:Number(form.get("capacity")),projectChanges});
    }}>
      <p>Only your task views and My Day use these settings. Jira stays unchanged.</p>
      <label>Daily capacity (minutes)
        <input required type="number" name="capacity" min={30} max={1440} defaultValue={work.dayPreview.capacityMinutes}/>
      </label>
      {work.projects.length>0 && <>
        <p>Choose projects to include. Importance adds up to 10 priority points. Leave it blank if unknown.</p>
        {work.projects.map((project,i)=><div key={project.id} className="planning-project">
          <label><input type="checkbox" name={"include-"+i} defaultChecked={project.included}/> Include {project.key}</label>
          <label>Importance (%)
            <input type="number" name={"importance-"+i} aria-label={"Importance for "+project.key}
              min={0} max={100} step="any" placeholder="Unset"
              defaultValue={importancePercent(project.importance)}/>
          </label>
        </div>)}
      </>}
      {!work.coverage.jiraComplete && <p role="status">Some projects could not be loaded. Their settings will be preserved.</p>}
      <button type="submit">Save planning preferences</button>
    </form>
  </details>;
}

function Suggestion({candidate,tasks,team,settingsVersion,onDecide}:{
  candidate:z.infer<typeof workSnapshot>["candidates"][number];tasks:Task[];team:string|null;
  settingsVersion:number;onDecide:(decision:Decision)=>void
}) {
  const [target,setTarget]=useState("");
  const open=tasks.filter(t=>t.status==="open");
  const chosen=open.find(t=>t.id===target);
  const {id:candidateId,title,suggestedDueDate,sourceIssueKey}=candidate;
  const evidence=<ul>{candidate.evidence.map((source,i)=>
    <li key={i}>{sourceIssueKey ?? "Issue "+source.issueId} · {source.quote}</li>)}</ul>;
  return <article>
    <strong>{title}</strong>{suggestedDueDate && <span> · Due {suggestedDueDate}</span>}
    {sourceIssueKey && <p>Suggested from a request to you. Creating a task does not reply to or resolve the request.</p>}
    {evidence}
    <div className="docket-fields">
      <Confirmation trigger="Accept" title="Create a personal task?" confirm="Create task"
        onConfirm={()=>onDecide({candidateId,decision:"accept",settingsVersion})}>
        <p>{title}{suggestedDueDate && " · Due "+suggestedDueDate}</p>
        {sourceIssueKey && evidence}
        <p>{team ? "Default AI access · "+team : "AI access off"}</p>
      </Confirmation>
      {open.length>0 && <select aria-label={title+" into"} value={target} onChange={e=>setTarget(e.target.value)}>
        <option value="">Merge into an open task…</option>
        {open.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
      </select>}
      {chosen && <Confirmation trigger="Merge" title="Link evidence to this task?" confirm="Link evidence"
        onConfirm={()=>onDecide({candidateId,decision:"merge",taskId:chosen.id})}>
        <p>{chosen.title}</p>{sourceIssueKey && evidence}<p>The title, due date and AI access will stay the same.</p>
      </Confirmation>}
      <Confirmation trigger="Ignore" title="Ignore this suggestion?" confirm="Ignore suggestion"
        onConfirm={()=>onDecide({candidateId,decision:"ignore"})}>
        <p>{title} will be dismissed without creating a task.</p>
      </Confirmation>
    </div>
  </article>;
}

export function TaskDetail({taskId}:{taskId:string}){
  const load=useCallback(async()=>{
    const item=task.parse(await request("workspace.call",{action:"get",taskId}));
    if(item.id!==taskId) throw Error("NOT_AVAILABLE");
    return item;
  },[taskId]);
  const {data,notice,refresh}=usePage(load,"tasks");
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>heading.current?.focus(),[]);
  return <section>
    <header><h2 tabIndex={-1} ref={heading}>Task details</h2>
      <button type="button" onClick={()=>void refresh()}>Refresh task</button></header>
    {notice}
    {data && <TaskList tasks={[data]} teams={[]} onSave={refresh}/>}
  </section>;
}

export function MyTasks() {
  const [smart,setSmart]=useState("");
  const load=useCallback(()=>loadPersonal(smart),[smart]);
  const {data,refresh,notice}=usePage(load, "tasks");
  const [filter,setFilter] = useState("all");
  const current=data?.work?.smartLists.find(list=>list.id===smart);
  const visible = data?.tasks.filter(task => filter === "all" || task.status === filter) ?? [];
  return <>
    <header><h2>My Tasks</h2><button type="button" onClick={()=>void refresh()}>Refresh tasks</button></header>
    {notice}
    {smart && data && !data.work && <button type="button" onClick={()=>setSmart("")}>Return to all tasks</button>}
    {data && <div className="docket-reveal">
      <form className="docket-fields task-add" onSubmit={e=>{
        e.preventDefault();
        const text=String(new FormData(e.currentTarget).get("text")).trim();
        if(text) void refresh({action:"quickAdd",expectedVersion:data.defaults?.version ?? 0,input:{text}});
      }}>
        <input aria-label="New task" placeholder="Add a personal task" name="text" required maxLength={255}/>
        <button className="docket-primary" type="submit">Quick add</button>
      </form>
      <div className="task-options">
      {data.defaults && <DefaultTeam teams={data.teams} current={data.defaults.teamId}
        save={teamId=>void refresh({action:"setDefaultTeam",teamId,expectedVersion:data.defaults!.version})}/>}
      {!smart && data.work && <PlanningPreferences work={data.work}
        onSave={input=>void refresh({action:"savePreferences",expectedVersion:data.work!.versions.settings,input})}/>}
      {data.work && <SmartListForm key={smart} teams={data.teams} current={current} onSave={(name,filters)=>
        void refresh({action:"saveSmartList",expectedVersion:data.work!.versions.settings,
          input:{name,filters,...(current?{id:current.id}:{})}})}/>}
      </div>
      {!smart && data.work && data.work.candidates.length>0 && <section aria-label="Suggested tasks">
        <h3>Suggested tasks</h3>
        <p>Review the evidence before accepting. Suggestions are excluded from task totals.</p>
        {data.work.candidates.map(candidate=><Suggestion key={candidate.id} candidate={candidate} tasks={data.tasks}
          team={data.teams.find(t=>t.teamId===data.work?.defaultTeamId)?.name ?? data.work!.defaultTeamId}
          settingsVersion={data.work!.versions.settings}
          onDecide={input=>void refresh({action:"decideCandidate",expectedVersion:data.work!.versions.candidates,input})}/>)}
      </section>}
      <div className="docket-fields task-filters">
        {data.work && <label>Saved list<select value={smart} onChange={event=>{
          setFilter("all");
          setSmart(event.currentTarget.value);
        }}>
          <option value="">All work</option>
          {data.work.smartLists.map(list=><option value={list.id} key={list.id}>{list.name}</option>)}
        </select></label>}
        {current && <Confirmation trigger="Delete Smart List" title="Delete this saved list?" confirm="Delete list"
          onConfirm={()=>void refresh({action:"deleteSmartList",expectedVersion:data.work!.versions.settings,
            input:{id:current.id}},()=>{setFilter("all");setSmart("");})}>
          <p>Delete {current.name}? Your tasks and Jira issues will stay unchanged.</p>
        </Confirmation>}
        <div className="select-field"><label htmlFor="task-status">Filter tasks</label>
        <select id="task-status" value={filter} onChange={event=>setFilter(event.currentTarget.value)}>
          <option value="all">All tasks</option><option value="open">Open</option><option value="done">Done</option>
        </select></div>
        {!data.work && !smart && <span role="status">{visible.length} of {data.tasks.length}</span>}
      </div>
      {data.work ? <WorkView work={data.work} filter={filter} filtered={!!smart}
        onSort={input=>void refresh({action:"savePreferences",expectedVersion:data.work!.versions.settings,input})}
        onPlan={itemIds=>void refresh({action:"applyMyDay",expectedVersion:data.work!.versions.settings,
          input:{date:data.work!.today,itemIds}})}
        onView={lastView=>void refresh({action:"savePreferences",expectedVersion:data.work!.versions.settings,input:{lastView}})}
        personal={(id,date)=>{
          const item=data.tasks.find(t=>t.id===id);
          return item ? <TaskList date={date} tasks={[item]} teams={data.teams} onSave={refresh}/> : null;
        }}/> : smart ? <p role="status">This saved list is unavailable.</p> : <>
        <p role="status">Combined view unavailable. Showing personal tasks only.</p>
        {!visible.length && filter !== "all"
        ? <p role="status">No tasks match this filter.</p>
        : <TaskList tasks={visible} teams={data.teams} onSave={refresh}/>}
      </>}
      <MessengerAssignments/>
    </div>}
  </>;
}

const show=(v:unknown)=>v==null?"—":typeof v==="string"?v:JSON.stringify(v);
const approvalModes={single:"Single",all:"All",any:"Any one",sequential:"In order"};
function ApprovalDetails({item}:{item:Approval}) {
  const executor=item.executor;
  return <section aria-label="Request details">
    <p>Request {item.id} · Revision {item.revision} · Version {item.version}</p>
    <p>Requested by {item.requesterId} · Visibility {item.visibility}</p>
    {executor && <p>Executor · {executor.kind==="ai" ? "AI "+(executor.agentId ?? "agent")+" for " : ""}{executor.userId}</p>}
    <p>Estimated cost · {item.costEstimate ?? "Not provided"}</p>
    {item.createdAt!==undefined && <p>Created {new Date(item.createdAt).toLocaleString("en")}</p>}
    {item.claimed && <p>{item.postingVerified?"Jira change verified.":"Claimed for execution. Completion has not been verified here."}</p>}
    {item.evidence.length>0 && <ul aria-label="Evidence">{item.evidence.map((e,i)=>
      <li key={i}>{e.sourceId} · Revision {e.revision}</li>)}</ul>}
    <h3>Proposed changes</h3>
    {!item.diff.length && <p>No field changes to display.</p>}
    {item.diff.map((d,i)=><div key={i}>
      <strong>{d.field}</strong>
      <dl><dt>Before</dt><dd style={{whiteSpace:"pre-wrap"}}>{show(d.before)}</dd>
        <dt>After</dt><dd style={{whiteSpace:"pre-wrap"}}>{show(d.after)}</dd></dl>
    </div>)}
    {item.history.length>0 && <><h3>Request history</h3>
      <ol>{item.history.map((h,i)=><li key={i}>
        {h.kind.replaceAll("_"," ")} · {h.actorId}{h.agentId && " · "+h.agentId} · Revision {h.revision}
        {" · "}{new Date(h.at).toLocaleString("en")}{h.note && <p>{h.note}</p>}
      </li>)}</ol></>}
  </section>;
}

export function ApprovalList({items,onReview}:{items:Approval[];onReview?:(id:string,item:Approval)=>void}) {
  if(!items.length) return <StatusNote title="No approvals to show">Only requests you can access appear here.</StatusNote>;
  return <ul style={listStyle}>{items.map(item=>{
    return <li key={JSON.stringify([item.visibility,item.target.projectId,item.id])} style={rowStyle}>
      <div className="docket-fields">
        <strong>{item.target.issueKey ?? item.target.projectId} · {item.action.replaceAll("_"," ")}</strong>
        <span className="docket-scope">{item.status.replaceAll("_"," ")}</span>
        <span>{item.risk} risk</span>
      </div>
      <p>{item.reason}</p>
      {item.targetChanged && <p role="status">The Jira target has changed. These changes describe an earlier version.</p>}
      {!onReview && !item.targetChanged && item.status==="pending" && <ul aria-label="Approval requirements" style={listStyle}>
        {item.requirements.map(rule=><li key={rule.id} className="docket-fields">
          <strong>{rule.id==="default" ? "Requester confirmation" : approvalModes[rule.mode]+" · "+rule.id}</strong>
          {rule.satisfied && <span className="docket-scope">Satisfied</span>}
          {rule.approvedBy.length>0 && <span>Approved by {rule.approvedBy.join(", ")}</span>}
          {!rule.satisfied && rule.awaiting.length>0 && <span>Waiting on {rule.awaiting.join(", ")}</span>}
        </li>)}
      </ul>}
      <p>Expires {new Date(item.expiresAt).toLocaleString("en")}</p>
      {onReview ? <button type="button" onClick={()=>onReview(item.id,item)}>Review changes</button>
        : <ApprovalDetails item={item}/>}
    </li>;
  })}</ul>;
}
const jiraDraft=z.object({actionId:z.string(),draftVersion:z.number().int().positive(),payloadHash:z.string(),
  payload:z.object({issueId:z.string(),kind:z.string()})});
const jiraPreview=z.object({draft:jiraDraft,before:z.record(z.string(),z.unknown()),after:z.record(z.string(),z.unknown()),
  stale:z.boolean(),permitted:z.boolean(),canConfirm:z.boolean(),writesEnabled:z.boolean(),approvalRequired:z.boolean(),
  limitReached:z.boolean().optional()});
const changes={comment:["Comment text","body"],assignee:["Assignee account ID","accountId"],
  priority:["Priority ID","priorityId"],due_date:["Due date","dueDate"],transition:["Transition ID","transitionId"]} as const;

const pendingChanges=z.array(z.object({actionId:z.string(),draftVersion:z.number().int().positive(),
  kind:z.string(),updatedAt:z.string()}));

export async function resolveChangeIssue(value:string){
  const issueKey=value.trim().toUpperCase();
  const numeric=/^[1-9]\d{0,17}$/;
  if(numeric.test(issueKey)) return issueKey;
  if(!/^[A-Z][A-Z0-9_]*-[1-9]\d{0,17}$/.test(issueKey) || issueKey.length>255) throw Error("INVALID_INPUT");
  return z.object({issueKey:z.literal(issueKey),issueId:z.string().regex(numeric)}).parse(
    await request("jira.actions",{action:"resolveIssue",issueKey})).issueId;
}

function JiraChange(){
  const [choices,setChoices]=useState<{id:string;name:string}[]>([]);
  async function loadChoices(form:HTMLFormElement|null){
    if(!form || lock.current || unknown) return;
    const issue=String(new FormData(form).get("issueId")).trim();
    if(!issue){setNotice("Enter a Jira issue key or ID first.");return;}
    lock.current=true;
    setBusy(true);
    setReview(undefined);
    setChoices([]);
    setNotice("");
    try{
      const issueId=await resolveChangeIssue(issue);
      const items=z.array(z.object({id:z.string(),name:z.string()})).parse(
        await request("jira.actions",{action:"choices",issueId,kind}));
      setChoices(items);
      if(!items.length) setNotice("No options available for this issue.");
    }catch{setNotice("Options unavailable. Check issue access and project settings.");}
    finally{lock.current=false;setBusy(false);}
  }
  const [pending,setPending]=useState<z.infer<typeof pendingChanges>>([]);
  async function recover(item?:typeof pending[number]){
    if(lock.current) return;
    lock.current=true;
    setBusy(true);
    setPending([]);
    try{
      if(item){
        const {actionId,draftVersion}=item;
        z.object({status:z.literal("succeeded")}).parse(await request("jira.actions",{action:"reconcile",actionId,draftVersion}));
        setNotice("Jira change verified.");
        if(review?.draft.actionId===actionId){setReview(undefined);setUnknown(false);}
      }
      setPending(pendingChanges.parse(await request("jira.actions",{action:"pending"})));
    }catch{
      setNotice("Unable to verify pending changes. Check again before posting.");
    }finally{lock.current=false;setBusy(false);}
  }
  const [kind,setKind]=useState<keyof typeof changes>("comment");
  const [review,setReview]=useState<z.infer<typeof jiraPreview>&{target:string;privateReview?:boolean}>();
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [unknown,setUnknown]=useState(false);
  const [label,field]=changes[kind];
  const lock=useRef(false);
  async function perform(action:"confirm"|"reconcile"|"requestApproval"){
    if(!review || lock.current || !review.canConfirm || !review.writesEnabled || unknown!==(action==="reconcile")) return;
    lock.current=true;
    setBusy(true);
    const {actionId,draftVersion,payloadHash}=review.draft;
    try{
      const result=await request("jira.actions",{action,actionId,draftVersion,...(action==="reconcile"?{}:
        {payloadHash,idempotencyKey:crypto.randomUUID(),...(action==="confirm"?{confirmed:true}:{reason:"Review this Jira change."})})});
      if(action==="requestApproval"){
        if(review.privateReview) setReview(undefined);
        setNotice("Refresh approvals below to review the request. Posting requires separate confirmation.");
      }else{
        z.object({status:z.literal("succeeded")}).parse(result);
        setReview(undefined);
        setUnknown(false);
        setNotice("Jira change verified.");
      }
    }catch(error){
      const code=error instanceof Error?error.message:"";
      if(action==="requestApproval"){
        setNotice(approvalRequestFailure(code));
        return;
      }
      const outcome=confirmFailure(action,code);
      if(outcome==="approval"){
        setNotice("Approval is required. Check the inbox before confirming.");
      }else if(outcome==="blocked"){
        setReview(undefined);
        setNotice(blockedNotice(code));
      }else if(outcome==="refused"){
        // Nothing reached Jira: keep the reviewed draft so the user can confirm it again.
        setUnknown(false);
        setNotice("Jira refused the change and nothing was applied. Review the draft before confirming again.");
      }else{
        setUnknown(true);
        setNotice("Result unverified. Check the original request before posting again.");
      }
    }finally{lock.current=false;setBusy(false);}
  }
  return <details>
    <summary>Prepare a Jira change</summary>
    <button type="button" disabled={busy} onClick={()=>void recover()}>Find pending changes</button>
    {pending.map(item=><p key={item.actionId}>{item.kind} · {item.updatedAt} · Version {item.draftVersion}{" "}
      <button type="button" disabled={busy} onClick={()=>void recover(item)}>Check posting result</button>
    </p>)}
    <form onChange={e=>{setNotice("");setReview(undefined);if((e.target as HTMLInputElement).name!=="value") setChoices([]);}} onSubmit={async e=>{
      e.preventDefault();
      if(lock.current || unknown) return;
      const values=new FormData(e.currentTarget);
      const target=String(values.get("issueId")).trim().toUpperCase();
      lock.current=true;
      setBusy(true);
      setReview(undefined);
      setNotice("");
      try{
        const issueId=await resolveChangeIssue(target);
        const payload={kind,issueId,[field]:String(values.get("value")).trim()};
        const draft=jiraDraft.parse(await request("jira.actions",{action:"draft",payload,idempotencyKey:crypto.randomUUID(),
          ...(values.has("privateReview")?{privateReview:true}:{})}));
        const next=jiraPreview.parse(await request("jira.actions",{action:"preview",actionId:draft.actionId}));
        if(next.draft.actionId!==draft.actionId || next.draft.payloadHash!==draft.payloadHash ||
          next.draft.draftVersion!==draft.draftVersion || next.draft.payload.issueId!==issueId ||
          next.draft.payload.kind!==kind || next.stale || !next.permitted) throw Error("NOT_AVAILABLE");
        setReview({...next,target,privateReview:values.has("privateReview")});
      }catch{setNotice("Preview unavailable. Check the issue, values and access.");}
      finally{lock.current=false;setBusy(false);}
    }}>
      <fieldset disabled={busy || unknown} className="docket-fields">
        <label>Jira issue key or ID<input required name="issueId" maxLength={255} placeholder="PAY-35"/></label>
        <label>Change<select value={kind} onChange={e=>setKind(e.target.value as keyof typeof changes)}>
          {Object.entries(changes).map(([id,[name]])=><option key={id} value={id}>{name}</option>)}
        </select></label>
        <label key={kind}>{label}{kind==="comment"?<textarea name="value" required/>:
          <input name="value" required type={kind==="due_date"?"date":"text"}/>}</label>
        {(kind==="priority" || kind==="transition") && <>
          <button type="button" onClick={e=>void loadChoices(e.currentTarget.form)}>Show available IDs</button>
          {kind==="priority" && !!choices.length && <p>Jira may restrict which priorities can be applied to this issue.</p>}
          {!!choices.length && <ul>{choices.map(choice=><li key={choice.id}>{choice.name} · {choice.id}</li>)}</ul>}
        </>}
        <label><input type="checkbox" name="privateReview"/> Require my approval in my private inbox before posting</label>
        <button type="submit">Preview change</button>
      </fieldset>
    </form>
    {review && <section style={{overflowWrap:"anywhere"}}>
      <strong>Issue {review.target} · Version {review.draft.draftVersion}</strong>
      {Object.entries(review.after).map(([key,value])=><p key={key} style={{whiteSpace:"pre-wrap"}}>
        {key} · {String(review.before[key]??"—")} → {String(value)}</p>)}
      {!busy && (unknown?<button type="button" onClick={()=>void perform("reconcile")}>Check posting result</button>:
        review.writesEnabled && review.canConfirm?<div className="docket-fields">
          {review.approvalRequired && <button type="button" onClick={()=>void perform("requestApproval")}>Request approval</button>}
          {!review.privateReview && <Confirmation title="Apply this Jira change?" trigger="Review posting" confirm="Confirm Jira change"
            onConfirm={()=>void perform("confirm")}><p>Apply the displayed change to issue {review.target} as your account.</p></Confirmation>}
        </div>:<p role="status">{postingStatus(review)}</p>)}
    </section>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}

export function ApprovalInbox({initialRequestId="",project="",personal=false}:{initialRequestId?:string;project?:string;personal?:boolean}) {
  const [filter,setFilter]=useState<ApprovalFilter>("all");
  const [selected,setSelected]=useState(initialRequestId);
  const [linked,setLinked]=useState(project);
  const select=(id:string,item?:Approval)=>{
    setLinked(personal && item && (item.visibility==="project" || item.visibility==="team") ? item.target.projectId : project);
    setSelected(id);
  };
  return <>{personal && !selected && <JiraChange/>}<ApprovalResults project={linked} key={selected+"-"+filter} filter={filter} setFilter={setFilter} selected={selected} select={select}/></>;
}

const reviewLabels={
  approve:["Approve","Confirm approval"],reject:["Reject","Confirm rejection"],
  request_changes:["Request changes","Confirm change request"],cancel:["Cancel request","Confirm cancellation"]
} as const;
type ReviewAction=keyof typeof reviewLabels;

function ReviewControls({item,submit,project}:{project:string;item:Approval;submit:(save:()=>Promise<void>)=>void}) {
  const [choice,choose]=useState<ReviewAction>();
  const [note,setNote]=useState("");
  if(!item.version || item.claimed || item.expiresAt<=Date.now()) return null;
  const options:ReviewAction[]=[];
  if(item.status==="pending" && item.canDecide && !item.targetChanged){
    if(item.executor?.kind==="user" && ((item.action==="save_memory" && (item.visibility==="private" || item.visibility==="team")) ||
      (item.privateDraft && item.visibility==="private"))) options.push("approve");
    options.push("reject","request_changes");
  }
  if(item.canCancel) options.push("cancel");
  if(!options.length) return null;
  if(!choice) return <div className="docket-fields">{options.map(action=>
    <button key={action} type="button" onClick={()=>choose(action)}>{reviewLabels[action][0]}</button>)}</div>;
  return <form onSubmit={event=>{
    event.preventDefault();
    const payload={...(project?{detailProjectId:project}:{}),requestId:item.id,expectedVersion:item.version,confirmed:true,idempotencyKey:crypto.randomUUID(),
      ...(choice==="cancel"?{action:"cancel"}:{action:"decide",decision:choice,...(note.trim()?{comment:note.trim()}:{})})};
    submit(async()=>{await request("approval.call",payload);});
  }}>
    <p>{reviewLabels[choice][0]} for {item.target.issueKey ?? item.target.projectId}, version {item.version}?</p>
    {choice!=="cancel" && <label>Note for participants<textarea maxLength={2000} value={note}
      onChange={event=>setNote(event.target.value)}/></label>}
    <div className="docket-fields">
      <button type="submit">{reviewLabels[choice][1]}</button>
      <button type="button" onClick={()=>{choose(undefined);setNote("");}}>Go back</button>
    </div>
  </form>;
}

function ApprovedChange({item,refresh}:{item:Approval;refresh:()=>void}){
  const [notice,setNotice]=useState("");
  const lock=useRef(false);
  const draft=item.privateDraft;
  if(!draft || item.visibility!=="private" || item.status!=="approved" || item.claimed || item.targetChanged ||
    item.expiresAt<=Date.now()) return null;
  async function post(){
    if(!draft || lock.current) return;
    lock.current=true;
    setNotice("Checking the approved draft…");
    try{
      const live=jiraPreview.parse(await request("jira.actions",{action:"preview",actionId:draft.actionId}));
      if(live.stale || !live.permitted || !live.writesEnabled || !live.canConfirm || !live.approvalRequired ||
        live.draft.actionId!==draft.actionId || live.draft.draftVersion!==draft.draftVersion ||
        live.draft.payloadHash!==draft.payloadHash){
        setNotice("This draft is no longer available for posting. Review it again.");
        return;
      }
      const result=await request("jira.actions",{action:"confirm",...draft,confirmed:true,idempotencyKey:crypto.randomUUID()});
      z.object({status:z.literal("succeeded")}).parse(result);
      setNotice("Jira change verified.");
      refresh();
    }catch(error){
      const code=error instanceof Error?error.message:"";
      const outcome=confirmFailure("confirm",code);
      setNotice(outcome==="refused"?"Jira refused the change. Create a new draft for review.":
        outcome==="blocked"?blockedNotice(code):
        outcome==="approval"?"Approval could not be verified. Refresh the request before posting.":
        "Posting could not be verified. Check pending changes before retrying.");
    }finally{lock.current=false;}
  }
  return <>{!notice && <Confirmation title="Apply this Jira change?" trigger="Review posting" confirm="Confirm Jira change"
    onConfirm={()=>void post()}><p>Apply the approved change to {item.target.issueKey} as your account.</p>
    {item.action==="post_comment" && <p>Everyone who can view this Jira issue can read the comment.</p>}
    {item.diff.map(d=><p key={d.field} style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>
      {d.field} · {String(d.before??"—")} → {String(d.after??"—")}</p>)}</Confirmation>}
    {notice && <p role="status">{notice}</p>}</>;
}

function ApprovalResults({selected,select,filter,setFilter,project}:{project:string;
  selected:string;select:(id:string,item?:Approval)=>void;filter:ApprovalFilter;setFilter:(filter:ApprovalFilter)=>void
}) {
  const [page,setPage]=useState(0);
  const load=useCallback(()=>selected ? loadApproval(selected,project) : loadApprovals(filter),[selected,filter,project]);
  const {data,refresh,notice}=usePage(load, "approvals");
  useEffect(()=>{
    if(!data) return;
    const now=Date.now();
    let next=Infinity;
    for(const item of data) {
      if(!item.claimed && ["pending","changes_requested","approved"].includes(item.status) && item.expiresAt>now)
        next=Math.min(next,item.expiresAt);
    }
    if(!Number.isFinite(next)) return;
    const timer=setTimeout(()=>void refresh(),Math.min(next-now,2147483647));
    return ()=>clearTimeout(timer);
  },[data,refresh]);
  return <>
    <header><h2>Approval Inbox</h2><button type="button" onClick={()=>void refresh()}>Refresh approvals</button></header>
    <p>Review decisions are recorded in Docket. Posting to Jira requires separate confirmation.</p>
    {selected ? <button type="button" onClick={()=>select("")}>Back to requests</button> :
      <label>Show requests<select value={filter} onChange={e=>setFilter(e.target.value as ApprovalFilter)}>
        <option value="all">All accessible requests</option>
        <option value="awaiting_me">Awaiting me</option>
        <option value="requested_by_me">Requested by me</option>
      </select></label>}
    {notice}
    {data && <div className="docket-reveal" style={{overflowWrap:"anywhere"}}>
      {!selected && <p role="status">{data.length} {data.length===1?"request":"requests"}</p>}
      <ApprovalList items={selected?data:data.slice(page*20,page*20+20)} onReview={selected?undefined:select}/>
      {!selected && (page>0 || data.length>20) && <nav aria-label="Approval pages">
        <button type="button" disabled={page===0} onClick={()=>setPage(page-1)}>Previous</button>
        <button type="button" disabled={(page+1)*20>=data.length} onClick={()=>setPage(page+1)}>Next</button>
      </nav>}
      {selected && data[0] && <ReviewControls project={project} item={data[0]} submit={save=>void refresh(save)}/>}
      {selected && data[0] && <ApprovedChange item={data[0]} refresh={()=>void refresh()}/>}
    </div>}
  </>;
}
