import React,{useCallback,useEffect,useRef,useState} from "react";
import {z} from "zod";
import {StatusNote} from "../components/Workspace";
import {FollowUp,ProjectRules} from "./ProjectReviewControls";

const request=z.object({id:z.string(),kind:z.string(),deliverable:z.string(),responderIds:z.array(z.string()),
  issueKey:z.string().optional(),due:z.object({date:z.string(),kind:z.literal("explicit")}).nullish(),
  state:z.string(),reasons:z.array(z.string()).optional(),replyLinked:z.boolean(),
  evidence:z.array(z.object({quote:z.string(),authorId:z.string().optional(),createdAt:z.string().optional()})).optional()});
const check=z.object({label:z.string().optional(),phase:z.string().nullable().optional(),
  jiraStatus:z.object({name:z.string()}).optional(),sections:z.record(z.string(),z.array(request)).nullable().optional()});
const settings=z.object({enabled:z.boolean(),paused:z.boolean(),version:z.number(),mode:z.string(),canEdit:z.boolean(),
  policyVersion:z.number().int().positive().optional()});
const activity=z.object({items:z.array(z.object({change:z.string(),requestId:z.string(),at:z.string(),
  from:z.string(),to:z.string(),policyVersion:z.string()}))});
const waiting=z.array(z.object({accountId:z.string().optional(),requests:z.array(request)}));
const messages:Record<string,string>={STOPPED:"Execution is stopped.",BUDGET_HELD:"Waiting for a model budget or authorization.",
  DISABLED:"Project analysis is off.",VERSION_CONFLICT:"Settings changed. Refresh before trying again."};

export async function hostCall(route:string,payload:Record<string,unknown>) {
  const {invoke}=await import("@forge/bridge");
  const raw=await invoke<unknown>(route,payload);
  const value=raw && typeof raw==="object" && "body" in raw?raw.body:raw;
  const result=z.discriminatedUnion("ok",[
    z.object({ok:z.literal(true),data:z.unknown()}),
    z.object({ok:z.literal(false),code:z.string().optional()})
  ]).parse(value);
  if(!result.ok) throw Error(result.code ?? "NOT_AVAILABLE");
  return result.data;
}

function useProject<T>(schema:z.ZodType<T>,action:string,key?:string,tab?:string) {
  const [data,setData]=useState<T>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(true);
  const [notice,setNotice]=useState("");
  const ticket=useRef(0);
  const run=useCallback(async (mutation?:Record<string,unknown>)=>{
    const current=++ticket.current;
    setData(undefined);setError("");setBusy(true);setNotice("");
    try {
      if(mutation) await hostCall("project.call",mutation);
      const result=schema.parse(await hostCall("project.call",{action,...(key?{issueKey:key}:{}),
        ...(tab?{tab,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}:{})}));
      if(ticket.current===current) {
        setData(result);
        if(mutation?.action==="background.set") setNotice(mutation.enabled?"Background access granted.":"Background access withdrawn.");
      }
    } catch(e) {
      if(current===ticket.current) setError(e instanceof Error && Object.hasOwn(messages,e.message)?
        messages[e.message]!:"No current result is available. Check configuration and access.");
    } finally {if(current===ticket.current) setBusy(false);}
  },[schema,action,key,tab]);
  useEffect(()=>{void run();return ()=>{ticket.current++;};},[run]);
  return {data,busy,run,feedback:<>{busy && <p role="status">{key?"Checking issue access…":"Checking access…"}</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</>};
}

export function Requests({rows,mine=false}:{rows:z.infer<typeof request>[];mine?:boolean}) {
  return <ul className="docket-list">{rows.map(r=><li key={r.id}>
    <strong>{r.issueKey && r.issueKey+" · "}{r.deliverable}</strong>
    {r.due && <p>Due <time dateTime={r.due.date}>{r.due.date}</time></p>}
    <div className="request-meta">
      <span className="docket-scope">{r.state.replaceAll("_"," ")}</span>
      <span>{r.kind}</span><span>{r.replyLinked?"Reply linked":"No linked reply"}</span>
    </div>
    {r.kind==="approval" && r.state==="needs_review" && r.reasons?.includes("approval_withdrawn") &&
      <p>Approval withdrawn. Request a new review before proceeding.</p>}
    <p>Responders · {r.responderIds.join(", ") || "Unconfirmed"}</p>
    {!!r.evidence?.length && <details><summary>Evidence ({r.evidence.length})</summary>
      {r.evidence.map((e,i)=><blockquote key={i}>{e.quote}
        {e.authorId && <footer>{e.authorId} {e.createdAt && <time dateTime={e.createdAt}>{e.createdAt}</time>}</footer>}
      </blockquote>)}
    </details>}
    {mine && r.state==="waiting" && r.responderIds.length===1 && <FollowUp requestId={r.id} call={hostCall}/>}
  </li>)}</ul>;
}

export function IssueResult({issueKey}:{issueKey:string}) {
  const {data,busy,run,feedback}=useProject(check,"completionCheck",issueKey);
  return <>{feedback}
    {data && <div className="check-summary">
      {data.jiraStatus && <div><span>Jira status</span><strong>{data.jiraStatus.name}</strong></div>}
      {data.label && <div><span>Docket assessment</span><strong>{data.label}</strong></div>}
    </div>}
    {data?.sections?<Requests rows={Object.values(data.sections).flat()}/>:data && <p>{data.phase ?? "No current assessment"}</p>}
    <button className="docket-primary" disabled={busy} onClick={()=>void run({action:"analysis.analyzeNow",issueKey})}>Analyze now</button>
  </>;
}

export function ProjectSettings() {
  const {data,busy,run,feedback}=useProject(settings,"settings.view");
  return <>{feedback}{data?.canEdit && <section>
    <h3>Project analysis</h3>
    <p>{!data.enabled?"Off":data.paused?"Paused":"Enabled"} · {data.mode}</p>
    <div className="docket-tools">
      <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,enabled:!data.enabled})}>
        {data.enabled?"Disable analysis":"Enable analysis"}</button>
      {data.enabled && <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,paused:!data.paused})}>
        {data.paused?"Resume analysis":"Pause analysis"}</button>}
      <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,mode:data.mode==="manual"?"automatic":"manual"})}>
        {data.mode==="manual"?"Use automatic mode":"Use manual mode"}</button>
    </div>
    <h3>Background access</h3>
    <p>Allow Docket to read shared issue content under your account for this project. Reauthorize after a stop or policy change.</p>
    <div className="docket-tools">
      <button disabled={!data.enabled || data.paused} onClick={()=>void run({action:"background.set",enabled:true})}>Allow background reads</button>
      <button onClick={()=>void run({action:"background.set",enabled:false})}>Withdraw access</button>
    </div>
    {data.policyVersion && <ProjectRules key={data.policyVersion} version={data.policyVersion} call={hostCall} refresh={()=>void run()}/>}
  </section>}
    {!busy && <button onClick={()=>void run()}>Refresh settings</button>}</>;
}

export function WaitingOn() {
  const [tab,select]=useState("others");
  const {data,busy,run,feedback}=useProject(waiting,"waitingOn",undefined,tab);
  return <><h2>Waiting On</h2><div className="docket-tools">
    {["others","me","team"].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t==="others"?"Waiting on others":t==="me"?"Needs my reply":"Team requests"}</button>)}
    <button disabled={busy} onClick={()=>void run()}>Refresh requests</button></div>
    {feedback}{data && (data.length?data.map(group=><section key={tab+group.accountId}>
      {group.accountId && <h3>{tab==="me"?"Requested by":"Waiting on"} {group.accountId}</h3>}
      <Requests rows={group.requests} mine={tab==="others"}/>
    </section>):<StatusNote title="No visible requests">Check another tab or refresh after analysis.</StatusNote>)}</>;
}
export function Activity() {
  const {data,busy,run,feedback}=useProject(activity,"activity");
  return <><h2>Agent Activity</h2>{feedback}
    {data?.items.length===0 && <p>No visible activity.</p>}
    <ul className="docket-list">{data?.items.map((event,i)=><li key={i}>
      <strong>{event.change.replaceAll("_"," ")}</strong> · {event.requestId}
      <p>{event.from.replaceAll("_"," ")} → {event.to.replaceAll("_"," ")}</p>
      <p><time dateTime={event.at}>{event.at}</time> · Rule {event.policyVersion}</p>
    </li>)}</ul>
    <button disabled={busy} onClick={()=>void run()}>Refresh activity</button></>;
}

const review=z.object({requests:z.array(request),reports:z.array(z.object({id:z.string(),at:z.string()}))});
export function ReviewItems({reports}:{reports:boolean}) {
  const {data,busy,run,feedback}=useProject(review,"needsReview");
  return <><h2>{reports?"Reports":"Risks"}</h2>{feedback}
    {data && (reports ? <ul>{data.reports.map(r=><li key={r.id}>Open report · {r.at}</li>)}</ul> :
      <Requests rows={data.requests}/>)}
    {data && !(reports?data.reports:data.requests).length && <p>No visible items.</p>}
    <button disabled={busy} onClick={()=>void run()}>Refresh</button></>;
}
