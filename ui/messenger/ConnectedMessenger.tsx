import { LoadingSkeleton } from "../components/Skeleton";
import {assignmentText,type Assignment} from "./Assignment";
import { invoke } from "@forge/bridge";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusNote } from "../components/Workspace";
import { CommandHelp, Messenger, type Action, type RoomView } from "./Messenger";

type Snapshot = { scopeKey: string; rooms: RoomView[] };
type Destination = "Skills" | "Knowledge" | "Approval Inbox";
type Proposal = {conclusion:string;uncertainty:string;nextAction:string};
type Result = { ok:boolean; intent?:string; page?:Destination; refreshRequired?:boolean; unconfirmed?:boolean;
  workflow?:{taskId:string;status:string;pending:string[];reportThreadId?:string;assignment?:Assignment;proposals?:Proposal[]} };

// Forge can return a direct response or a resolver envelope.
function body<T>(value: T | { body: T }): T {
  return value && typeof value === "object" && "body" in value ? value.body : value as T;
}

export default function ConnectedMessenger({open}:{open:(page:Destination)=>void}) {
  const client = useQueryClient();
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [selected, setSelected] = useState("");
  const [panel,setPanel]=useState<"/summary"|"/help">();
  const [proposals,setProposals]=useState<Proposal[]>([]);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const ticket = useRef(0);
  const [restoredThread,setRestoredThread]=useState("");

  const reload = useCallback(async (roomId = "", notice = "", expectedScope="", panel?:"/summary"|"/help", drafts:Proposal[]=[], threadId="") => {
    const current = ++ticket.current;
    setFailed(false);
    setSnapshot(undefined);
    setSelected("");
    setProposals([]);
    setNotice("");
    setRestoredThread("");
    setPanel(undefined);
    try {
      const value = body<Snapshot | null>(await invoke("messenger.rooms", {}));
      if (current !== ticket.current) return;
      if (!value?.scopeKey || !Array.isArray(value.rooms) || value.rooms.some(r => r.scopeKey !== value.scopeKey)) {
        client.clear();
        setSnapshot(null);
        return;
      }
      setSnapshot(value);
      setSelected(roomId);
      const refreshed=value.rooms.find(room=>room.id===roomId);
      // Keep only the ID across the permission gap. Never restore an old message or draft.
      if (value.scopeKey===expectedScope && refreshed && (!threadId ||
          (refreshed.canSend && refreshed.messages.some(m=>m.id===threadId && m.command)))) {
        setRestoredThread(threadId);
        setProposals(drafts);
        setNotice(notice);
        if (panel && refreshed.canSend && refreshed.commands.includes(panel)) setPanel(panel);
      }
    } catch {
      if (current !== ticket.current) return;
      client.clear();
      setFailed(true);
    }
  }, [client]);

  useEffect(() => {
    void reload();
    return () => { ticket.current++; };
  }, [reload]);

  async function apply(scopeKey: string, roomId: string, action: Action) {
    const current = ++ticket.current;
    try {
      const result = body<Result>(await invoke("messenger.apply", {
        scopeKey, roomId, requestId: crypto.randomUUID(), action
      }));
      if (current !== ticket.current) return;
      if (result?.ok !== true) throw Error("NOT_AVAILABLE");
      if (result.page && ["Skills","Knowledge","Approval Inbox"].includes(result.page)) {
        open(result.page);
        return;
      }
      const flow=result.workflow;
      const feedback = flow ? "Task "+flow.taskId+" · "+flow.status+" · "+flow.pending.length+" pending steps"
          +(flow.assignment?" · "+assignmentText(flow.assignment):flow.reportThreadId?" · Report to thread "+flow.reportThreadId:"")
        : result.refreshRequired ? "Message stored. Refresh this room after the delivery time to check delivery."
        : result.intent==="/schedule" ? "Message scheduled. Access will be checked again at delivery."
        : result.unconfirmed ? "Message saved. Workflow not confirmed. Check its status before trying again." : "";
      const panel=result.intent==="/summary" || result.intent==="/help" ? result.intent : undefined;
      await reload(roomId,feedback,scopeKey,panel,flow?.proposals,
        action.type==="workflow"?action.messageId:"");
    } catch {
      if (current !== ticket.current) return;
      client.clear();
      setSnapshot(undefined);
      setSelected("");
      setNotice("");
      setFailed(true);
    }
  }

  if (failed) return (
    <>
      <p role="alert">Unable to verify the conversation. Refresh before sending another message.</p>
      <button type="button" onClick={() => void reload()}>Refresh conversations</button>
    </>
  );
  if (snapshot === undefined) return <LoadingSkeleton layout="Messenger">Checking conversations…</LoadingSkeleton>;
  if (!snapshot?.rooms.length) return (
    <>
      <StatusNote title="No conversations available">
        Connect a team or ask your project admin to check your access.
      </StatusNote>
      <button type="button" onClick={() => void reload()}>Refresh conversations</button>
    </>
  );
  const active = snapshot.rooms.find(room => room.id === selected) ?? snapshot.rooms[0] ?? null;
  return (
    <div className="docket-reveal">
      <button type="button" onClick={() => void reload(active?.id)}>Refresh conversations</button>
      {notice && <p role="status">{notice}</p>}
      {proposals.length>0 && <section aria-label="AI proposals">
        <h3>AI drafts for your review</h3>
        {proposals.map((item,index)=><article key={index}>
          <strong>{item.conclusion}</strong>
          <p>Uncertainty · {item.uncertainty}</p>
          <p>Next action · {item.nextAction}</p>
        </article>)}
      </section>}
      {panel==="/help" && active && <CommandHelp room={active} />}
      {panel==="/summary" && active && <section aria-label="Conversation summary">
        <h3>Pinned messages and recent updates</h3>
        {!active.messages.length && <p>No messages yet.</p>}
        {active.messages.filter((m,i,all)=>m.pinned || i>=all.length-3).map(m=>
          <p key={m.id}><strong>{m.author}</strong> {m.text.slice(0,240)}</p>)}
      </section>}
      <Messenger scopeKey={snapshot.scopeKey} rooms={snapshot.rooms} room={active} initialThread={restoredThread}
        onRoom={roomId => void reload(roomId)} onAction={apply} />
    </div>
  );
}
