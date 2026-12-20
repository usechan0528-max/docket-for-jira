import { boundedRead, RevokeAccess, useVisibleRead, REVALIDATE_MS } from "./access";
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
  names:z.record(z.string(),z.string()).optional(),
  evidence:z.array(z.object({quote:z.string(),authorId:z.string().optional(),createdAt:z.string().optional(),
    relation:z.string().optional(),sourceId:z.string().optional()})).optional()});
const check=z.object({providers:z.array(z.enum(["openai","claude"])).optional(),trial:z.boolean().optional(),label:z.string().optional(),model:z.string().optional(),issueKey:z.string().optional(),phase:z.string().nullable().optional(),
  jiraStatus:z.object({name:z.string()}).optional(),sections:z.record(z.string(),z.array(request)).nullable().optional()});
const counts=z.object({pending:z.number(),current:z.number(),stale:z.number(),held:z.number(),failed:z.number(),excluded:z.number()});
const status=z.object({state:z.string(),reasons:z.array(z.string()),discovering:z.boolean().optional(),counts:counts.optional(),
  targetTotal:z.number().optional(),complete:z.boolean().optional(),lastCheckedAt:z.string().nullable().optional(),
  checkFailedAt:z.string().nullable().optional()});
const settings=z.object({roles:z.array(z.string()).optional(),enabled:z.boolean(),paused:z.boolean(),version:z.number(),mode:z.string(),canEdit:z.boolean(),
  policyVersion:z.number().int().positive().optional(),excludedLabels:z.array(z.string()).optional(),
  dailyLimit:z.number().nullable().optional(),reviewers:z.array(z.string()).nullable().optional(),generation:z.number().optional(),status:status.optional(),
  reviewProject:z.string().optional(),judging:z.boolean().optional(),testControls:z.boolean().optional()});
const inventory=z.object({items:z.array(z.object({issueId:z.string(),issueKey:z.string(),phase:z.string(),statusCategory:z.string()})),
  total:z.number(),next:z.string().nullable(),discovering:z.boolean(),parked:z.number()});
const activityRow=z.object({id:z.string().optional(),issueId:z.string().optional(),issueKey:z.string().optional(),deliverable:z.string().optional(),change:z.string(),requestId:z.string(),at:z.string(),
  from:z.string(),to:z.string(),policyVersion:z.string(),resultVersion:z.number().int().positive().optional(),
  actor:z.string().optional(),reason:z.string().optional()});
const activity=z.object({items:z.array(activityRow),nextCursor:z.string().nullable().optional(),
  emptyState:z.string().nullable().optional(),canClearFilters:z.boolean().optional()});
const waiting=z.array(z.object({accountId:z.string().optional(),displayName:z.string().optional(),requests:z.array(request)}));
const messages:Record<string,string>={STOPPED:"Execution is stopped.",BUDGET_HELD:"Waiting for a model budget or authorization.",
  DISABLED:"Project analysis is off.",VERSION_CONFLICT:"Settings changed. Refresh before trying again.",
  CONFIRMATION_REQUIRED:"Choose a model to analyze this issue.",TIMED_OUT:"Docket took too long to respond. Try again."};
const ANALYSIS_FAILED="The analysis did not finish, so nothing changed. Try again or choose the other model.";

export async function hostCall(route:string,payload:Record<string,unknown>) {
  const {invoke}=await import("@forge/bridge");
  const raw=await invoke<unknown>(route,payload);
  const value=raw && typeof raw==="object" && "body" in raw?raw.body:raw;
  const result=hostResult.parse(value);
  if(!result.ok) throw Error(result.code ?? "NOT_AVAILABLE");
  return result.data;
}

/** Open views re-check access on focus and on this interval, so revoked content does not linger. */
export { REVALIDATE_MS };
const UNAVAILABLE="No current result is available. Check configuration and access.";

function useProject<T>(schema:z.ZodType<T>,action:string,layout:ProjectLayout,key?:string,tab?:string,zone="local",extra?:Record<string,unknown>) {
  const [data,setData]=useState<T>();
  const [error,setError]=useState("");
  const [phase,setPhase]=useState<"loading" | "analysis" | "idle">("loading");
  const busy = phase !== "idle";
  const analyzing = phase === "analysis";
  const [notice,setNotice]=useState("");
  const ticket=useRef(0);
  const revoke=React.useContext(RevokeAccess);
  const idle=useRef(false);
  idle.current=phase==="idle";
  const query=useCallback(()=>({action,...(key?{issueKey:key}:{}),...(extra ?? {}),
    ...(tab?{tab}:{}),...((tab||action==="needsReview") && zone!=="utc"?{timeZone:zone==="local"?Intl.DateTimeFormat().resolvedOptions().timeZone:zone}:{})}),
    [action,key,tab,zone,extra]);
  const run=useCallback(async (mutation?:Record<string,unknown>)=>{
    const current=++ticket.current;
    const analysis=mutation?.action === "analysis.analyzeNow";
    // Keep the result and the model choices on screen while an analysis runs, and if it fails.
    if(!analysis) setData(undefined);
    setError("");setNotice("");
    setPhase(analysis ? "analysis" : "loading");
    try {
      if(mutation) {
        await hostCall("project.call",mutation);
        if(current!==ticket.current) return;
        setPhase("loading");
      }
      const result=schema.parse(await boundedRead(hostCall("project.call",query())));
      if(ticket.current===current) {
        setData(result);
        if(mutation?.action==="background.set") setNotice(mutation.enabled?"Background access granted.":"Background access withdrawn.");
      }
    } catch(e) {
      const code=e instanceof Error?e.message:"";
      // A slow answer is not a refusal: say so instead of the access error.
      if(current===ticket.current && key && !mutation && code!=="TIMED_OUT") return revoke();
      if(current===ticket.current) setError(Object.hasOwn(messages,code)?messages[code]!:analysis?ANALYSIS_FAILED:UNAVAILABLE);
    } finally {if(current===ticket.current) setPhase("idle");}
  },[schema,query,revoke,key]);
  useEffect(()=>{void run();return ()=>{ticket.current++;};},[run]);
  // Quiet re-check: replace the content on success, remove it as soon as the host refuses.
  const revalidate=useCallback(async ()=>{
    if(!idle.current) return;
    const current=++ticket.current;
    try {
      const result=schema.parse(await boundedRead(hostCall("project.call",query())));
      if(current===ticket.current && idle.current) setData(result);
    } catch {
      if(current===ticket.current && idle.current) {if(key) return revoke();setData(undefined);setNotice("");setError(UNAVAILABLE);}
    }
  },[schema,query,revoke,key]);
  useVisibleRead(revalidate);
  return {data,busy,run,analyzing,feedback:<>{busy && (analyzing
    ? <p role="status">Requesting issue analysis…</p>
    : <LoadingSkeleton layout={layout}>{key?"Checking issue access…":"Checking access…"}</LoadingSkeleton>)}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</>};
}

/** Plain wording for the reasons a request is not fulfilled. Unknown codes fall back to their words. */
const REQUEST_REASONS:Record<string,string>={responder_unknown:"No responder could be identified",role_unresolved:"The role has no confirmed person",
  shared_assignment:"Asked of several people",acknowledged:"Reply acknowledges the request but does not complete it",
  promised:"Reply promises it later",conditional:"Reply depends on a condition",rejected:"Reply declines the request",
  version_mismatch:"Reply does not confirm the requested version",missing_reference:"Reply does not include the requested item",
  third_party_claim:"Reported by someone other than the responder",approval_withdrawn:"Approval was withdrawn",
  conflicting_evidence:"Replies contradict each other",reapproved:"Approved again after a withdrawal",
  decision_conflict:"A reviewer decision no longer matches the evidence",reviewer_restored:"A reviewer set this back to waiting"};
export const reasonText=(reason:string)=>REQUEST_REASONS[reason] ?? reason.replaceAll("_"," ");
type Named={names?:Record<string,string>|undefined};
/** The name Jira showed this reader, else the account id. */
export const person=(r:Named,id:string)=>r.names?.[id] ?? id;
const MODELS:Record<string,string>={"gpt-6.2-sol":"OpenAI GPT-6.2 Sol","claude-opus-5-5":"Claude Opus 5.5 (Anthropic)"};
export const modelText=(version:string)=>MODELS[version.split(":")[0]!] ?? version.split(":")[0]!;
export const ruleText=(policyVersion:string)=>"Rules "+policyVersion.replace(/^policy-/,"v");
/** Opens the quoted Jira comment. Only a plain issue key and numeric comment id are ever sent to the router. */
export function SourceLink({issueKey,sourceId}:{issueKey?:string|undefined;sourceId?:string|undefined}) {
  const comment=sourceId?.match(/^comment:([1-9]\d*)$/)?.[1];
  if(!issueKey || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(issueKey) || (!comment && !sourceId?.startsWith("description:"))) return null;
  const link="/browse/"+issueKey+(comment?"?focusedCommentId="+comment:"");
  return <button type="button" className="docket-link" onClick={()=>void import("@forge/bridge").then(({router})=>router.open(link)).catch(()=>undefined)}>
    {comment?"Open comment in Jira":"Open issue in Jira"}</button>;
}

export function Requests({rows,mine=false,onOpen,issueKey}:{rows:z.infer<typeof request>[];mine?:boolean;onOpen?:(requestId:string)=>void;issueKey?:string|undefined}) {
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
    {!!r.reasons?.filter(reason=>!(r.kind==="approval" && r.state==="needs_review" && reason==="approval_withdrawn")).length &&
      <p>Reason · {r.reasons.filter(reason=>!(r.kind==="approval" && r.state==="needs_review" && reason==="approval_withdrawn"))
        .map(reasonText).join(", ")}</p>}
    <p>Responders · {r.responderIds.map(id=>person(r,id)).join(", ") || "Unconfirmed"}</p>
    {!!r.evidence?.length && <details><summary>Evidence ({r.evidence.length})</summary>
      {r.evidence.map((e,i)=><blockquote key={i}>{e.quote}
        {e.authorId && <footer>{person(r,e.authorId)} {e.createdAt && <time dateTime={e.createdAt}>{e.createdAt}</time>}</footer>}
        <SourceLink issueKey={r.issueKey ?? issueKey} sourceId={e.sourceId}/>
      </blockquote>)}
    </details>}
    {mine && r.state==="waiting" && r.responderIds.length===1 && <FollowUp requestId={r.id} call={hostCall}/>}
    {onOpen && <button type="button" aria-label={"Details for "+r.deliverable} onClick={()=>onOpen(r.id)}>Details</button>}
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
      {data.model && data.label && <div><span>Analyzed with</span><strong>{modelText(data.model)}</strong></div>}
    </div>}
    {rows.length > 0 && <Requests rows={rows} issueKey={data?.issueKey ?? issueKey}/>}
    {data?.providers?.length ? <>
      <p>By choosing a model, you agree to send shared issue text, unrestricted comments and project instructions to that provider for analysis. Results are shared with authorized project members.</p>
      <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
        {data.providers.map(provider=><button key={provider} disabled={busy} onClick={()=>void run({
          action:"analysis.analyzeNow",issueKey,provider,confirmTransfer:true
        })}>Analyze with {provider==="openai"?"OpenAI":"Claude (Anthropic)"}</button>)}
      </div>
    </> : <button className="docket-primary" disabled={busy} onClick={()=>void run({action:"analysis.analyzeNow",issueKey})}>{analyzing && <BusySpinner />}Analyze now</button>}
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

const REASONS:Record<string,string>={disabled:"Analysis is off",paused:"Paused · no new analysis or results",
  limit_reached:"Daily limit reached · held issues wait until the next UTC day",
  check_failed:"Last full check could not list the project · results are unverified until it succeeds",initializing:"Discovering issues · not complete yet",
  manual:"Manual mode · changed issues wait for Analyze now",active:"Automatic analysis is running"};
const PHASES:[keyof z.infer<typeof counts>,string][]=[["current","Up to date"],["pending","Queued"],
  ["stale","Waiting for Analyze now"],["held","On hold · budget or authorization"],["failed","Failed"],["excluded","Excluded by label"]];

/** Operating state for everyone; project-wide counts only when the host returned them (admins). */
export function AnalysisStatus({value}:{value:z.infer<typeof status>}) {
  const c=value.counts;
  return <section aria-label="Analysis status">
    <h3>Analysis status</h3>
    <ul>{value.reasons.map(r=><li key={r}>{REASONS[r] ?? r.replaceAll("_"," ")}</li>)}</ul>
    {c && <>
      <p role="status">{value.complete?"All tracked issues are up to date":
        `${c.current} of ${value.targetTotal ?? c.current} tracked issues are up to date`}
        {value.lastCheckedAt?<> · Last full check <time dateTime={value.lastCheckedAt}>{value.lastCheckedAt}</time></>:" · No full check yet"}</p>
      <table><caption>Issues by analysis state</caption>
        <thead><tr><th scope="col">State</th><th scope="col">Issues</th></tr></thead>
        <tbody>{PHASES.map(([key,label])=><tr key={key}><th scope="row">{label}</th><td>{c[key]}</td></tr>)}</tbody>
      </table>
    </>}
  </section>;
}

function AnalysisScope({data,run}:{data:z.infer<typeof settings>;run:(mutation:Record<string,unknown>)=>Promise<void>}) {
  const [labels,setLabels]=useState((data.excludedLabels ?? []).join(", "));
  const development=data.reviewProject && data.judging===false;
  const [limit,setLimit]=useState(data.dailyLimit==null?"":String(data.dailyLimit));
  const [reviewers,setReviewers]=useState((data.reviewers ?? []).join(", "));
  const parsedLimit=limit.trim()===""?null:Number(limit);
  const validLimit=parsedLimit===null || (Number.isInteger(parsedLimit) && parsedLimit>=0 && parsedLimit<=100000);
  return <form className="docket-fields" onSubmit={e=>{
    e.preventDefault();
    if(!validLimit) return;
    void run({action:"settings.update",expectedVersion:data.version,dailyLimit:parsedLimit,
      excludedLabels:[...new Set(labels.split(",").map(l=>l.trim()).filter(Boolean))],
      reviewers:[...new Set(reviewers.split(",").map(l=>l.trim()).filter(Boolean))]});
  }}>
    <label>Excluded labels (comma separated)
      <input value={labels} maxLength={2000} onChange={e=>setLabels(e.target.value)} style={{display:"block"}}/></label>
    {development?<p>Analysis has no daily call limit. AI spending limits still apply.</p>:<label>Daily analysis limit (blank for none)
      <input value={limit} inputMode="numeric" aria-invalid={!validLimit} onChange={e=>setLimit(e.target.value)} style={{display:"block"}}/></label>}
    <label>Reviewers (Jira account IDs, comma separated)
      <input value={reviewers} maxLength={4000} aria-describedby="docket-reviewers-hint" onChange={e=>setReviewers(e.target.value)} style={{display:"block"}}/></label>
    <p id="docket-reviewers-hint">Reviewers can exclude or restore a request for the whole team. They still need access to the issue and cannot approve for anyone.</p>
    <button type="submit" disabled={!validLimit}>{development?"Save scope and reviewers":"Save scope, limit and reviewers"}</button>
  </form>;
}

function Inventory() {
  const [rows,setRows]=useState<z.infer<typeof inventory>["items"]>([]);
  const [page,setPage]=useState<z.infer<typeof inventory>>();
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  async function load(cursor?:string) {
    if(busy) return;
    setBusy(true);setNote("");
    try {
      const next=inventory.parse(await hostCall("project.call",{action:"analysis.inventory",...(cursor?{cursor}:{})}));
      setRows(cursor?[...rows,...next.items]:next.items);
      setPage(next);
    } catch {setPage(undefined);setRows([]);setNote("Tracked issues are not available. Check that analysis is on and that you administer this project.");}
    finally {setBusy(false);}
  }
  return <section aria-label="Tracked issues">
    <h3>Tracked issues</h3>
    <p>Compare this list with a Jira search of the project. It shows keys and analysis state only.</p>
    <div className="docket-tools">
      <button type="button" disabled={busy} onClick={()=>void load()}>{page?"Reload tracked issues":"Show tracked issues"}</button>
      {page?.next && <button type="button" disabled={busy} onClick={()=>void load(page.next!)}>Load more</button>}
    </div>
    {note && <p role="alert">{note}</p>}
    {page && <p role="status">Showing {rows.length} of {page.total} tracked · {page.parked} parked event(s)
      {page.discovering && " · discovery not complete"}</p>}
    {rows.length>0 && <table><caption>Tracked issues</caption>
      <thead><tr><th scope="col">Issue</th><th scope="col">Analysis state</th><th scope="col">Jira status category</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.issueId}><th scope="row">{r.issueKey}</th><td>{r.phase}</td><td>{r.statusCategory}</td></tr>)}</tbody>
    </table>}
  </section>;
}

const testEvents=z.object({holds:z.record(z.string(),z.number()),
  captured:z.array(z.object({eventType:z.string(),issueId:z.string(),eventId:z.string()})),
  log:z.array(z.object({at:z.string(),eventType:z.string(),issueId:z.string().nullable(),eventId:z.string().nullable(),
    outcome:z.string(),attempts:z.number().nullable(),retryLimit:z.number().nullable(),pending:z.number().nullish()}))});

/** Shown only while an operator has enabled development test controls for this project and admin. */
export function TestEvents({call=hostCall}:{call?:typeof hostCall}) {
  const [view,setView]=useState<z.infer<typeof testEvents>>();
  const [key,setKey]=useState("");
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  async function act(payload:Record<string,unknown>) {
    if(busy) return;
    setBusy(true);setNote("");
    try {setView(testEvents.parse(await call("project.call",payload)));}
    catch {setNote("The test control was refused. Check the issue key and that the control window is still open.");}
    finally {setBusy(false);}
  }
  const valid=/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key.trim());
  return <section aria-label="Test controls">
    <h3>Test controls (development)</h3>
    <p>Withholds, repeats or reorders Jira deliveries for this project and asks for a full check. It never writes to Jira or calls a model.</p>
    <div className="docket-tools">
      <label>Issue key <input value={key} onChange={e=>setKey(e.target.value.toUpperCase())} maxLength={40}/></label>
      <button type="button" disabled={busy||!valid} onClick={()=>void act({action:"test.events.hold",issueKey:key.trim(),count:1})}>Hold next delivery</button>
      <button type="button" disabled={busy||!valid} onClick={()=>void act({action:"test.events.hold",issueKey:key.trim(),count:0})}>Clear hold</button>
    </div>
    <div className="docket-tools">
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.events.release",order:"fifo",copies:1})}>Release in order</button>
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.events.release",order:"lifo",copies:1})}>Release reversed</button>
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.events.release",order:"lifo",copies:2})}>Release reversed twice</button>
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.events.release",order:"discard",copies:1})}>Discard held</button>
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.reconcile"})}>Queue full check</button>
      <button type="button" disabled={busy} onClick={()=>void act({action:"test.events.view"})}>Refresh test log</button>
    </div>
    {note && <p role="alert">{note}</p>}
    {view && <p role="status">{Object.keys(view.holds).length} hold(s) · {view.captured.length} held delivery(ies) · {view.log.length} log row(s)</p>}
    {view && view.log.length>0 && <table><caption>Delivery log (ids and counts only)</caption>
      <thead><tr><th scope="col">Time (UTC)</th><th scope="col">Event</th><th scope="col">Issue id</th><th scope="col">Delivery</th>
        <th scope="col">Outcome</th><th scope="col">Analyses</th><th scope="col">Retry allowance</th><th scope="col">Still queued</th></tr></thead>
      <tbody>{view.log.map((r,i)=><tr key={i}><td>{r.at}</td><td>{r.eventType.replace("avi:jira:","")}</td><td>{r.issueId ?? "—"}</td>
        <td>{r.eventId?r.eventId.slice(0,12):"—"}</td><td>{r.outcome}</td><td>{r.attempts ?? "—"}</td><td>{r.retryLimit ?? "—"}</td><td>{r.pending ?? "—"}</td></tr>)}</tbody>
    </table>}
  </section>;
}

function ReviewConsent({project,judging}:{project:string;judging?:boolean}){
  const [issue,setIssue]=useState("");
  const [note,setNote]=useState("");
  const [saving,setSaving]=useState(false);
  async function authorize(keys:string[]){
    setSaving(true);
    const saved:string[]=[];
    try{
      for(const issueKey of keys){
        try{
          const result=await hostCall("project.call",{action:"analysis.consent",confirmed:true,issueKey});
          if(z.object({issueKey:z.literal(issueKey)}).safeParse(result).success) saved.push(issueKey);
        }catch{/* Leave unverified issues excluded. */}
        setNote(saved.length?"Authorized "+saved.length+" of "+keys.length+" · "+saved.join(", "):
          "No snapshots authorized. Check issue access and project settings.");
      }
    }finally{setSaving(false);}
  }
  return <section><h3>{judging?"Judging review":"Development review"}</h3>
    {judging?<p>All reviewers share a US$80 model budget for this installation. Only public content on a test issue
      labeled docket-review can be sent to Anthropic for analysis and Guardian review. Edits require new consent.</p>:
      <p>Authorize Anthropic to review the current public text of a {project} issue for analysis and Guardian review.
        Edits require new consent. AI spending limits still apply.</p>}
    <label>Test issue key<input value={issue} disabled={saving} onChange={e=>setIssue(e.target.value.trim().toUpperCase())}/></label>
    <button disabled={saving || !issue.startsWith(project+"-") || !/^[1-9]\d*$/.test(issue.slice(project.length+1))}
      onClick={()=>void authorize([issue])}>Authorize public snapshot</button>
    {!judging && <button disabled={saving} onClick={()=>void authorize(Array.from({length:8},(_,i)=>project+"-"+(59+i)))}>
      Authorize {project}-59 through {project}-66</button>}
    <p role="status">{note}</p></section>;
}

export function ProjectSettings() {
  const {data,busy,run,feedback}=useProject(settings,"settings.view","settings");
  return <>{feedback}{data?.canEdit && <section className="docket-fade">
    {data.status && <AnalysisStatus value={data.status}/>}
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
    <AnalysisScope key={data.version} data={data} run={run}/>
    {data.enabled && <Inventory/>}
    {data.reviewProject && data.enabled && !data.paused && <ReviewConsent project={data.reviewProject} judging={data.judging}/>}
    {data.testControls && <TestEvents/>}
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

function DeadlineZone({zone,change}:{zone:string;change:(next:string)=>void}){
  const zones=Intl.supportedValuesOf?.("timeZone")??[];
  return <label>Deadline time zone <select value={zone} style={{maxWidth:"100%"}} onChange={e=>change(e.target.value)}>
    <option value="local">Local ({Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"})</option>
    <option value="utc">UTC (default)</option>
    {zones.map(z=><option key={z}>{z}</option>)}
  </select></label>;
}

const words=(value:string)=>value.replaceAll("_"," ");

const detail=z.object({request,jiraStatus:z.object({name:z.string(),category:z.string()}),
  reply:z.object({linked:z.boolean(),acknowledgedOnly:z.boolean()}),
  fulfilment:z.object({state:z.string(),fulfilledBy:z.string().nullable()}),
  viewer:z.object({hidden:z.boolean(),canHide:z.boolean(),canCorrect:z.boolean(),canFollowUp:z.boolean()}),
  decisionVersion:z.number().int().nonnegative(),
  decisions:z.array(z.object({version:z.number(),action:z.string(),reason:z.string(),reviewerId:z.string(),at:z.string()})),
  activity:z.array(activityRow),policyVersion:z.string(),resultVersion:z.number().nullable(),basedOn:z.string()});
/** Data of a successful `waitingOn.detail` call (src/forge/project/surfaces.ts WaitingDetail). */
export type WaitingDetailData=z.infer<typeof detail>;
export type WaitingDetailAction="hide"|"unhide"|"report"|"exclude"|"restore"|"set_waiting";
type HostCall=(route:string,payload:Record<string,unknown>)=>Promise<unknown>;

/** What each action changes and for whom; shown before it runs (docs/UI_GUIDE.md). */
export const DETAIL_ACTIONS:Record<WaitingDetailAction,{label:string;scope:string;reason:boolean}>={
  hide:{label:"Hide for me",scope:"Only your own Waiting On tabs change. The team result, other people and Jira stay the same.",reason:false},
  unhide:{label:"Show again",scope:"Only your own Waiting On tabs change.",reason:false},
  report:{label:"Report a wrong result",scope:"Sends a report to the project reviewers. The result does not change until a reviewer decides.",reason:true},
  exclude:{label:"Exclude from tracking",scope:"Changes the team result for everyone who can read this issue. Recorded in Agent Activity. Jira is not changed.",reason:true},
  restore:{label:"Restore tracking",scope:"Removes the reviewer decision for everyone who can read this issue. Recorded in Agent Activity.",reason:true},
  set_waiting:{label:"Set back to waiting",scope:"Changes the team result to waiting for everyone who can read this issue. It does not approve anything.",reason:true}
};

function actionsFor(value:WaitingDetailData):WaitingDetailAction[] {
  const decided=value.decisions.at(-1)?.action;
  return [
    ...(value.viewer.canHide?[value.viewer.hidden?"unhide" as const:"hide" as const]:[]),
    "report" as const,
    ...(value.viewer.canCorrect?[decided && decided!=="restore"?"restore" as const:"exclude" as const,
      ...(value.request.state==="waiting"?[]:["set_waiting" as const])]:[])
  ];
}

/** Presentation of one request. Reply, fulfilment and Jira status are three separate rows. */
export function WaitingDetailView({value,onAction,followUp}:{value:WaitingDetailData;
  onAction?:(action:WaitingDetailAction)=>void;followUp?:React.ReactNode}) {
  const r=value.request;
  return <>
    <h3>{r.issueKey && r.issueKey+" · "}{r.deliverable}</h3>
    <p className="docket-scope">{value.basedOn}</p>
    <dl className="check-summary">
      <div><dt>Jira status</dt><dd>{value.jiraStatus.name}</dd></div>
      <div><dt>Reply</dt><dd>{!value.reply.linked?"No linked reply":value.reply.acknowledgedOnly?
        "Reply linked · not a fulfilment":"Reply linked"}</dd></div>
      <div><dt>Docket assessment</dt><dd>{words(value.fulfilment.state)}
        {value.fulfilment.fulfilledBy && " · by "+person(r,value.fulfilment.fulfilledBy)}</dd></div>
    </dl>
    {value.jiraStatus.category==="done" && value.fulfilment.state!=="fulfilled" && value.fulfilment.state!=="excluded" &&
      <p role="note">Jira shows this issue as done, but this request is not fulfilled.</p>}
    {r.kind==="approval" && r.reasons?.includes("approval_withdrawn") &&
      <p role="note">The approval was withdrawn. The earlier approval no longer counts.</p>}
    <p>{r.kind} · Responders · {r.responderIds.map(id=>person(r,id)).join(", ") || "Unconfirmed"}
      {r.due && <> · Due <time dateTime={r.due.date}>{r.due.date}</time>{r.assumedUtc && " (UTC)"}</>}</p>
    {!!r.reasons?.length && <p>Reason · {r.reasons.map(reasonText).join(", ")}</p>}
    {value.viewer.hidden && <p role="status">Hidden from your personal tabs.</p>}
    <h4>Evidence</h4>
    {r.evidence?.length?r.evidence.map((e,i)=><blockquote key={i}>{e.quote}
      <footer>{e.relation && words(e.relation)+" · "}{e.authorId && person(r,e.authorId)} {e.createdAt && <time dateTime={e.createdAt}>{e.createdAt}</time>}</footer>
      <SourceLink issueKey={r.issueKey} sourceId={e.sourceId}/>
    </blockquote>):<p>No shared evidence.</p>}
    {followUp}
    <h4>History</h4>
    {value.activity.length===0 && value.decisions.length===0 && <p>No recorded changes.</p>}
    <ul className="docket-list">
      {value.decisions.map(d=><li key={"d"+d.version}><strong>Reviewer · {words(d.action)}</strong>
        <p>{d.reason}</p><p>{person(r,d.reviewerId)} · <time dateTime={d.at}>{d.at}</time></p></li>)}
      {value.activity.map((row,i)=><li key={row.id ?? i}><strong>{words(row.change)}</strong>
        <p>{words(row.from)} → {words(row.to)}</p>
        <p><time dateTime={row.at}>{row.at}</time> · {ruleText(row.policyVersion)}{row.resultVersion!==undefined && ` · Result v${row.resultVersion}`}</p></li>)}
    </ul>
    {onAction && <div className="docket-tools">{actionsFor(value).map(action=>
      <button key={action} type="button" onClick={()=>onAction(action)}>{DETAIL_ACTIONS[action].label}</button>)}</div>}
  </>;
}

/**
 * Waiting On detail for one request id (the `/waiting/{requestId}` overview route).
 * The server finds the request only among issues the caller can read now; any refusal clears
 * the view and shows no request content. Every change names its scope and asks before it runs.
 */
export function WaitingOnDetail({requestId,call=hostCall,onClose,overviewProject}:{requestId:string;overviewProject?:string;call?:HostCall;onClose?:()=>void}) {
  const [value,setValue]=useState<WaitingDetailData>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState<WaitingDetailAction>();
  const [reason,setReason]=useState("");
  const ticket=useRef(0);
  const load=useCallback(async (quiet=false)=>{
    const current=++ticket.current;
    if(!quiet) {setBusy(true);setValue(undefined);setError("");}
    try {
      const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      const next=detail.parse(await boundedRead(call(overviewProject?"workspace.call":"project.call",{
        action:"waitingOn.detail",requestId,...(overviewProject?{detailProjectId:overviewProject}:{}),...(zone?{timeZone:zone}:{})
      })));
      if(next.request.id!==requestId) throw Error("NOT_AVAILABLE");
      if(current===ticket.current) setValue(next);
    } catch {
      if(current===ticket.current) {setValue(undefined);setPending(undefined);setReason("");setNotice("");
        setError("This request is unavailable. It may have changed, or you may no longer have access.");}
    } finally {if(current===ticket.current) setBusy(false);}
  },[call,requestId,overviewProject]);
  useEffect(()=>{void load();return ()=>{ticket.current++;};},[load]);
  const verifyDetail=useCallback(()=>load(true),[load]);
  useVisibleRead(verifyDetail);
  async function confirm() {
    if(!value || !pending || busy) return;
    const action=pending;
    const text=reason.trim();
    if(DETAIL_ACTIONS[action].reason && !text) return;
    setBusy(true);setNotice("");
    try {
      await call("project.call",action==="hide"||action==="unhide"?{action,requestId}:
        action==="report"?{action:"report",requestId,reason:text}:
        {action:"correct",requestId,decision:action,reason:text,expectedVersion:value.decisionVersion});
      setPending(undefined);setReason("");
      setNotice(action==="report"?"Report sent. The result is unchanged.":"Saved.");
    } catch(e) {
      setNotice(e instanceof Error && e.message==="VERSION_CONFLICT"?
        "Someone else changed this request first. Review the latest result and try again.":
        "The change was refused. Check your access and try again.");
    }
    await load(true);
    setBusy(false);
  }
  const chosen=pending && DETAIL_ACTIONS[pending];
  return <section aria-label="Request detail" aria-busy={busy}>
    <div className="docket-tools">
      {onClose && <button type="button" onClick={onClose}>Back to Waiting On</button>}
      <button type="button" disabled={busy} onClick={()=>void load()}>Refresh detail</button>
    </div>
    {busy && !value && <LoadingSkeleton layout="waitingOn">Checking request access…</LoadingSkeleton>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {value && <WaitingDetailView value={value} onAction={busy || overviewProject?undefined:action=>{setPending(action);setReason("");setNotice("");}}
      followUp={!overviewProject && value.viewer.canFollowUp?<FollowUp requestId={requestId} call={call}/>:undefined}/>}
    {value && chosen && <form aria-label={chosen.label} className="docket-fields" onSubmit={e=>{e.preventDefault();void confirm();}}>
      <h4>{chosen.label}</h4>
      <p>{chosen.scope}</p>
      {chosen.reason && <label>Reason
        <textarea value={reason} maxLength={1000} required onChange={e=>setReason(e.target.value)} style={{display:"block",width:"100%"}}/></label>}
      <div className="docket-tools">
        <button className="docket-primary" type="submit" disabled={busy || (chosen.reason && !reason.trim())}>{busy && <BusySpinner />}Confirm</button>
        <button type="button" disabled={busy} onClick={()=>setPending(undefined)}>Cancel</button>
      </div>
    </form>}
  </section>;
}

export function WaitingOn() {
  const [zone,setZone]=useState("local");
  const [tab,select]=useState("others");
  const [open,setOpen]=useState<string>();
  const {data,busy,run,feedback}=useProject(waiting,"waitingOn","waitingOn",undefined,tab,zone);
  return <main aria-labelledby="waiting-on-heading">
    <h2 id="waiting-on-heading">Waiting On</h2>
    {open ? <WaitingOnDetail key={open} requestId={open} onClose={()=>{setOpen(undefined);void run();}}/> : <>
    <div className="docket-tools">
    {["others","me","team"].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t==="others"?"Waiting on others":t==="me"?"Needs my reply":"Team requests"}</button>)}
    <button disabled={busy} onClick={()=>void run()}>Refresh requests</button></div>
    <DeadlineZone zone={zone} change={setZone}/>
    {feedback}{data && <div className="docket-reveal">{data.length?data.map(group=><section key={tab+group.accountId}>
      {group.accountId && <h3>{tab==="me"?"Requested by":"Waiting on"} {group.displayName ?? group.accountId}</h3>}
      <Requests rows={group.requests} mine={tab==="others"} onOpen={setOpen}/>
    </section>):<StatusNote title="No visible requests">Check another tab or refresh after analysis.</StatusNote>}</div>}</>}
  </main>;
}

const compared=z.object({row:activityRow,current:z.object({state:z.string(),deliverable:z.string()}).nullable()});
type ActivityRowData=z.infer<typeof activityRow>;

/** One activity row: the change as recorded then, and on request the state of the request now. */
export function ActivityRows({rows,now,onCompare,onIssue}:{rows:ActivityRowData[];
  now?:Record<string,z.infer<typeof compared>["current"]|"unavailable">;onCompare?:(rowId:string)=>void;onIssue?:(issueId:string)=>void}) {
  return <ul className="docket-list">{rows.map((event,i)=>{
    const current=event.id?now?.[event.id]:undefined;
    return <li key={event.id ?? i}>
      <strong>{words(event.change)}</strong> · {event.issueKey || event.deliverable?[event.issueKey,event.deliverable].filter(Boolean).join(" · "):event.requestId}{event.actor==="reviewer" && " · Reviewer"}
      <p>Then · {words(event.from)} → {words(event.to)}</p>
      {event.reason && <p>Reason · {event.reason}</p>}
      <p><time dateTime={event.at}>{event.at}</time> · {ruleText(event.policyVersion)}{event.resultVersion!==undefined && ` · Result v${event.resultVersion}`}</p>
      {current!==undefined && <p role="status">Now · {current==="unavailable"?"No longer available":
        current===null?"The request is no longer tracked":words(current.state)}</p>}
      <div className="docket-tools">
        {event.id && onCompare && <button type="button" aria-label={"Compare "+event.requestId+" with the current state"}
          onClick={()=>onCompare(event.id!)}>Compare with now</button>}
        {event.issueId && onIssue && <button type="button" aria-label={"Show only the issue of "+event.requestId}
          onClick={()=>onIssue(event.issueId!)}>Only this issue</button>}
      </div>
    </li>;})}</ul>;
}

export function Activity() {
  const [actor,setActor]=useState("");
  const [issue,setIssue]=useState("");
  const filters=React.useMemo(()=>actor||issue?{filters:{...(actor?{actor}:{}),...(issue?{issueId:issue}:{})}}:undefined,[actor,issue]);
  const {data,busy,run,feedback}=useProject(activity,"activity","activity",undefined,undefined,"local",filters);
  const [more,setMore]=useState<{rows:ActivityRowData[];next:string|null}>();
  const [now,setNow]=useState<Record<string,z.infer<typeof compared>["current"]|"unavailable">>({});
  const [loading,setLoading]=useState(false);
  const latest=useRef(data);
  latest.current=data;
  useEffect(()=>{setMore(undefined);setNow({});},[data]);
  const rows=[...(data?.items ?? []),...(more?.rows ?? [])];
  const next=more?more.next:data?.nextCursor ?? null;
  async function loadMore() {
    if(!next || loading) return;
    setLoading(true);
    try {
      const page=activity.parse(await hostCall("project.call",{action:"activity",...(filters ?? {}),cursor:next}));
      if(!data || latest.current!==data) return;
      setMore({rows:[...(more?.rows ?? []),...page.items],next:page.nextCursor ?? null});
    } catch {void run();}
    finally {setLoading(false);}
  }
  async function compare(rowId:string) {
    try {
      const result=compared.parse(await hostCall("project.call",{action:"activity.detail",rowId}));
      if(!data || latest.current!==data) return;
      setNow(state=>({...state,[rowId]:result.current}));
    } catch {setNow(state=>({...state,[rowId]:"unavailable"}));}
  }
  const filtered=Boolean(actor||issue);
  return <><h2>Agent Activity</h2>
    <div className="docket-tools">
      <label>Recorded by <select value={actor} onChange={e=>setActor(e.target.value)}>
        <option value="">Anyone</option><option value="agent">Agent</option><option value="reviewer">Reviewer</option></select></label>
      {filtered && <button type="button" onClick={()=>{setActor("");setIssue("");}}>Clear filters</button>}
    </div>
    {issue && <p role="status">Showing one issue.</p>}
    {feedback}
    {data && <div className="docket-reveal">
      {rows.length===0 && <p>{filtered?"No activity matches these filters.":"No visible activity."}</p>}
      <ActivityRows rows={rows} now={now} onCompare={id=>void compare(id)} onIssue={issue?undefined:setIssue}/>
      {next && <button type="button" disabled={loading} onClick={()=>void loadMore()}>{loading && <BusySpinner />}Load more activity</button>}
    </div>}
    <button disabled={busy} onClick={()=>void run()}>Refresh activity</button></>;
}
const review=z.object({requests:z.array(request),reports:z.array(z.object({id:z.string(),at:z.string()}))});
export function ReviewItems({reports}:{reports:boolean}) {
  const [zone,setZone]=useState("local");
  const {data,busy,run,feedback}=useProject(review,"needsReview",reports?"reports":"risks",undefined,undefined,zone);
  return <><h2>{reports?"Reports":"Risks"}</h2>{!reports && <DeadlineZone zone={zone} change={setZone}/>}{feedback}
    {data && <div className="docket-reveal">{reports ? <ul>{data.reports.map(r=><li key={r.id}>Open report · {r.at}</li>)}</ul> :
      <Requests rows={data.requests}/>}
    {!(reports?data.reports:data.requests).length && <p>No visible items.</p>}</div>}
    <button disabled={busy} onClick={()=>void run()}>Refresh</button></>;
}
