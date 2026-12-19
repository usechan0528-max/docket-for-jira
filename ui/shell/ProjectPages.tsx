import { BusySpinner, LoadingSkeleton, type ProjectLayout } from "../components/Skeleton";
import { hostResult } from "./hostResult";
import React,{useCallback,useEffect,useRef,useState} from "react";
import {z} from "zod";
import {StatusNote} from "../components/Workspace";
import {FollowUp,ProjectRules} from "./ProjectReviewControls";

const request=z.object({id:z.string(),kind:z.string(),deliverable:z.string(),responderIds:z.array(z.string()),
  issueKey:z.string().optional(),due:z.object({date:z.string(),kind:z.literal("explicit")}).nullish(),
  bucket:z.enum(["overdue","today","future","none"]).optional(),assumedUtc:z.boolean().optional(),
  state:z.string(),reasons:z.array(z.string()).optional(),replyLinked:z.boolean(),
  evidence:z.array(z.object({quote:z.string(),authorId:z.string().optional(),createdAt:z.string().optional()})).optional()});
const check=z.object({trial:z.boolean().optional(),label:z.string().optional(),phase:z.string().nullable().optional(),
  jiraStatus:z.object({name:z.string()}).optional(),sections:z.record(z.string(),z.array(request)).nullable().optional()});
const settings=z.object({roles:z.array(z.string()).optional(),enabled:z.boolean(),paused:z.boolean(),version:z.number(),mode:z.string(),canEdit:z.boolean(),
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
  const result=hostResult.parse(value);
  if(!result.ok) throw Error(result.code ?? "NOT_AVAILABLE");
  return result.data;
}

function useProject<T>(schema:z.ZodType<T>,action:string,layout:ProjectLayout,key?:string,tab?:string) {
  const [data,setData]=useState<T>();
  const [error,setError]=useState("");
  const [phase,setPhase]=useState<"loading" | "analysis" | "idle">("loading");
  const busy = phase !== "idle";
  const analyzing = phase === "analysis";
  const [notice,setNotice]=useState("");
  const ticket=useRef(0);
  const run=useCallback(async (mutation?:Record<string,unknown>)=>{
    const current=++ticket.current;
    setData(undefined);setError("");setNotice("");
    setPhase(mutation?.action === "analysis.analyzeNow" ? "analysis" : "loading");
    try {
      if(mutation) {
        await hostCall("project.call",mutation);
        if(current!==ticket.current) return;
        setPhase("loading");
      }
      const result=schema.parse(await hostCall("project.call",{action,...(key?{issueKey:key}:{}),
        ...(tab?{tab,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}:{})}));
      if(ticket.current===current) {
        setData(result);
        if(mutation?.action==="background.set") setNotice(mutation.enabled?"Background access granted.":"Background access withdrawn.");
      }
    } catch(e) {
      if(current===ticket.current) setError(e instanceof Error && Object.hasOwn(messages,e.message)?
        messages[e.message]!:"No current result is available. Check configuration and access.");
    } finally {if(current===ticket.current) setPhase("idle");}
  },[schema,action,key,tab]);
  useEffect(()=>{void run();return ()=>{ticket.current++;};},[run]);
  return {data,busy,run,analyzing,feedback:<>{busy && (analyzing
    ? <p role="status">Requesting issue analysis…</p>
    : <LoadingSkeleton layout={layout}>{key?"Checking issue access…":"Checking access…"}</LoadingSkeleton>)}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</>};
}

export function Requests({rows,mine=false}:{rows:z.infer<typeof request>[];mine?:boolean}) {
  return <ul className="docket-list">{rows.map(r=><li key={r.id}>
    <strong>{r.issueKey && r.issueKey+" · "}{r.deliverable}</strong>
    {r.due && <p>{r.bucket==="overdue"?"Overdue · ":r.bucket==="today"?"Due today · ":"Due "}
      <time dateTime={r.due.date}>{r.due.date}</time>{r.assumedUtc && " (UTC)"}</p>}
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
    <button disabled={busy} onClick={()=>void verify()}>{busy && <BusySpinner />}Check with OpenAI</button>
    <p role="status">{busy?"Checking with OpenAI…":message}</p>
  </section>;
}

export function IssueResult({issueKey}:{issueKey:string}) {
  const {data,busy,run,feedback,analyzing}=useProject(check,"completionCheck","issue",issueKey);
  const rows = Object.values(data?.sections ?? {}).flat();
  return <>{feedback}
    {data && <div className="check-summary">
      {data.jiraStatus && <div><span>Jira status</span><strong>{data.jiraStatus.name}</strong></div>}
      <div><span>Docket assessment</span><strong>{data.label ?? data.phase ?? "No current assessment"}</strong></div>
    </div>}
    {rows.length > 0 && <Requests rows={rows}/>}
    <button className="docket-primary" disabled={busy} onClick={()=>void run({action:"analysis.analyzeNow",issueKey})}>{analyzing && <BusySpinner />}Analyze now</button>
    {data?.trial && <TrialCheck key={issueKey}/>}
  </>;
}

const usageSchema=z.object({used:z.number(),phases:z.array(z.string()),calls:z.array(z.object({
  role:z.string(),ok:z.boolean(),input:z.number(),output:z.number()
}))});

function SolVerification({roles}:{roles:string[]}){
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState("");
  const [report,setReport]=useState<z.infer<typeof usageSchema>>();
  const [results,setResults]=useState<Record<string,string>>({});
  const live=useRef(true);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  async function run(agents:boolean,usageOnly=false){
    if(busy)return;
    setBusy(true);
    try{
      if(agents){
        const done={...results};
        for(const role of roles){
          if(!live.current)return;
          if(done[role])continue;
          setStatus("Checking "+role+"…");
          const output=z.object({role:z.literal(role),conclusion:z.string()}).parse(
            await hostCall("project.call",{action:"sol.role",role}));
          done[role]=output.conclusion;
          setResults({...done});
        }
      }
      setStatus("Checking access…");
      const usage=usageSchema.parse(await hostCall("project.call",{action:agents||usageOnly?"sol.usage":"sol.sync"}));
      setReport(usage);
      setStatus(agents?"Role checks complete.":usageOnly?"Usage refreshed.":"Project sync complete.");
    }catch{setStatus("Check stopped. Verify background access and trial limits.");}
    finally{setBusy(false);}
  }
  const calls=report?.calls.filter(c=>c.ok)??[];
  return <section aria-label="Sol verification">
    <h3>GPT-6.2 Sol · Development</h3>
    <p>DEMO-1 title and status only. Role checks use a synthetic exercise. No Jira writes.</p>
    <div className="docket-tools">
      <button disabled={busy} onClick={()=>void run(false,true)}>Check usage</button>
      <button disabled={busy} onClick={()=>void run(false)}>Sync project now</button>
      <button disabled={busy || Object.keys(results).length===roles.length} onClick={()=>void run(true)}>Check all roles</button>
    </div>
    <p role="status">{status}</p>
    {report && <p>Issue processing · {report.phases.join(", ")||"Pending"} · Project calls {calls.filter(c=>c.role==="Project").length} · Attempts {report.used}/20 · Input {calls.reduce((n,c)=>n+c.input,0)} · Output {calls.reduce((n,c)=>n+c.output,0)}</p>}
    <p>Validated roles · {Object.keys(results).length}/{roles.length}</p>
    {Object.entries(results).map(([role,conclusion])=><details key={role}><summary>{role}</summary><p>{conclusion}</p></details>)}
  </section>;
}

export function ProjectSettings() {
  const {data,busy,run,feedback}=useProject(settings,"settings.view","settings");
  return <>{feedback}{data?.canEdit && <section className="docket-fade">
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
    {data.roles && data.enabled && !data.paused && data.mode==="automatic" && <SolVerification roles={data.roles}/>}
  </section>}
    {!busy && <button className="docket-fade" onClick={()=>void run()}>Refresh settings</button>}</>;
}

export function WaitingOn() {
  const [tab,select]=useState("others");
  const {data,busy,run,feedback}=useProject(waiting,"waitingOn","waitingOn",undefined,tab);
  return <><h2>Waiting On</h2><div className="docket-tools">
    {["others","me","team"].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t==="others"?"Waiting on others":t==="me"?"Needs my reply":"Team requests"}</button>)}
    <button disabled={busy} onClick={()=>void run()}>Refresh requests</button></div>
    {feedback}{data && <div className="docket-reveal">{data.length?data.map(group=><section key={tab+group.accountId}>
      {group.accountId && <h3>{tab==="me"?"Requested by":"Waiting on"} {group.accountId}</h3>}
      <Requests rows={group.requests} mine={tab==="others"}/>
    </section>):<StatusNote title="No visible requests">Check another tab or refresh after analysis.</StatusNote>}</div>}</>;
}
export function Activity() {
  const {data,busy,run,feedback}=useProject(activity,"activity","activity");
  return <><h2>Agent Activity</h2>{feedback}
    {data && <div className="docket-reveal">{data.items.length===0 && <p>No visible activity.</p>}
    <ul className="docket-list">{data.items.map((event,i)=><li key={i}>
      <strong>{event.change.replaceAll("_"," ")}</strong> · {event.requestId}
      <p>{event.from.replaceAll("_"," ")} → {event.to.replaceAll("_"," ")}</p>
      <p><time dateTime={event.at}>{event.at}</time> · Rule {event.policyVersion}</p>
    </li>)}</ul></div>}
    <button disabled={busy} onClick={()=>void run()}>Refresh activity</button></>;
}

const review=z.object({requests:z.array(request),reports:z.array(z.object({id:z.string(),at:z.string()}))});
export function ReviewItems({reports}:{reports:boolean}) {
  const {data,busy,run,feedback}=useProject(review,"needsReview",reports?"reports":"risks");
  return <><h2>{reports?"Reports":"Risks"}</h2>{feedback}
    {data && <div className="docket-reveal">{reports ? <ul>{data.reports.map(r=><li key={r.id}>Open report · {r.at}</li>)}</ul> :
      <Requests rows={data.requests}/>}
    {!(reports?data.reports:data.requests).length && <p>No visible items.</p>}</div>}
    <button disabled={busy} onClick={()=>void run()}>Refresh</button></>;
}
