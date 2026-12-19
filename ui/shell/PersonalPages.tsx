import React, { useCallback, useEffect, useRef, useState } from "react";
import { WeeklyAssignments } from "../messenger/Assignment";
import { z } from "zod";
import { Confirmation, StatusNote } from "../components/Workspace";

const task = z.object({
  id:z.string(), version:z.number().int().positive(), title:z.string(), dueDate:z.string().nullable(),
  status:z.enum(["open","done"]), trackedMinutes:z.number().nonnegative(),
  timer:z.object({startedAt:z.string()}).nullable(),
  access:z.object({mode:z.enum(["none","teams","agents","default_team"]),teamIds:z.array(z.string())})
});
const team = z.object({teamId:z.string(),name:z.string().optional()});
const approval = z.object({
  id:z.string(), status:z.string(), action:z.string(), risk:z.string(), reason:z.string(),
  target:z.object({projectId:z.string(),issueKey:z.string().optional()}),
  expiresAt:z.number(), requirements:z.array(z.object({
    id:z.string(), mode:z.enum(["single","all","any","sequential"]), satisfied:z.boolean(),
    approvedBy:z.array(z.string()), awaiting:z.array(z.string())
  })),
  diff:z.array(z.object({field:z.string(),before:z.unknown(),after:z.unknown()}))
});
type Task=z.infer<typeof task>;
type Team=z.infer<typeof team>;
type Approval=z.infer<typeof approval>;
type Mutation=
  | {action:"quickAdd";input:{text:string}}
  | {action:"command";taskId:string;expectedVersion:number;command:Record<string,unknown>}
  | {action:"setAccess";expectedVersion:number;input:{taskId:string;mode:"none"|"teams";teamIds?:string[]}};

async function request(route:"workspace.call"|"approval.call",payload:Record<string,unknown>) {
  const {invoke}=await import("@forge/bridge");
  const raw=await invoke<unknown>(route,payload);
  const response=raw && typeof raw==="object" && "body" in raw ? raw.body : raw;
  const result=z.object({ok:z.boolean(),code:z.string().optional(),data:z.unknown()}).parse(response);
  if(!result.ok) throw Error(result.code ?? "NOT_AVAILABLE");
  return result.data;
}

export async function loadTasks() {
  return z.object({items:z.array(task)}).parse(await request("workspace.call",{action:"list"})).items;
}
export async function loadApprovals() {
  return z.object({items:z.array(approval)}).parse(await request("approval.call",{action:"list"})).items;
}
export async function submitTask(input:Mutation) {
  await request("workspace.call",{...input,idempotencyKey:crypto.randomUUID()});
}
async function loadPersonal() {
  const teams=await request("workspace.call",{action:"teams"}).then(value=>
    z.object({items:z.array(team)}).parse(value).items).catch(()=>[]);
  return {teams,tasks:await loadTasks()};
}

// Clear old items before every request and ignore responses after navigation.
function usePage<T>(load:()=>Promise<T>) {
  const [data,setData]=useState<T>();
  const [error,setError]=useState("");
  const serial=useRef(0);
  const writing=useRef(false);
  const refresh=useCallback(async (mutation?:Mutation)=>{
    if(writing.current) return;
    const id=++serial.current;
    setData(undefined);
    setError("");
    try {
      if(mutation) {
        writing.current=true;
        await submitTask(mutation);
      }
      const value=await load();
      if(id===serial.current) setData(value);
    } catch(e) {
      if(id!==serial.current) return;
      const code=e instanceof Error?e.message:"";
      setError(!mutation ? "Access could not be verified. Refresh to try again."
        : code==="VERSION_CONFLICT" ? "This task changed. Refresh to review the latest version."
        : code==="INVALID_INPUT" ? "Check the task details and try again after refreshing."
        : "The change could not be confirmed. Refresh before trying again.");
    } finally { writing.current=false; }
  },[load]);
  useEffect(()=>{ void refresh(); return ()=>{ serial.current++; }; },[refresh]);
  return {data,refresh,notice:error ? <p role="alert">{error}</p> :
    !data ? <p role="status">Loading…</p> : null};
}

const listStyle={display:"grid",gap:"var(--inset)",padding:0,listStyle:"none",margin:0} as const;
const rowStyle={display:"grid",gap:"var(--gap)",paddingBlockStart:"var(--inset)",
  borderTop:"1px solid var(--ds-border, #dcdfe4)"} as const;

export function TaskList({tasks,teams,onSave}:{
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
        <strong>{item.title}</strong><span className="docket-scope">{active?"Open":"Done"}</span>
        {item.dueDate && <span>Due {item.dueDate}</span>}
        <span>{item.trackedMinutes} min tracked</span>
      </div>
      <div className="docket-fields">
        <button type="button" onClick={()=>command(active?"complete":"reopen")}>{active?"Mark done":"Reopen"}</button>
        {(active || item.timer) && <button type="button" onClick={()=>command(item.timer?"timer.stop":"timer.start")}>
          {item.timer?"Stop timer":"Start timer"}</button>}
        <span>{item.access.mode==="none"?"AI access off":item.access.mode==="agents"?"Selected agents":
          "AI access · "+item.access.teamIds.map(id=>teams.find(t=>t.teamId===id)?.name ?? id).join(", ")}</span>
        {item.access.mode!=="none" && <button type="button" onClick={()=>
          onSave({action:"setAccess",expectedVersion,input:{taskId,mode:"none"}})}>Revoke AI access</button>}
      </div>
      <details>
        <summary>Edit task and access</summary>
        <form className="docket-fields" onSubmit={e=>{
          e.preventDefault();
          const values=new FormData(e.currentTarget);
          command("update",{patch:{title:String(values.get("title")).trim(),dueDate:values.get("dueDate")||null}});
        }}>
          <label>Task title<input required maxLength={255} name="title" defaultValue={item.title}/></label>
          <label>Due date<input type="date" name="dueDate" defaultValue={item.dueDate ?? ""}/></label>
          <button type="submit">Save changes</button>
        </form>
        <div className="docket-fields">{teams.map(t=>
          <Confirmation key={t.teamId} title="Replace task access?" trigger={"Share with "+(t.name ?? t.teamId)}
            confirm="Share task" onConfirm={()=>onSave({action:"setAccess",expectedVersion,
              input:{taskId,mode:"teams",teamIds:[t.teamId]}})}>
            <p>Only {t.name ?? t.teamId} will have AI access to {item.title}. Notes and attachments stay private.</p>
          </Confirmation>)}</div>
      </details>
    </li>;
  })}</ul>;
}

export function MyTasks() {
  const {data,refresh,notice}=usePage(loadPersonal);
  const [filter,setFilter] = useState("all");
  const visible = data?.tasks.filter(task => filter === "all" || task.status === filter) ?? [];
  return <>
    <header><h2>My Tasks</h2><button type="button" onClick={()=>void refresh()}>Refresh tasks</button></header>
    {notice}
    {data && <>
      <form className="docket-fields" onSubmit={e=>{
        e.preventDefault();
        const text=String(new FormData(e.currentTarget).get("text")).trim();
        if(text) void refresh({action:"quickAdd",input:{text}});
      }}>
        <input aria-label="New task" placeholder="Add a personal task" name="text" required maxLength={255}/>
        <button className="docket-primary" type="submit">Quick add</button>
      </form>
      <div className="docket-fields">
        <label htmlFor="task-status">Filter tasks</label>
        <select id="task-status" value={filter} onChange={event=>setFilter(event.currentTarget.value)}>
          <option value="all">All tasks</option><option value="open">Open</option><option value="done">Done</option>
        </select>
        <span className="docket-scope" role="status">{visible.length} of {data.tasks.length}</span>
      </div>
      {!visible.length && filter !== "all"
        ? <p role="status">No tasks match this filter.</p>
        : <TaskList tasks={visible} teams={data.teams} onSave={refresh}/>}
      <WeeklyAssignments/>
    </>}
  </>;
}

const show=(v:unknown)=>v==null?"—":typeof v==="string"?v:JSON.stringify(v);
const approvalModes={single:"Single",all:"All",any:"Any one",sequential:"In order"};
export function ApprovalList({items}:{items:Approval[]}) {
  if(!items.length) return <StatusNote title="No approvals to show">Only requests you can access appear here.</StatusNote>;
  return <ul style={listStyle}>{items.map(item=>{
    return <li key={item.id} style={rowStyle}>
      <div className="docket-fields">
        <strong>{item.target.issueKey ?? item.target.projectId} · {item.action.replaceAll("_"," ")}</strong>
        <span className="docket-scope">{item.status.replaceAll("_"," ")}</span>
        <span>{item.risk} risk</span>
      </div>
      <p>{item.reason}</p>
      {item.status==="pending" && <ul aria-label="Approval requirements" style={listStyle}>
        {item.requirements.map(rule=><li key={rule.id} className="docket-fields">
          <strong>{rule.id==="default" ? "Requester confirmation" : approvalModes[rule.mode]+" · "+rule.id}</strong>
          {rule.satisfied && <span className="docket-scope">Satisfied</span>}
          {rule.approvedBy.length>0 && <span>Approved by {rule.approvedBy.join(", ")}</span>}
          {!rule.satisfied && rule.awaiting.length>0 && <span>Waiting on {rule.awaiting.join(", ")}</span>}
        </li>)}
      </ul>}
      <p>Expires {new Date(item.expiresAt).toLocaleString("en")}</p>
      <details><summary>Review changes</summary>
        {item.diff.map((d,i)=><p key={i}><strong>{d.field}</strong> {show(d.before)} → {show(d.after)}</p>)}
      </details>
    </li>;
  })}</ul>;
}
export function ApprovalInbox() {
  const {data,refresh,notice}=usePage(loadApprovals);
  return <>
    <header><h2>Approval Inbox</h2><button type="button" onClick={()=>void refresh()}>Refresh approvals</button></header>
    <p>Read only. Decisions and Jira changes are disabled.</p>
    {notice}
    {data && <ApprovalList items={data}/>}
  </>;
}
