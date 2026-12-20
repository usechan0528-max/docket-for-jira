import { LoadingSkeleton } from "../components/Skeleton";
import {assignmentText,type Assignment} from "./Assignment";
import { invoke } from "@forge/bridge";
import { useQueryClient } from "@tanstack/react-query";
import { boundedRead, RevokeAccess, useVisibleRead } from "../shell/access";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { StatusNote } from "../components/Workspace";
import { CommandHelp, Messenger, type Action, type RoomView } from "./Messenger";

type Snapshot = { scopeKey: string; rooms: RoomView[] };
type Destination = "Skills" | "Knowledge" | "Approval Inbox";
type Proposal = {conclusion:string;uncertainty:string;nextAction:string};
type ReloadOptions = {
  notice?:string; expectedScope?:string; panel?:"/summary"|"/help"; drafts?:Proposal[];
  threadId?:string; readOnly?:boolean;
};
type Result = { ok:boolean; intent?:string; page?:Destination; refreshRequired?:boolean; replyUnavailable?:boolean; unconfirmed?:boolean;report?:string;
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
  const [consent,setConsent]=useState("");
  const ticket = useRef(0);
  const [restoredThread,setRestoredThread]=useState("");

  const reload = useCallback(async (roomId = "", options:ReloadOptions = {}) => {
    const {notice="",expectedScope="",panel,drafts=[],threadId="",readOnly=false}=options;
    const current = ++ticket.current;
    setFailed(false);
    setSnapshot(undefined);
    setSelected("");
    setProposals([]);
    setNotice("");
    setRestoredThread("");
    setPanel(undefined);
    try {
      const value = body<Snapshot | null>(await invoke("messenger.rooms", readOnly?{readOnly:true}:{}));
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

  const revoke=useContext(RevokeAccess);
  const verify=useCallback(async()=>{
    if(!snapshot) return;
    const current=ticket.current;
    try {
      const fresh=body<Snapshot|null>(await boundedRead(invoke("messenger.rooms",{readOnly:true})));
      if(current!==ticket.current) return;
      if(!fresh || fresh.scopeKey!==snapshot.scopeKey || fresh.rooms.some(r=>r.scopeKey!==fresh.scopeKey)) return revoke();
      // A room grant can survive the loss of a single Jira source. Discard
      // threads, quotes and draft state if an old projection is no longer safe.
      for(const {messages,...grant} of snapshot.rooms){
        const room=fresh.rooms.find(r=>r.id===grant.id);
        if(!room) return revoke();
        const {messages:next,...permissions}=room;
        const byId=new Map(next.map(message=>[message.id,message]));
        if(JSON.stringify(grant)!==JSON.stringify(permissions) ||
          messages.some(message=>JSON.stringify(message)!==JSON.stringify(byId.get(message.id)))) return revoke();
      }
      if(JSON.stringify(snapshot)!==JSON.stringify(fresh)) setSnapshot(fresh);
    } catch {
      if(current===ticket.current) revoke();
    }
  },[snapshot,revoke]);
  useVisibleRead(verify,!!snapshot?.rooms.length);

  async function apply(scopeKey: string, roomId: string, action: Action) {
    const current = ++ticket.current;
    const relay=action.type==="send" && !!action.relayCode;
    let awaitingRelay=false;
    try {
      const requestId=crypto.randomUUID();
      awaitingRelay=relay;
      let result = body<Result>(await invoke("messenger.apply", {
        scopeKey, roomId, requestId,
        action:action.type==="send" && consent ? {...action,consent} : action
      }));
      if (current !== ticket.current) return;
      awaitingRelay=false;
      if (result?.ok !== true) throw Error("NOT_AVAILABLE");
      if(action.type==="send" && action.teamReport && consent){
        for(const stage of ["pm","deliver"]){
          if(result.report!==stage) break;
          setNotice(stage==="pm"?"QA finished. PM is reviewing the findings.":"Saving your private report…");
          result=body<Result>(await invoke<Result>("messenger.apply",{
            scopeKey,roomId,requestId,action:{type:"continue-review",stage,consent}
          }).catch(()=>({ok:false})));
          if(current!==ticket.current) return;
          if(!result?.ok){
            result={ok:true,replyUnavailable:true};
            break;
          }
        }
      }
      if (result.page && ["Skills","Knowledge","Approval Inbox"].includes(result.page)) {
        open(result.page);
        return;
      }
      const flow=result.workflow;
      const feedback = flow ? "Task "+flow.taskId+" · "+flow.status+" · "+flow.pending.length+" pending steps"
          +(flow.assignment?" · "+assignmentText(flow.assignment):flow.reportThreadId?" · Report to thread "+flow.reportThreadId:"")
        : result.report==="delivered" ? "Your PM + QA report is ready. Open Report inbox to read it."
        : result.report==="held" ? "Your report is on hold. Delivery will be checked again."
        : result.report || (result.replyUnavailable && action.type==="send" && action.teamReport) ?
          "Message saved. Report delivery could not be confirmed. Check Report inbox, reporting settings and room access."
        : result.replyUnavailable ? "Message saved. One or more AI replies are unavailable. Check room access and model limits."
        : result.refreshRequired ? "Message stored. Reopen this room after the delivery time to check delivery."
        : result.intent==="/schedule" ? "Message scheduled. Access will be checked again at delivery."
        : result.unconfirmed ? "Message saved. Workflow not confirmed. Check its status before trying again." : "";
      const panel=result.intent==="/summary" || result.intent==="/help" ? result.intent : undefined;
      await reload(roomId,{
        notice:feedback,expectedScope:scopeKey,panel,drafts:flow?.proposals,
        threadId:action.type==="workflow" ? action.messageId : relay ? flow?.reportThreadId : "",
        readOnly:relay || action.type==="workflow"
      });
    } catch {
      if (current !== ticket.current) return;
      client.clear();
      // The message and queue entry can commit before the bridge times out.
      // Reconcile once through a fresh authorized read. Never replay the write.
      if(awaitingRelay) return reload(roomId,{
        notice:"Delivery could not be confirmed. Check the original task and Report inbox before sending again.",
        expectedScope:scopeKey,readOnly:true
      });
      setSnapshot(undefined);
      setSelected("");
      setNotice("");
      setFailed(true);
    }
  }

  if (failed) return (
    <>
      <p role="alert">Unable to verify the conversation. Reopen Messenger before sending another message.</p>
    </>
  );
  if (snapshot === undefined) return <LoadingSkeleton layout="Messenger">Checking conversations…</LoadingSkeleton>;
  if (!snapshot?.rooms.length) return (
    <>
      <StatusNote title="No conversations available">
        Connect a team or ask your project admin to check your access.
      </StatusNote>
    </>
  );
  const active = snapshot.rooms.find(room => room.id === selected) ?? snapshot.rooms[0] ?? null;
  return (
    <div className="docket-reveal">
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
        consent={consent} onConsent={setConsent}
        onRoom={roomId => {setConsent("");void reload(roomId);}} onAction={apply} />
    </div>
  );
}
