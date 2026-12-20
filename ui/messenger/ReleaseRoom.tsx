import { boundedRead, useVisibleRead } from "../shell/access";
import { LoadingSkeleton } from "../components/Skeleton";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { MAX_NAME_LENGTH } from "../../src/domain/release-team/preset";
import {hostCall} from "../shell/ProjectPages";
import { AiBadge, ItemList } from "../components/Workspace";

const room = z.object({
  team: z.object({
    teamId: z.string().min(1).nullable(),
    name: z.string().min(1),
    reportFormat: z.enum(["brief", "detailed"]),
    version: z.number().int().positive().nullable()
  }),
  messages: z.array(z.object({
    id: z.string().min(1), text: z.string(), sender: z.enum(["pm", "user"])
  }))
}).refine(({ team, messages }) => team.teamId === null
  ? team.version === null && messages.length === 0 : team.version !== null);

type Data = z.infer<typeof room>;
type Mutation =
  | { action: "save"; name: string; reportFormat: Data["team"]["reportFormat"]; expectedVersion: number | null }
  | { action: "send"; text: string; teamId: string };

export function readReleaseData(raw: unknown): Data | null {
  const value = raw && typeof raw === "object" && "body" in raw ? raw.body : raw;
  const parsed = z.object({ ok: z.literal(true), data: room }).safeParse(value);
  return parsed.success ? parsed.data.data : null;
}

export function ReleasePanel({ data, busy, onSubmit, onDenied }: {
  onDenied?: () => void;
  data: Data; busy: boolean; onSubmit: (action: Mutation) => void;
}) {
  const { team, messages } = data;
  const [checking,setChecking]=useState(false);
  const [name, setName] = useState(team.name);
  const [format, setFormat] = useState(team.reportFormat);
  const [text, setText] = useState("");
  const saved = team.teamId !== null;
  return (
    <div className="release-room" aria-busy={busy}>
      <header><h2>Release Review Team</h2><span className="docket-scope">Private</span></header>
      <p><AiBadge /> PM leads your team with a QA Engineer. Only you can see this chat in this project.</p>
      <p className="empty-copy">{saved ? "Use Start review to request an issue review." : "Model review is unavailable until you create a team."} Messages do not start a review or change Jira.</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (!busy && name.trim()) onSubmit({
          action: "save", name: name.trim(), reportFormat: format, expectedVersion: team.version
        });
      }} className="docket-fields">
        <label>Team name
          <input value={name} maxLength={MAX_NAME_LENGTH} required disabled={busy}
            style={{ display: "block" }} onChange={e => setName(e.target.value)} />
        </label>
        <label>Report format
          <select value={format} disabled={busy}
            style={{ display: "block", minHeight: 32, color: "var(--ds-text)", background: "var(--ds-background-input)" }}
            onChange={e => setFormat(e.target.value === "brief" ? "brief" : "detailed")}>
            <option value="brief">Brief</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>
        <button className={saved ? undefined : "docket-primary"} type="submit" disabled={busy || !name.trim() ||
          (saved && name.trim() === team.name && format === team.reportFormat)}>
          {saved ? "Save changes" : "Create team"}
        </button>
      </form>
      {saved && (
        <>
          <ReviewRequest onDenied={onDenied} onChecking={setChecking}/>
          {!checking && <>
          <ItemList label="Private team chat">
            {messages.map(message => (
              <li key={message.id}>
                <strong>{message.sender === "pm" ? "PM" : "You"}</strong>
                {message.sender === "pm" && <AiBadge />}
                <p style={{ whiteSpace: "pre-wrap" }}>{message.text}</p>
              </li>
            ))}
          </ItemList>
          <form className="docket-fields" onSubmit={event => {
            event.preventDefault();
            if (!busy && team.teamId && text.trim()) {
              onSubmit({ action: "send", teamId: team.teamId, text: text.trim() });
              setText("");
            }
          }}>
            <input aria-label="Private team message" placeholder="Message your team" maxLength={2000} autoComplete="off"
              value={text} disabled={busy} required onChange={e => setText(e.target.value)} />
            <button type="submit" disabled={busy || !text.trim()}>Send message</button>
          </form></>}
        </>
      )}
    </div>
  );
}

export function ReleaseRoom() {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(true);
  const pending = useRef(false);
  const generation = useRef(0);
  const request = useCallback(async (action: Mutation | { action: "load" }) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const current = ++generation.current;
    try {
      const { invoke } = await import("@forge/bridge");
      if (current !== generation.current) return;
      const response = await invoke("release.room", action.action === "load" ? action :
        { ...action, idempotencyKey: crypto.randomUUID() });
      if (current === generation.current) setData(readReleaseData(response));
    } catch {
      if (current === generation.current) setData(null);
    } finally {
      if (current === generation.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    void request({ action: "load" });
    return () => { generation.current++; pending.current = false; };
  }, [request]);

  if (data) return <ReleasePanel key={JSON.stringify([data.team.teamId, data.team.version])}
    data={data} busy={busy} onSubmit={request} onDenied={()=>{
      generation.current++;pending.current=false;setBusy(false);setData(null);
    }} />;
  if (busy) return <LoadingSkeleton layout="release">Loading private release team…</LoadingSkeleton>;
  return (
    <div>
      <p role="alert">Unable to verify your private team. Reload to check the latest changes.</p>
      <button type="button" onClick={() => void request({ action: "load" })}>Reload private team</button>
    </div>
  );
}

const stage=z.object({status:z.string(),attempts:z.number(),failure:z.string().optional(),retryable:z.boolean().optional()});
const review=z.object({phase:z.string().optional(),
  authorization:z.object({canAuthorize:z.boolean().optional(),teamId:z.string(),projectId:z.string(),issueId:z.string()}).optional(),
  task:z.object({
    taskId:z.string(),state:z.string(),issueKey:z.string().nullable(),version:z.number().optional(),
    reportId:z.string().nullable().optional(),modelCalls:z.number().optional(),
    stages:z.object({qa:stage,pm:stage}).optional(),actions:z.array(z.string()).optional()
  })});
const citation=z.object({quote:z.string(),link:z.string(),authorId:z.string(),createdAt:z.string(),relation:z.string()});
const item=z.object({itemId:z.string(),kind:z.string(),deliverable:z.string(),state:z.string(),
  link:z.string(),citations:z.array(citation),question:z.string().nullable()});
const report=z.object({
  reportId:z.string(),issueKey:z.string(),issueLink:z.string(),readiness:z.string(),reasons:z.array(z.string()),
  summary:z.string().nullable(),qaFailure:z.string().optional(),
  qa:z.object({verdict:z.string(),counts:z.object({tests:z.number(),materials:z.number()}),
    tests:z.array(item).optional(),materials:z.array(item).optional()}).nullable(),
  unresolved:z.array(item),resolved:z.array(item).optional(),createdAt:z.string(),
  freshness:z.object({status:z.string(),label:z.string().nullable()})
});
type Review=z.infer<typeof review>;
type Report=z.infer<typeof report>;

const FAILURES:Record<string,string>={
  source_incomplete:"Some Jira content could not be read",not_available:"The issue is no longer available",
  budget_held:"A usage limit was reached",model_error:"The model did not respond",
  invalid_output:"The result did not pass validation",call_limit:"This review reached its call limit",
  interrupted:"The step stopped before it finished"
};
const STAGE:Record<string,string>={pending:"Not started",running:"Working",done:"Done",failed:"Failed",blocked:"Not run"};
const READINESS:Record<string,string>={ready:"Ready",not_ready:"Not ready",cannot_verify:"Cannot verify"};
const PHASE:Record<string,string>={waiting:"Waiting for model access",working:"Working",done:"Completed",
  partial:"Partly failed"};
const plain=(value:string)=>value.replaceAll("_"," ");

async function openInJira(link:string) {
  // Only site-relative issue links built by the server are followed.
  if(!/^\/browse\/[A-Z][A-Z0-9_]*-\d+(\?focusedCommentId=[\w%.-]+)?$/.test(link)) return;
  const {router}=await import("@forge/bridge");
  await router.open(link);
}

function Items({label,rows}:{label:string;rows:Report["unresolved"]}) {
  if(!rows.length) return null;
  return <section aria-label={label}><h4>{label} ({rows.length})</h4>
    <ul className="docket-list">{rows.map(row=><li key={row.itemId}>
      <strong>{row.deliverable}</strong>
      <div className="request-meta"><span className="docket-scope">{plain(row.state)}</span><span>{row.kind}</span></div>
      {row.question && <p>{row.question}</p>}
      {row.citations.map((c,i)=><blockquote key={i}>{c.quote}
        <footer>{c.authorId} <time dateTime={c.createdAt}>{c.createdAt}</time> · {plain(c.relation)}{" "}
          <button type="button" onClick={()=>void openInJira(c.link)}>Open source in Jira</button></footer>
      </blockquote>)}
    </li>)}</ul>
  </section>;
}

export function ReviewStatus({data,report,busy,onAction}:{data:Review;report?:Report;busy:boolean;
  onAction:(action:"refresh"|"retry"|"resume"|"report"|"authorize")=>void}) {
  const {task,phase}=data;
  const label=PHASE[phase ?? task.state] ?? plain(phase ?? task.state);
  const retry=task.actions?.find(a=>a==="retry_qa" || a==="retry_pm");
  return <section aria-label="Release review status">
    <p role="status">{task.issueKey} · {label}</p>
    {task.stages && <ul className="docket-list">{(["qa","pm"] as const).map(role=>{
      const s=task.stages![role];
      return <li key={role}><strong>{role==="qa"?"QA Engineer check":"PM report"}</strong>
        <div className="request-meta"><span className="docket-scope">{STAGE[s.status] ?? plain(s.status)}</span>
          <span>Attempts {s.attempts}</span></div>
        {s.failure && <p>{FAILURES[s.failure] ?? plain(s.failure)}.{s.retryable===false && " This step cannot be retried."}</p>}
      </li>;
    })}</ul>}
    {task.modelCalls!==undefined && <p>Model attempts in this review · {task.modelCalls}</p>}
    <div className="docket-tools">
      <button type="button" disabled={busy} onClick={()=>onAction("refresh")}>Refresh review</button>
      {phase==="waiting" && data.authorization?.canAuthorize && <button type="button" disabled={busy}
        onClick={()=>onAction("authorize")}>Allow Anthropic to review this public test issue for QA and PM</button>}
      {phase==="waiting" && <button type="button" disabled={busy} onClick={()=>onAction("resume")}>Check model access again</button>}
    {phase==="working" && <button type="button" disabled={busy} onClick={()=>onAction("resume")}>Recover a stalled review</button>}
      {retry && <button type="button" disabled={busy} onClick={()=>onAction("retry")}>
        {retry==="retry_qa"?"Retry QA check":"Retry PM report"}</button>}
      {task.reportId && <button type="button" disabled={busy} onClick={()=>onAction("report")}>Open report</button>}
    </div>
    {phase==="waiting" && data.authorization && <details><summary>Authorization details</summary>
      <p>An operator needs these identifiers to authorize this review. They are not secrets.</p>
      <p>Team {data.authorization.teamId} · Project {data.authorization.projectId} · Issue {data.authorization.issueId}</p>
    </details>}
    {report && <section aria-label="Release review report">
      <h3>Release review · {report.issueKey} · {READINESS[report.readiness] ?? plain(report.readiness)}</h3>
      {report.freshness.label && <p role="alert">{report.freshness.label}</p>}
      {report.reasons.length>0 && <p>Reasons · {report.reasons.map(plain).join(", ")}</p>}
      {report.qa ? <p>QA verdict · {report.qa.verdict} · {report.qa.counts.tests} test result(s) · {report.qa.counts.materials} material(s)</p>
        : <p>No QA result is available{report.qaFailure?` (${(FAILURES[report.qaFailure] ?? plain(report.qaFailure)).toLowerCase()})`:""}, so no evidence is reported.</p>}
      {report.summary && <p style={{whiteSpace:"pre-wrap"}}><AiBadge/> {report.summary}</p>}
      <Items label="Unresolved" rows={report.unresolved}/>
      <Items label="Resolved" rows={report.resolved ?? []}/>
      <button type="button" onClick={()=>void openInJira(report.issueLink)}>Open {report.issueKey} in Jira</button>
    </section>}
  </section>;
}

function ReviewRequest({onDenied,onChecking}:{onDenied?:()=>void;onChecking:(busy:boolean)=>void}) {
  const [key,setKey]=useState("");
  const [data,setData]=useState<Review>();
  const [shown,setShown]=useState<Report>();
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState("");
  const request=useRef<{issue:string;id:string}>();
  const retry=useRef<{version:number;id:string}>();
  const generation=useRef(0);
  useEffect(()=>()=>{ generation.current++; },[]);
  const verify=useCallback(async()=>{
    if(!data || busy) return;
    const current=generation.current;
    const task=data.task;
    try {
      if(shown){
        const latest=report.parse(await boundedRead(hostCall("release.review",{action:"report.open",reportId:shown.reportId})));
        if(current!==generation.current) return;
        if(latest.reportId!==task.reportId || latest.issueKey!==task.issueKey) throw Error("NOT_AVAILABLE");
        setShown(latest);
      } else {
        const latest=review.parse(await boundedRead(hostCall("release.review",{action:"review.status",taskId:task.taskId})));
        if(current!==generation.current) return;
        if(latest.task.taskId!==task.taskId || latest.task.issueKey!==task.issueKey) throw Error("NOT_AVAILABLE");
        setData(latest);
      }
    } catch {
      if(current!==generation.current) return;
      setData(undefined);setShown(undefined);setKey("");onDenied?.();
    }
  },[data,busy,shown,onDenied]);
  useVisibleRead(verify,!!data && !busy);
  async function load(action:"start"|"refresh"|"retry"|"resume"|"report"|"authorize") {
    if(busy) return;
    generation.current++;
    const issue=key.trim().toUpperCase();
    if(!request.current || request.current.issue!==issue) request.current={issue,id:crypto.randomUUID()};
    setBusy(true);onChecking(true);setShown(undefined);setFailed("");
    try {
      const task=data?.task;
      if(action==="report") {
        if(!task?.reportId) return;
        const opened=report.parse(await hostCall("release.review",{action:"report.open",reportId:task.reportId}));
        if(opened.issueKey!==issue || opened.reportId!==task.reportId) throw Error("NOT_AVAILABLE");
        setShown(opened);
        return;
      }
      let payload:Record<string,unknown>;
      if(action==="start" || !task) payload={action:"review.start",issueKey:issue,idempotencyKey:request.current.id};
      else if(action==="retry") {
        // One key per task version: a double click retries the failed step once.
        if(task.version===undefined) return;
        if(retry.current?.version!==task.version) retry.current={version:task.version,id:crypto.randomUUID()};
        payload={action:"review.retry",taskId:task.taskId,expectedVersion:task.version,idempotencyKey:retry.current.id};
      } else if(action==="authorize") payload={action:"review.resume",taskId:task.taskId,authorize:true};
      else payload={action:action==="resume"?"review.resume":"review.status",taskId:task.taskId};
      const raw=await hostCall("release.review",payload);
      // A retry answers with the task alone; start and status wrap it.
      const result=review.parse(action==="retry"?{task:raw}:raw);
      if(result.task.issueKey!==issue) throw Error("NOT_AVAILABLE");
      setData(result);setShown(undefined);
    } catch(e) {
      setData(undefined);
      if(!(e instanceof Error && ["BUDGET_HELD","STOPPED"].includes(e.message))) onDenied?.();
      setFailed(e instanceof Error && e.message==="BUDGET_HELD"?"This step reached a usage or retry limit.":
        e instanceof Error && e.message==="STOPPED"?"Execution is stopped.":
        "Review not confirmed. Check issue access before retrying.");
    } finally {setBusy(false);onChecking(false);}
  }
  return <form onSubmit={e=>{e.preventDefault();void load("start");}}>
    <div className="docket-fields">
      <label>Release issue key <input required disabled={busy} value={key} placeholder="PAY-42"
        onChange={e=>{generation.current++;setKey(e.target.value);setData(undefined);setShown(undefined);setFailed("");}}/></label>
      <button className="docket-primary" type="submit" disabled={busy || !key.trim() || !!data}>Start review</button>
    </div>
    {data && !busy && <ReviewStatus data={data} report={shown} busy={busy} onAction={action=>void load(action)}/>}
    {failed && <p role="alert">{failed}</p>}
  </form>;
}
