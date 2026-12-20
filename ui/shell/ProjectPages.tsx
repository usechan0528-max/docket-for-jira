import "./agent-settings.css";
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
const holdReason=z.enum(["not_authorized","daily_limit","budget_unavailable"]).optional();
const holdText={
  not_authorized:"No model authorization for this revision. Background reads alone do not authorize AI analysis.",
  daily_limit:"Daily limit reached. Automatic analysis can retry on the next UTC day.",
  budget_unavailable:"The model budget could not be reserved."
};
const check=z.object({holdReason,analyzeInIssue:z.boolean().optional(),analysisProvider:z.enum(["openai","claude"]).nullish(),trial:z.boolean().optional(),label:z.string().optional(),issueKey:z.string().optional(),phase:z.string().nullable().optional(),
  backgroundReview:z.object({automatic:z.object({active:z.boolean(),expiresAt:z.number()}).optional(),id:z.string().regex(/^[a-f0-9]{64}$/),text:z.string().min(1)}).optional(),
  jiraStatus:z.object({name:z.string()}).optional(),sections:z.record(z.string(),z.array(request)).nullable().optional()});
const counts=z.object({pending:z.number(),current:z.number(),stale:z.number(),held:z.number(),failed:z.number(),excluded:z.number()});
const status=z.object({state:z.string(),reasons:z.array(z.string()),discovering:z.boolean().optional(),counts:counts.optional(),
  targetTotal:z.number().optional(),complete:z.boolean().optional(),lastCheckedAt:z.string().nullable().optional(),
  checkFailedAt:z.string().nullable().optional()});
const settings=z.object({inventoryAccess:z.string().optional(),projectId:z.string().optional(),roles:z.array(z.string()).optional(),enabled:z.boolean(),paused:z.boolean(),version:z.number(),mode:z.string(),canEdit:z.boolean(),
  previewProvider:z.enum(["claude","openai"]).optional(),policyVersion:z.number().int().positive().optional(),excludedLabels:z.array(z.string()).optional(),
  dailyLimit:z.number().nullable().optional(),reviewers:z.array(z.string()).nullable().optional(),generation:z.number().optional(),status:status.optional(),
  reviewProject:z.string().optional(),judging:z.boolean().optional(),testControls:z.boolean().optional()});
const inventory=z.object({accessVersion:z.string().optional(),items:z.array(z.object({issueId:z.string(),issueKey:z.string(),phase:z.string(),holdReason,statusCategory:z.string()})),
  total:z.number(),next:z.string().nullable(),discovering:z.boolean(),parked:z.number()});
const activityRow=z.object({id:z.string().optional(),issueId:z.string().optional(),issueKey:z.string().optional(),deliverable:z.string().optional(),change:z.string(),requestId:z.string(),at:z.string(),
  from:z.string(),to:z.string(),policyVersion:z.string(),resultVersion:z.number().int().positive().optional(),
  actor:z.string().optional(),reason:z.string().optional()});
const activity=z.object({items:z.array(activityRow),nextCursor:z.string().nullable().optional(),
  emptyState:z.string().nullable().optional(),canClearFilters:z.boolean().optional()});
const waiting=z.array(z.object({accountId:z.string().optional(),displayName:z.string().optional(),requests:z.array(request)}));
const messages:Record<string,string>={STOPPED:"Execution is stopped.",BUDGET_HELD:"Waiting for a model budget or authorization.",
  DISABLED:"Project analysis is off.",VERSION_CONFLICT:"Settings changed. Refresh before trying again.",
  CONFIRMATION_REQUIRED:"Refresh this issue to confirm the analysis provider.",TIMED_OUT:"Docket took too long to respond. Try again."};
const ANALYSIS_FAILED="The analysis did not finish, so nothing changed. Try again.";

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
  const query=useCallback(()=>({action,...(key?{issueKey:key}:{}),...(extra ?? {}),
    ...(tab?{tab}:{}),...((tab||action==="needsReview") && zone!=="utc"?{timeZone:zone==="local"?Intl.DateTimeFormat().resolvedOptions().timeZone:zone}:{})}),
    [action,key,tab,zone,extra]);
  const run=useCallback(async (mutation?:Record<string,unknown>)=>{
    const analysis=mutation?.action === "analysis.analyzeNow";
    // Claim this activation before a focus event or second click can advance the read ticket.
    if(analysis && !idle.current) return;
    idle.current=false;
    const current=++ticket.current;
    // Keep the existing result visible while an analysis runs, and if it fails.
    if(!analysis) setData(undefined);
    setError("");setNotice("");
    setPhase(analysis ? "analysis" : "loading");
    let reading=!mutation;
    let outcome:unknown;
    try {
      if(mutation) {
        const reply=await hostCall("project.call",mutation);
        if(current!==ticket.current) return;
        if(analysis && reply && typeof reply==="object" && "outcome" in reply) outcome=reply.outcome;
        reading=true;
        setPhase("loading");
      }
      const result=schema.parse(await boundedRead(hostCall("project.call",query())));
      if(ticket.current===current) {
        setData(result);
        if(outcome==="committed") setNotice("Analysis updated.");
        if(outcome==="unchanged") setNotice("Analysis is already up to date.");
        if(mutation?.action==="analysis.queueSnapshot") setNotice("Background analysis queued. Reopen this issue to check the result.");
        if(mutation?.action==="analysis.autoQA") setNotice("Automatic QA enabled for this issue. Withdraw background access in project settings to stop.");
        if(mutation?.action==="background.set") setNotice(mutation.enabled?"Background access granted.":"Background access withdrawn.");
      }
    } catch(e) {
      const code=e instanceof Error?e.message:"";
      // A slow answer is not a refusal: say so instead of the access error.
      if(current!==ticket.current) return;
      if(key && reading) {
        if(code!=="TIMED_OUT") return revoke();
        setData(undefined);
      }
      setError(Object.hasOwn(messages,code)?messages[code]!:analysis && !reading?ANALYSIS_FAILED:UNAVAILABLE);
    } finally {
      if(current===ticket.current) {
        idle.current=true;
        setPhase("idle");
      }
    }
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
    : key && data ? <p role="status">Checking issue access…</p>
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
export const ruleText=(policyVersion:string)=>"Rules "+policyVersion.replace(/^policy-/,"v");

const timestamp = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC"
});

function EventTime({ value }: { value: string }) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>Time unavailable</span>;
  return <time dateTime={value}>{timestamp.format(date)} UTC</time>;
}

/** Opens the quoted Jira comment. Only a plain issue key and numeric comment id are ever sent to the router. */
const validIssueKey = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
export function SourceLink({issueKey,sourceId,label,issueOnly=false}:{issueKey?:string|undefined;sourceId?:string|undefined;label?:string;issueOnly?:boolean}) {
  const [failed, setFailed] = useState(false);
  const opening = useRef(false);
  const comment=sourceId?.match(/^comment:([1-9]\d*)$/)?.[1];
  if(!issueKey || !validIssueKey.test(issueKey) || (!issueOnly && !comment && !sourceId?.startsWith("description:"))) return null;
  const link="/browse/"+issueKey+(comment?"?focusedCommentId="+comment:"");
  async function open() {
    if (opening.current) return;
    opening.current = true;
    setFailed(false);
    try {
      const {router} = await import("@forge/bridge");
      await router.open(link);
    } catch {
      setFailed(true);
    } finally {
      opening.current = false;
    }
  }
  return <>
    <button type="button" className="docket-link" onClick={open}>
      {label ?? (comment ? "Open comment in Jira" : "Open issue in Jira")}
    </button>
    {failed && <span role="alert">Couldn’t open Jira. Try again or open the issue in Jira.</span>}
  </>;
}

const replyLabels = new Map([
  ["acknowledgement", "Acknowledgement"], ["promise", "Promise"], ["fulfillment", "Fulfillment"],
  ["conditional", "Conditional"], ["rejection", "Rejection"], ["withdrawal", "Withdrawal"],
  ["third_party_claim", "Third-party claim"]
]);

function Evidence({row, issueKey}: {row: z.infer<typeof request>; issueKey?: string}) {
  const totals = {request: 0, reply: 0, source: 0};
  const entries = row.evidence?.map(item => {
    const reply = replyLabels.get(item.relation ?? "");
    const kind = item.relation === "request" ? "request" : reply ? "reply" : "source";
    return {item, kind, reply, index: ++totals[kind]} as const;
  });
  return <div className="request-evidence">
    {entries?.map(({item, kind, reply, index}) => {
      const number = totals[kind] > 1 ? " " + index : "";
      const title = kind === "request" ? "Request" : reply ? "Reply" : "Source";
      const label = kind === "source" && !number ? undefined : `Open ${kind}${number} in Jira`;
      return <div className="evidence-entry" key={JSON.stringify([item.sourceId, kind, index])}>
        <strong>{title + number + (reply ? " · " + reply : "")}</strong>
        {(item.authorId || item.createdAt) && <div className="evidence-meta">
          {item.authorId && person(row, item.authorId)}
          {item.authorId && item.createdAt && " · "}
          {item.createdAt && <EventTime value={item.createdAt}/>}
        </div>}
        <blockquote>{item.quote.replace(/@\[([\w:.-]+)\]/g, (_, id: string) =>
          "@" + (row.names && Object.hasOwn(row.names, id) ? row.names[id] : "user"))}</blockquote>
        <SourceLink issueKey={row.issueKey ?? issueKey} sourceId={item.sourceId} label={label}/>
      </div>;
    })}
  </div>;
}

export function Requests({rows,mine=false,onOpen,issueKey,groupResponder}:{rows:z.infer<typeof request>[];mine?:boolean;onOpen?:(requestId:string)=>void;issueKey?:string|undefined;groupResponder?:string|undefined}) {
  return <ul className="docket-list">{rows.map(r=><li key={r.id}>
    {onOpen && r.issueKey && validIssueKey.test(r.issueKey)
      ? <div className="waiting-title"><SourceLink issueKey={r.issueKey} issueOnly label={r.issueKey}/><strong>{r.deliverable}</strong></div>
      : <strong>{r.issueKey && r.issueKey+" · "}{r.deliverable}</strong>}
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
    {!(groupResponder && r.responderIds.length===1 && r.responderIds[0]===groupResponder) &&
      <p>Responders · {r.responderIds.map(id=>person(r,id)).join(", ") || "Unconfirmed"}</p>}
    {!!r.evidence?.length && <details><summary>Evidence ({r.evidence.length})</summary>
      <Evidence row={r} issueKey={issueKey}/>
    </details>}
    {(mine || onOpen) && <div className="waiting-actions">
      {mine && r.state==="waiting" && r.responderIds.length===1 && <FollowUp requestId={r.id} call={hostCall}/>}
      {onOpen && <button type="button" aria-label={"Details for "+r.deliverable} onClick={()=>onOpen(r.id)}>Details</button>}
    </div>}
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
      setMessage(`Completion and approval unconfirmed. Missing: ${r.missing.replaceAll("_"," ")}. ${r.input} input / ${r.output} output tokens.`);
    } catch {
      setMessage("Check unavailable. Verify issue access, API billing and the trial limit.");
    } finally {setBusy(false);}
  }
  return <section aria-label="OpenAI development check">
    <p>Send only the test title and status to OpenAI. No Jira changes.</p>
    <button disabled={busy} onClick={()=>void verify()}>{busy && <BusySpinner />}Check with OpenAI</button>
    <p role="status">{busy?"Checking with OpenAI…":message}</p>
  </section>;
}

// Jira sizes its iframe from the rendered issue. Keep the space for the button,
// but don't expose a partial click target while the host is still growing it.
function useInitialPanelFit(loaded:boolean) {
  const controls=useRef<HTMLDivElement>(null);
  const [ready,setReady]=useState(false);
  React.useLayoutEffect(()=>{
    const group=controls.current;
    if(!loaded || !group) {setReady(false);return;}
    if(window.parent===window) {setReady(true);return;}
    let frame=0;
    const measure=()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        const {top,bottom,height}=group.getBoundingClientRect();
        if(height && bottom<=window.innerHeight && top>=0) {
          setReady(true);
          detach();
        }
      });
    };
    function detach(){
      cancelAnimationFrame(frame);
      window.removeEventListener("resize",measure);
      window.removeEventListener("scroll",measure);
    }
    window.addEventListener("resize",measure);
    window.addEventListener("scroll",measure);
    measure();
    return detach;
  },[loaded]);
  return {controls,ready};
}

export function IssueAnalysis({issueKey,data,busy,analyzing,run}:{
  issueKey:string;data:z.infer<typeof check>;busy:boolean;analyzing:boolean;run:(action:Record<string,unknown>)=>void
}) {
  const {controls,ready}=useInitialPanelFit(!data.analyzeInIssue);
  const hold=data.phase==="held" && <p role="status">
    {data.holdReason ? holdText[data.holdReason] : "Analysis is on hold. No reason was recorded."}
    {data.holdReason==="not_authorized" && data.analysisProvider && " Select Analyze to authorize a one-time check."}
  </p>;
  if(data.analyzeInIssue) return <>
    {hold}
    <SourceLink issueKey={issueKey} issueOnly label={`Open ${issueKey} in Jira`}/>
    <p>In the issue, open Completion Check and select Analyze.</p>
  </>;
  const provider=data.analysisProvider;
  // A focus refresh can change the summary and evidence between pointerdown and click.
  // Keep the consent and controls ahead of all variable-height content.
  return <>
    {hold}
    {provider && <p>Analyze sends shared issue text, unrestricted comments and project instructions to {provider==="claude"?"Anthropic (Claude)":"OpenAI"}. Authorized project members can see the result.</p>}
    {provider===null && <p role="status">Analysis is unavailable. Contact your administrator.</p>}
    <div className="analysis-actions" ref={controls} aria-busy={!ready}>
      <button type="button" className="docket-primary" key={provider??"local"} disabled={!ready || busy || provider===null}
        aria-busy={analyzing} onClick={()=>void run({action:"analysis.analyzeNow",issueKey,
          ...(provider?{provider,confirmTransfer:true}:{})})}>{analyzing && <BusySpinner />}Analyze</button>
    </div>
    {provider==="claude" && data.backgroundReview && <details key={data.backgroundReview.id}>
      <summary>One-time background analysis</summary>
      <p>Review the description of {issueKey} before sending it to Anthropic (Claude).</p>
      <blockquote style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{data.backgroundReview.text}</blockquote>
      <p>By selecting Queue once, you confirm this is synthetic test data and authorize one background check.
        Approval expires in 10 minutes. Edits require new approval.</p>
      <button type="button" disabled={!ready || busy} onClick={()=>void run({action:"analysis.queueSnapshot",
        provider,issueKey,snapshotId:data.backgroundReview?.id,confirmedSynthetic:true,confirmTransfer:true})}>Queue once</button>
    </details>}
    {provider==="claude" && data.backgroundReview?.automatic && <details>
      <summary>Automatic QA for this issue{data.backgroundReview.automatic.active?" (enabled)":""}</summary>
      <p>Authorize Docket to send only the following synthetic description to Anthropic (Claude) when {issueKey} changes
        or a scheduled check finds a missed edit. Keep the docket-review label. Use 1, 2 or 3, once each.</p>
      <blockquote>Docket QA 1: Please send the checkout report.</blockquote>
      <p>Up to three attempts from the shared budget until {new Date(data.backgroundReview.automatic.expiresAt).toLocaleString()}.
        Withdraw background access in project settings to stop. Results are visible to authorized members.</p>
      {!data.backgroundReview.automatic.active && <button type="button" disabled={!ready || busy}
        onClick={()=>void run({action:"analysis.autoQA",issueKey,provider,confirmedSynthetic:true,confirmTransfer:true,
          expiresAt:data.backgroundReview?.automatic?.expiresAt,snapshotId:data.backgroundReview?.id})}>Enable automatic QA</button>}
    </details>}
  </>;
}

export function IssueResult({issueKey}:{issueKey:string}) {
  const {data,busy,run,feedback,analyzing}=useProject(check,"completionCheck","issue",issueKey);
  if(!data) return <>{feedback}{!busy && <button onClick={()=>void run()}>Try again</button>}</>;
  const rows = Object.values(data.sections ?? {}).flat();
  return <>
    <IssueAnalysis issueKey={issueKey} data={data} busy={busy} analyzing={analyzing} run={run}/>
    {feedback}
    <div className="check-summary">
      {data.jiraStatus && <div><span>Jira status</span><strong>{data.jiraStatus.name}</strong></div>}
      <div><span>Docket assessment</span><strong>{data.label ?? data.phase ?? "No current assessment"}</strong></div>
    </div>
    {rows.length > 0 && <Requests rows={rows} issueKey={data.issueKey ?? issueKey}/>}
    {data.trial && <TrialCheck key={issueKey}/>}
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
  return <section aria-label="Development checks">
    <h3>Development checks · OpenAI</h3>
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
  manual:"Manual mode · changed issues wait for Analyze",active:"Automatic analysis is enabled"};
const PHASES:[keyof z.infer<typeof counts>,string][]=[["current","Up to date"],["pending","Queued"],
  ["stale","Waiting for Analyze"],["held","On hold · budget or authorization"],["failed","Failed"],["excluded","Excluded by label"]];

/** Operating state for everyone; project-wide counts only when the host returned them (admins). */
export function AnalysisStatus({value,showInventoryHint=false}:{value:z.infer<typeof status>;showInventoryHint?:boolean}) {
  const c=value.counts;
  const total=value.targetTotal;
  const failed=value.reasons.includes("check_failed") || value.state==="check_failed";
  const complete=value.complete && !failed;
  const showProgress=c && total!==undefined && total>0 && c.current<=total &&
    !failed && (complete || c.current<total);
  return <section className="analysis-status" aria-label="Analysis status">
    <div className="analysis-summary">
      <h3>Analysis status</h3>
      {c && <div className="analysis-progress" role="status">
        <strong>{complete?"All tracked issues are up to date":
          total===undefined || failed || total<c.current ? "Up to date · "+c.current :
          total===0 ? "No tracked issues" : total===1 ? "Up to date · "+c.current+" of 1 issue" :
          c.current+" of "+total+" tracked issues are up to date"}</strong>
        {showProgress && <progress aria-label="Up-to-date issues" value={c.current} max={total}/>}
      </div>}
      <ul>{value.reasons.map(r=><li key={r} data-reason={r}>{REASONS[r] ?? r.replaceAll("_"," ")}</li>)}</ul>
      {!c && showInventoryHint && <p className="analysis-time">Project totals are unavailable until Docket can verify issue access and analysis data. Choose <strong>Show tracked issues</strong> below to see the issues you can access.</p>}
      {c && <p className="analysis-time">{value.lastCheckedAt?<>Last full check <EventTime value={value.lastCheckedAt}/></>:"No full check yet"}</p>}
    </div>
    {c && <table className="analysis-counts">
      <caption>Issues by analysis state</caption>
      <thead><tr><th scope="col">State</th><th scope="col">Issues</th></tr></thead>
      <tbody>{PHASES.map(([key,label])=><tr key={key} data-state={key} data-active={c[key]>0}>
        <th scope="row">{label}</th><td>{c[key]}</td>
      </tr>)}</tbody>
    </table>}
  </section>;
}

function AnalysisScope({data,run}:{data:z.infer<typeof settings>;run:(mutation:Record<string,unknown>)=>Promise<void>}) {
  const [labels,setLabels]=useState((data.excludedLabels ?? []).join(", "));
  const development=data.reviewProject && data.judging===false;
  const [limit,setLimit]=useState(data.dailyLimit==null?"":String(data.dailyLimit));
  const [reviewers,setReviewers]=useState((data.reviewers ?? []).join(", "));
  const parsedLimit=limit.trim()===""?null:Number(limit);
  const validLimit=parsedLimit===null || (Number.isInteger(parsedLimit) && parsedLimit>=0 && parsedLimit<=100000);
  return <form className="docket-fields analysis-scope" onSubmit={e=>{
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
    <label className="analysis-reviewers">Reviewers (Jira account IDs, comma separated)
      <input value={reviewers} maxLength={4000} aria-describedby="docket-reviewers-hint" onChange={e=>setReviewers(e.target.value)} style={{display:"block"}}/></label>
    <p id="docket-reviewers-hint">Reviewers can exclude or restore a request for the whole team. They still need access to the issue and cannot approve for anyone.</p>
    <button className="docket-primary" type="submit" disabled={!validLimit}>{development?"Save scope and reviewers":"Save scope, limit and reviewers"}</button>
  </form>;
}

function Inventory({snapshot}:{snapshot:z.infer<typeof settings>}) {
  const [rows,setRows]=useState<z.infer<typeof inventory>["items"]>([]);
  const [page,setPage]=useState<z.infer<typeof inventory>>();
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  // A partial settings read cannot renew an old issue list. Drop the
  // projection without resetting replay progress or re-running any action.
  const latest=useRef(snapshot);
  useEffect(()=>{
    const previous=latest.current;
    latest.current=snapshot;
    if(previous===snapshot) return;
    if(snapshot.inventoryAccess && snapshot.inventoryAccess===page?.accessVersion && !page.parked) return;
    setRows([]);
    setPage(undefined);
  },[snapshot,page]);
  async function load(cursor?:string) {
    if(busy) return;
    setBusy(true);setNote("");
    try {
      const next=inventory.parse(await hostCall("project.call",{action:"analysis.inventory",...(cursor?{cursor}:{})}));
      if(latest.current!==snapshot && (next.parked || !next.accessVersion ||
        next.accessVersion!==latest.current.inventoryAccess)) return;
      if(cursor && (!next.accessVersion || next.accessVersion!==page?.accessVersion)){
        setRows([]);setPage(undefined);setNote("The visible issue list changed. Load it again.");
        return;
      }
      setRows(cursor?[...rows,...next.items]:next.items);
      setPage(next);
    } catch {setPage(undefined);setRows([]);setNote("Tracked issues are not available. Check that analysis is on and that you administer this project.");}
    finally {setBusy(false);}
  }
  const stale=rows.filter(row=>row.phase==="stale" || row.phase==="failed").slice(0,20);
  async function replay(){
    if(busy || !stale.length)return;
    setBusy(true);
    let remaining=0;
    try{
      for(const [index,row] of stale.entries()){
        setNote("Checking saved evidence "+(index+1)+" of "+stale.length+"…");
        try{
          const result=await hostCall("project.call",{action:"analysis.replay",issueId:row.issueId});
          z.object({phase:z.literal("current")}).parse(result);
          setRows(old=>old.map(item=>item.issueId===row.issueId?{...item,phase:"current"}:item));
        }catch{remaining++;}
      }
      setNote(remaining?remaining+" could not be refreshed. Check access and use Analyze for changed issues.":"Saved evidence verified. No model calls were made.");
    }finally{setBusy(false);}
  }
  return <section aria-label="Tracked issues">
    <h3>Tracked issues</h3>
    <p>Compare this list with a Jira search of the project. It shows keys and analysis state only.</p>
    <div className="docket-tools">
      <button type="button" disabled={busy} onClick={()=>void load()}>{page?"Reload tracked issues":"Show tracked issues"}</button>
      {page?.next && <button type="button" disabled={busy} onClick={()=>void load(page.next!)}>Load more</button>}
      {!!stale.length && <button type="button" disabled={busy} onClick={()=>void replay()}>Recheck stale or failed issues ({stale.length})</button>}
    </div>
    {!!stale.length && <p>Reapply current rules using verified saved evidence for up to 20 listed issues. No model calls or Jira writes.</p>}
    {note && <p role="status">{note}</p>}
    {page && <p role="status">Showing {rows.length} of {page.total} tracked · {page.parked} parked event(s)
      {page.discovering && " · discovery not complete"}</p>}
    {rows.length>0 && <table><caption>Tracked issues</caption>
      <thead><tr><th scope="col">Issue</th><th scope="col">Analysis state</th><th scope="col">Jira status category</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.issueId}><th scope="row">{r.issueKey}</th><td>{r.phase}
        {r.phase==="held" && r.holdReason && <p>{holdText[r.holdReason]}</p>}</td><td>{r.statusCategory}</td></tr>)}</tbody>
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
      labeled docket-review can be sent to Anthropic for analysis and safety review. Edits require new consent.</p>:
      <p>Authorize Anthropic to review the current public text of a {project} issue for analysis and safety review.
        Edits require new consent. AI spending limits still apply.</p>}
    <div className="docket-fields">
      <label>Test issue key<input value={issue} disabled={saving} onChange={e=>setIssue(e.target.value.trim().toUpperCase())}/></label>
      <button disabled={saving || !issue.startsWith(project+"-") || !/^[1-9]\d*$/.test(issue.slice(project.length+1))}
        onClick={()=>void authorize([issue])}>Authorize public snapshot</button>
      {!judging && <button disabled={saving} onClick={()=>void authorize(Array.from({length:8},(_,i)=>project+"-"+(59+i)))}>
        Authorize {project}-59 through {project}-66</button>}
    </div>
    <p role="status">{note}</p></section>;
}

export function ProjectSettings() {
  const {data,busy,run,feedback}=useProject(settings,"settings.view","settings");
  return <>{feedback}{data?.canEdit && <section className="docket-fade agent-settings">
    {data.status && <AnalysisStatus value={data.status} showInventoryHint={data.enabled}/>}
    <section aria-label="Project analysis">
      <div className="analysis-heading"><h3>Project analysis</h3>
        <span className="analysis-mode" data-enabled={data.enabled && !data.paused}>
          {!data.enabled?"Off":data.paused?"Paused":"Enabled"}
        </span>
        <span className="analysis-operation">{data.mode} mode</span>
      </div>
      <div className="docket-tools">
        <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,enabled:!data.enabled})}>
          {data.enabled?"Disable analysis":"Enable analysis"}</button>
        {data.enabled && <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,paused:!data.paused})}>
          {data.paused?"Resume analysis":"Pause analysis"}</button>}
        <button onClick={()=>void run({action:"settings.update",expectedVersion:data.version,mode:data.mode==="manual"?"automatic":"manual"})}>
          {data.mode==="manual"?"Use automatic mode":"Use manual mode"}</button>
      </div>
      <AnalysisScope key={data.version} data={data} run={run}/>
    </section>
    {data.enabled && <Inventory snapshot={data}/>}
    {data.reviewProject && data.enabled && !data.paused && <ReviewConsent project={data.reviewProject} judging={data.judging}/>}
    {data.testControls && <TestEvents/>}
    <section aria-label="Background access">
      <div className="analysis-heading"><h3>Background access</h3>
        {data.projectId && <span>Project ID {data.projectId}</span>}
      </div>
      <p>Allow Docket to read shared issue content under your account for this project. Reauthorize after a stop or policy change.</p>
      <div className="docket-tools">
        <button disabled={!data.enabled || data.paused} onClick={()=>void run({action:"background.set",enabled:true})}>Allow background reads</button>
        <button onClick={()=>void run({action:"background.set",enabled:false})}>Withdraw access</button>
      </div>
    </section>
    {data.policyVersion && <section className="analysis-rules" aria-label="Project rules">
      <ProjectRules provider={data.previewProvider} key={data.policyVersion} version={data.policyVersion} call={hostCall} refresh={()=>void run()}/>
    </section>}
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

/** What each action changes and for whom; shown before it runs. */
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
    {r.evidence?.length?<Evidence row={r}/>:<p>No shared evidence.</p>}
    {followUp}
    <h4>History</h4>
    {value.activity.length===0 && value.decisions.length===0 && <p>No recorded changes.</p>}
    <ul className="docket-list">
      {value.decisions.map(d=><li key={"d"+d.version}><strong>Reviewer · {words(d.action)}</strong>
        <p>{d.reason}</p><p>{person(r,d.reviewerId)} · <EventTime value={d.at}/></p></li>)}
      {value.activity.map((row,i)=><li key={row.id ?? i}><strong>{words(row.change)}</strong>
        <p>{words(row.from)} → {words(row.to)}</p>
        <p><EventTime value={row.at}/> · {ruleText(row.policyVersion)}{row.resultVersion!==undefined && ` · Result v${row.resultVersion}`}</p></li>)}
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
    <div className="waiting-heading"><h2 id="waiting-on-heading">Waiting On</h2>
      {!open && <button disabled={busy} onClick={()=>void run()}>Refresh requests</button>}
    </div>
    {open ? <WaitingOnDetail key={open} requestId={open} onClose={()=>{setOpen(undefined);void run();}}/> : <>
    <div className="waiting-filters">
    <div className="waiting-tabs" role="group" aria-label="Request view">
    {["others","me","team"].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t==="others"?"Waiting on others":t==="me"?"Needs my reply":"Team requests"}</button>)}
    </div>
    <DeadlineZone zone={zone} change={setZone}/>
    </div>
    {feedback}{data && <div className="docket-reveal waiting-groups">{data.length?data.map(group=><section key={tab+group.accountId}>
      {group.accountId && <h3>{tab==="me"?"Requested by":"Waiting on"} {group.displayName ?? group.accountId}</h3>}
      <Requests rows={group.requests} mine={tab==="others"} onOpen={setOpen} groupResponder={tab==="others"?group.accountId:undefined}/>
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
    const label=[event.issueKey,event.deliverable].filter(Boolean).join(" · ") || event.requestId;
    return <li key={event.id ?? i}>
      <strong>{words(event.change)}</strong> · {label}{event.actor==="reviewer" && " · Reviewer"}
      <p>Then · {words(event.from)} → {words(event.to)}</p>
      {event.reason && <p>Reason · {event.reason}</p>}
      <p><EventTime value={event.at}/> · {ruleText(event.policyVersion)}{event.resultVersion!==undefined && ` · Result v${event.resultVersion}`}</p>
      {current!==undefined && <p role="status">Now · {current==="unavailable"?"No longer available":
        current===null?"The request is no longer tracked":words(current.state)}</p>}
      <div className="docket-tools">
        {event.id && onCompare && <button type="button" aria-label={"Compare "+label+" with the current state"}
          onClick={()=>onCompare(event.id!)}>Compare with now</button>}
        {event.issueId && onIssue && <button type="button" aria-label={"Show only the issue of "+label}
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
