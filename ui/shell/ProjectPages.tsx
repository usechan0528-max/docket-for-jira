import { hostResult } from "./hostResult";
import React,{useCallback,useEffect,useRef,useState} from "react";
import {z} from "zod";
import {StatusNote} from "../components/Workspace";

const request=z.object({id:z.string(),kind:z.string(),deliverable:z.string(),responderIds:z.array(z.string()),
  state:z.string(),replyLinked:z.boolean(),evidence:z.array(z.object({quote:z.string()})).optional()});
const check=z.object({trial:z.boolean().optional(),label:z.string().optional(),phase:z.string().nullable().optional(),
  jiraStatus:z.object({name:z.string()}).optional(),sections:z.record(z.string(),z.array(request)).nullable().optional()});
const settings=z.object({enabled:z.boolean(),paused:z.boolean(),version:z.number(),mode:z.string(),canEdit:z.boolean()});
const activity=z.object({items:z.array(z.object({change:z.string(),requestId:z.string().optional(),at:z.string().optional()}))});
const waiting=z.array(z.object({requests:z.array(request)}));
const messages:Record<string,string>={STOPPED:"Execution is stopped.",BUDGET_HELD:"Waiting for a model budget or authorization.",
  DISABLED:"Project analysis is off.",VERSION_CONFLICT:"Settings changed. Refresh before trying again."};

export async function hostCall(route:string,payload:Record<string,unknown>) {
  const {invoke}=await import("@forge/bridge");
  const raw=await invoke<unknown>(route,payload);
  const value=raw && typeof raw==="object" && "body" in raw?raw.body:raw;
  const result=hostResult.parse(value);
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
      const result=schema.parse(await hostCall("project.call",{action,...(key?{issueKey:key}:{}),...(tab?{tab}:{})}));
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

function Requests({rows}:{rows:z.infer<typeof request>[]}) {
  return <ul className="docket-list">{rows.map(r=><li key={r.id}>
    <strong>{r.deliverable}</strong>
    <div className="request-meta">
      <span className="docket-scope">{r.state.replaceAll("_"," ")}</span>
      <span>{r.kind}</span><span>{r.replyLinked?"Reply linked":"No linked reply"}</span>
    </div>
    <p>Responders · {r.responderIds.join(", ") || "Unconfirmed"}</p>
    {!!r.evidence?.length && <details><summary>Evidence ({r.evidence.length})</summary>
      {r.evidence.map((e,i)=><blockquote key={i}>{e.quote}</blockquote>)}
    </details>}
  </li>)}</ul>;
}

const trialResult=z.object({completed:z.literal(false),approvalEvidence:z.literal(false),
  missing:z.enum(["acceptance_evidence","delivery_evidence","request_details"]),
  input:z.number().int().positive(),output:z.number().int().positive()});

function TrialCheck(){
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  async function verify(){
    setBusy(true);
    setMessage("");
    try {
      const r=trialResult.parse(await hostCall("project.call",{action:"openai.verify"}));
      setMessage(`Completion and approval unconfirmed. Missing: ${r.missing.replaceAll("_"," ")}. GPT-6.2 Sol · ${r.input} input / ${r.output} output tokens.`);
    } catch {
      setMessage("Check unavailable. Verify issue access, API billing and the trial limit.");
    } finally {setBusy(false);}
  }
  return <section aria-label="OpenAI development check">
    <p>Send only the test title and status to OpenAI GPT-6.2 Sol. No Jira changes.</p>
    <button disabled={busy} onClick={()=>void verify()}>Check with OpenAI</button>
    <p role="status">{busy?"Checking with OpenAI…":message}</p>
  </section>;
}

export function IssueResult({issueKey}:{issueKey:string}) {
  const {data,busy,run,feedback}=useProject(check,"completionCheck",issueKey);
  return <>{feedback}
    {data && <div className="check-summary">
      {data.jiraStatus && <div><span>Jira status</span><strong>{data.jiraStatus.name}</strong></div>}
      <div><span>Docket assessment</span><strong>{data.label ?? data.phase ?? "No current assessment"}</strong></div>
    </div>}
    {data?.sections && <Requests rows={Object.values(data.sections).flat()}/>}
    <button className="docket-primary" disabled={busy} onClick={()=>void run({action:"analysis.analyzeNow",issueKey})}>Analyze now</button>
    {data?.trial && <TrialCheck key={issueKey}/>}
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
  </section>}
    {!busy && <button onClick={()=>void run()}>Refresh settings</button>}</>;
}

export function WaitingOn() {
  const [tab,select]=useState("others");
  const {data,busy,run,feedback}=useProject(waiting,"waitingOn",undefined,tab);
  const rows=data?.flatMap(group=>group.requests);
  return <><h2>Waiting On</h2><div className="docket-tools">
    {["others","me","team"].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t==="others"?"Waiting on others":t==="me"?"Needs my reply":"Team requests"}</button>)}
    <button disabled={busy} onClick={()=>void run()}>Refresh requests</button></div>
    {feedback}{rows && (rows.length?<Requests rows={rows}/>:<StatusNote title="No visible requests">Check another tab or refresh after analysis.</StatusNote>)}</>;
}
export function Activity() {
  const {data,busy,run,feedback}=useProject(activity,"activity");
  return <><h2>Agent Activity</h2>{feedback}
    {data?.items.length===0 && <p>No visible activity.</p>}
    <ul className="docket-list">{data?.items.map((event,i)=><li key={i}>{event.change} · {event.requestId} {event.at}</li>)}</ul>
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
