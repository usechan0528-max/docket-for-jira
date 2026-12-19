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

export function ReleasePanel({ data, busy, onSubmit }: {
  data: Data; busy: boolean; onSubmit: (action: Mutation) => void;
}) {
  const { team, messages } = data;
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
          <ReviewRequest/>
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
          </form>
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
    data={data} busy={busy} onSubmit={request} />;
  if (busy) return <LoadingSkeleton layout="release">Loading private release team…</LoadingSkeleton>;
  return (
    <div>
      <p role="alert">Unable to verify your private team. Reload to check the latest changes.</p>
      <button type="button" onClick={() => void request({ action: "load" })}>Reload private team</button>
    </div>
  );
}

const review=z.object({phase:z.string().optional(),task:z.object({
  taskId:z.string(),state:z.string(),issueKey:z.string().nullable()
})});
function ReviewRequest() {
  const [key,setKey]=useState("");
  const [data,setData]=useState<z.infer<typeof review>>();
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const request=useRef<{issue:string;id:string}>();
  async function load(taskId?:string) {
    if(busy) return;
    const issue=key.trim().toUpperCase();
    if(!request.current || request.current.issue!==issue) request.current={issue,id:crypto.randomUUID()};
    setBusy(true);setFailed(false);setData(undefined);
    try {
      const result=review.parse(await hostCall("release.review",taskId?{action:"review.status",taskId}:
        {action:"review.start",issueKey:issue,idempotencyKey:request.current.id}));
      if(result.task.issueKey!==issue) throw Error("NOT_AVAILABLE");
      setData(result);
    } catch {setFailed(true);} finally {setBusy(false);}
  }
  return <form onSubmit={e=>{e.preventDefault();void load();}}>
    <div className="docket-fields">
      <label>Release issue key <input required disabled={busy} value={key} placeholder="PAY-42"
        onChange={e=>{setKey(e.target.value);setData(undefined);setFailed(false);}}/></label>
      <button className="docket-primary" type="submit" disabled={busy || !key.trim() || !!data}>Start review</button>
      {data && <button type="button" onClick={()=>void load(data.task.taskId)}>Refresh review</button>}
    </div>
    {data && <p role="status">{data.task.issueKey} · {data.phase==="waiting"?"Waiting for model access":data.phase ?? data.task.state}</p>}
    {failed && <p role="alert">Review not confirmed. Check issue access before retrying.</p>}
  </form>;
}
