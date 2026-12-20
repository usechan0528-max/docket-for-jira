import React, { useState } from "react";
import { validCommandInput, MESSENGER_COMMANDS, type MessengerCommand } from "../../src/domain/messenger";
import { AiBadge, Confirmation } from "../components/Workspace";
import "./messenger.css";

const levels = ["Summary", "Progress", "Detailed"] as const;
type Level = typeof levels[number];
type Message = {
  details?: {uncertainty:string;nextAction:string;sources:string[]};
  sentAt?:number; command?: MessengerCommand; id: string; text: string; author: string; ai: boolean; level: Level; parentId?: string;
  quote?: string; pinned?: boolean; references?: string[];
};
type Channel = {
  id: string; scopeKey: string; title: string; kind: "dm" | "team" | "project" | "meeting";
};

// Only server-filtered labels and public message projections belong here.
// Rotate scopeKey on identity, deployment, permission or connection changes.
export type RoomView = Channel & {
  teamReport?:boolean;
  relay?:{names:string[];code:string};
  replyAccess?: {code:string;enabled:boolean;consentRequired?:boolean};
  messages: Message[]; canSend: boolean; canPin?: boolean;
  commands: readonly MessengerCommand[]; mentions: string[];
  references: { id: string; label: string; kind: "attachment" | "task" | "issue" }[];
  forwardTargets?: { id: string; label: string; recipients: { id: string; name: string }[] }[];
};

type Draft = { text: string; reference?: string; parentId?: string; quoteId?: string; scheduledAt?: string };
export type Action =
  | { type: "send"; message: NonNullable<ReturnType<typeof composeMessage>>; teamReport?:true;relayCode?:string }
  | { type:"workflow"; messageId:string; event:string | {type:string} }
  | { type: "pin"; messageId: string; pinned: boolean }
  | { type: "save-skill"; messageId: string }
  | { type: "forward"; messageId: string; destinationId: string; recipients: string[]; excerpt: string };

type Props = {
  initialThread?: string;
  scopeKey: string; room: RoomView | null; rooms: Channel[];
  consent?:string; onConsent?:(code:string)=>void;
  onRoom: (roomId: string) => void;
  onAction: (scopeKey: string, roomId: string, action: Action) => Promise<void>;
};

export function roomKey(room: Channel) {
  return JSON.stringify([room.scopeKey, room.id]);
}

export function visibleMessages(room: RoomView, level: Level, search: string) {
  const query = search.trim().toLowerCase();
  const eligible = room.messages.filter(m => levels.includes(m.level) &&
    levels.indexOf(m.level) <= levels.indexOf(level));
  const matches = new Set(eligible.filter(m => m.text.toLowerCase().includes(query))
    .map(m => m.parentId ?? m.id));
  return eligible.filter(m => !m.parentId && matches.has(m.id));
}

function allowedCommands(room: RoomView) {
  return MESSENGER_COMMANDS.filter(command => room.commands.includes(command));
}

const descriptions: Record<MessengerCommand, string> = {
  "/task": "Ask an agent to help with a task.",
  "/assign": "Delegate work. For a weekly task, try @qa PAY-142 every Monday 10:00 KST verify report link.",
  "/status": "Reply to a task to check its progress.",
  "/schedule": "Write a message and set the delivery date and time.",
  "/stop": "Reply to pause a meeting or cancel a task or report.",
  "/meeting": "Start a discussion with the agents you mention.",
  "/review": "Ask agents to review your request.",
  "/report": "Request a private draft. Start with High for a leader review or Normal for a batch.",
  "/summary": "Show pinned messages and recent updates.",
  "/skill": "Open Skills.",
  "/remember": "Open Knowledge.",
  "/approval": "Open the approval inbox.",
  "/help": "Show commands available in this conversation."
};

export function CommandHelp({room}: {room: RoomView}) {
  if (!room.canSend || !room.commands.includes("/help")) return null;
  return <section aria-label="Command help">
    <h3>Available commands</h3>
    <ul>{allowedCommands(room).map(command => (
      <li key={command}><strong>{command}</strong> {descriptions[command]}</li>
    ))}</ul>
  </section>;
}

export function composeMessage(room: RoomView, draft: Draft) {
  const text = draft.text.trim();
  if (!room.canSend || !text || text.length > 12000) return null;
  const command = text.split(/\s+/)[0];
  if (text.startsWith("/") && !allowedCommands(room).some(c => c === command)) return null;
  if (!validCommandInput(text,draft.parentId,!!draft.scheduledAt)) return null;
  const ref = room.references.find(r => r.id === draft.reference);
  if (draft.reference && !ref) return null;
  if (draft.parentId && !room.messages.some(m => m.id === draft.parentId && !m.parentId)) return null;
  if (draft.quoteId && !room.messages.some(m => m.id === draft.quoteId)) return null;
  if (draft.scheduledAt && !(Date.parse(draft.scheduledAt) > Date.now())) return null;
  return { text, threadId: draft.parentId, quoteId: draft.quoteId,
    refs: ref ? [{ kind: ref.kind, id: ref.id }] : [],
    sendAt: draft.scheduledAt ? Date.parse(draft.scheduledAt) : undefined };
}

export function Messenger({ room, rooms, scopeKey, onRoom, onAction, initialThread,consent,onConsent }: Props) {
  const channels = rooms.filter(item => item.scopeKey === scopeKey);
  const active = room && channels.some(item => roomKey(item) === roomKey(room)) ? room : null;
  return (
    <div className="docket messenger">
      <div className="messenger-grid">
        <nav aria-label="Conversations">
          <h2>Messenger</h2>
          {channels.map(item => (
            <button key={item.id} type="button" aria-current={item.id === active?.id ? "page" : undefined}
              onClick={() => onRoom(item.id)}>
              {item.kind === "dm" && <AiBadge />} {item.title}
            </button>
          ))}
        </nav>
        {active ? <Conversation key={JSON.stringify([roomKey(active), active.canSend])} room={active} consent={consent} onConsent={onConsent} onAction={onAction} initialThread={initialThread} /> :
          <p role="status">Select an available conversation.</p>}
      </div>
    </div>
  );
}

function AuthorMessage({message,open,selected,opener}:{
  message:Message; open?:()=>void; selected?:boolean; opener?:React.Ref<HTMLDivElement>;
}) {
  return (
    <article>
      <div {...(open ? {
        className:"thread-message",role:"button",tabIndex:0,ref:opener,"aria-pressed":selected,
        onClick:open,onKeyDown:(event:React.KeyboardEvent)=>{
          if(event.key==="Enter" || event.key===" "){ event.preventDefault();open(); }
        }
      } : {})}>
      <strong>{message.author}</strong> {message.ai && <AiBadge />}
      {message.sentAt!==undefined && Number.isFinite(new Date(message.sentAt).getTime()) &&
        <time dateTime={new Date(message.sentAt).toISOString()} title={new Date(message.sentAt).toLocaleString("en")}>
          {new Date(message.sentAt).toLocaleTimeString("en",{hour:"numeric",minute:"2-digit"})}
        </time>}
      {message.pinned && <span className="docket-scope">Pinned</span>}
      {message.quote && <blockquote>{message.quote}</blockquote>}
      <p>{message.text}</p>
      </div>
      {message.ai && (message.details || message.references?.length) ? (
        <details className="reply-details" onToggle={event=>{
          if(event.currentTarget.open) event.currentTarget.scrollIntoView({block:"nearest"});
        }}>
          <summary>Details &amp; sources</summary>
          {message.details && <>
            <p><strong>What’s uncertain</strong> {message.details.uncertainty}</p>
            <p><strong>Next step</strong> {message.details.nextAction}</p>
            {message.details.sources.length>0 && <>
              <strong>Conversation excerpts</strong>
              {message.details.sources.map((text,i)=><blockquote key={i}>{text}</blockquote>)}
            </>}
          </>}
          {message.references?.map(label => <small key={label}>{label}</small>)}
        </details>
      ) : message.references?.map(label => <small key={label}>{label}</small>)}
    </article>
  );
}

const useTimelineLayout=typeof window==="undefined" ? React.useEffect : React.useLayoutEffect;

function Conversation({ room, onAction, initialThread,consent,onConsent }: Pick<Props,"consent"|"onConsent"> & { room: RoomView; onAction: Props["onAction"]; initialThread?:string }) {
  const [level, setLevel] = useState<Level>("Progress");
  const [search, setSearch] = useState("");
  const [selected, select] = useState(initialThread ?? "");
  const [draft, setDraft] = useState<Draft>({ text: "" });
  const [targetId, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const messages = visibleMessages(room, level, search);
  const timeline=React.useRef<HTMLOListElement>(null);
  const following=React.useRef(true);
  useTimelineLayout(()=>{
    const list=timeline.current;
    if(list && following.current && !search) list.scrollTop=list.scrollHeight;
  },[messages.at(-1)?.id,search,level]);
  const opener = React.useRef<HTMLDivElement | null>(null);
  const thread = React.useRef<HTMLElement>(null);
  const closeThread = () => {
    select("");
    opener.current?.focus();
  };
  const current = messages.find(message => message.id === selected);
  React.useEffect(() => {
    if (initialThread && current?.id===initialThread) thread.current?.focus();
  },[initialThread,current?.id]);
  const recipient = room.forwardTargets?.find(target => target.id === targetId);
  const editor=React.useRef<HTMLTextAreaElement>(null);
  const listId=React.useId();
  const [cursor,setCursor]=useState(-1);
  const [choice,setChoice]=useState(0);
  const prefix=cursor<0 ? "" : draft.text.slice(0,cursor).match(/(?:^|\s)(@[^@\n]*)$/)?.[1]??"";
  const names=prefix ? room.mentions.filter(name=>name.toLowerCase().startsWith(prefix.toLowerCase())) : [];
  const activeIndex=choice<names.length?choice:0;
  const slash=draft.text.trimStart().startsWith("/");
  const message=slash ? null : composeMessage(room,draft);
  const relay=room.kind==="team" && room.commands.includes("/assign") ? room.relay : undefined;
  const assignment=relay && message && !message.threadId && !message.quoteId && !message.sendAt &&
    !message.refs.length && !/(?:^|\s)(?:@|strategy=|mode=)/.test(message.text) ?
    composeMessage(room,{text:"/assign strategy=relay @leader "+relay.names.slice(1).map(n=>"@"+n).join(" ")+" "+message.text}) : null;
  function insertMention(name:string) {
    const before=draft.text.slice(0,cursor-prefix.length);
    const after=draft.text.slice(cursor);
    const start=before+name+(/^[,.:;!?]/.test(after)?"":" ");
    setDraft({...draft,text:start+after.trimStart()});
    setCursor(-1);
    requestAnimationFrame(()=>{
      editor.current?.focus();
      editor.current?.setSelectionRange(start.length,start.length);
    });
  }
  React.useEffect(()=>{
    if(names.length) document.getElementById(listId+"-"+activeIndex)?.scrollIntoView({block:"nearest"});
  },[listId,activeIndex,names.length]);
  const commands = allowedCommands(room);

  async function act(action: Action) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onAction(room.scopeKey, room.id, action);
      if (action.type === "send") setDraft({ text: "" });
      if (action.type === "forward") setTarget("");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section aria-label="Conversation">
        <header>
          <h2>{room.title}</h2>
          <span className="docket-scope">{room.kind === "project" ? "Project" :
            room.kind === "dm" ? "Direct" : room.kind === "meeting" ? "Meeting" : "Team"}</span>
        </header>
        {room.replyAccess?.consentRequired ? <label>
          <input type="checkbox" checked={room.replyAccess.code===consent} disabled={busy || !room.replyAccess.enabled}
            onChange={event=>onConsent?.(event.target.checked ? room.replyAccess!.code : "")}/>
          {" "}Allow AI replies in this room
          <small>Send up to 10 recent opted-in messages from this conversation to Anthropic. No Jira references or attachments.</small>
        </label> : room.replyAccess && <details>
          <summary>{room.replyAccess.enabled ? "AI replies on" : relay ? "Automatic replies off" : "AI replies off"}</summary>
          <p>{room.replyAccess.enabled ? "Recent plain messages in this room are sent to Anthropic for replies." :
            relay ? "Send saves your message without an AI reply. You can still delegate a task with your confirmation." :
            "Messages are saved. An operator must enable AI replies for this room."}</p>
          <small>Room reference <code style={{overflowWrap:"anywhere"}}>{room.replyAccess.code}</code></small>
        </details>}
        <div className="docket-tools">
          <input aria-label="Search conversation" type="search" placeholder="Search messages"
            value={search} onChange={e => setSearch(e.target.value)} />
          <select aria-label="Message detail" value={level} onChange={e => setLevel(e.target.value as Level)}>
            {levels.map(name => <option key={name}>{name}</option>)}
          </select>
        </div>
        <ol aria-label="Messages" className="docket-list" ref={timeline} onScroll={event=>{
          const list=event.currentTarget;
          following.current=list.scrollHeight-list.scrollTop-list.clientHeight<36;
        }}>
          {messages.map(m => (
            <li key={m.id}>
              <AuthorMessage message={m} selected={m.id===current?.id}
                opener={m.id===current?.id ? opener : undefined}
                open={()=>{
                  select(m.id);
                  setTarget("");
                  requestAnimationFrame(()=>thread.current?.focus());
                }}/>
            </li>
          ))}
        </ol>
        {!messages.length && <p>No messages to show.</p>}
        {failed && <p role="alert">Request failed. Check your access before trying again.</p>}
        {room.canSend ? (
          <form onSubmit={event => { event.preventDefault(); if (message) void act({ type: "send", message }); }}>
            <fieldset disabled={busy}>
              {(draft.parentId || draft.quoteId) && (
                <button type="button" onClick={() => setDraft({ ...draft, parentId: undefined, quoteId: undefined })}>
                  {draft.parentId ? "Cancel reply" : "Remove quote"}
                </button>
              )}
              <div className="message-compose">
                {!!names.length && <div role="listbox" id={listId} aria-label="Mention suggestions" className="mention-options">
                  {names.map((name,index)=><div role="option" key={name} id={listId+"-"+index}
                    aria-selected={index===activeIndex} onMouseDown={event=>event.preventDefault()}
                    onClick={()=>insertMention(name)}>{name}</div>)}
                </div>}
                <textarea ref={editor} rows={2} aria-label="Message" value={draft.text} placeholder="Write a message or type @ to mention"
                  aria-autocomplete="list" aria-controls={names.length?listId:undefined}
                  aria-activedescendant={names.length?listId+"-"+activeIndex:undefined}
                  onBlur={()=>setCursor(-1)}
                  onClick={e=>{setCursor(e.currentTarget.selectionStart);setChoice(0);}}
                  onChange={e=>{setDraft({...draft,text:e.target.value});setCursor(e.target.selectionStart);setChoice(0);}}
                  onKeyDown={e=>{
                    if(e.nativeEvent.isComposing) return;
                    if(names.length && ["ArrowUp","ArrowDown","Enter","Escape"].includes(e.key)){
                      e.preventDefault();
                      if(e.key==="Enter") insertMention(names[activeIndex]!);
                      else if(e.key==="Escape") setCursor(-1);
                      else setChoice((activeIndex+(e.key==="ArrowDown"?1:-1)+names.length)%names.length);
                    } else if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) setCursor(-1);
                    else if(e.key==="Enter" && !e.shiftKey && message){
                      e.preventDefault();
                      void act({type:"send",message});
                    }
                  }}/>
                <button type="submit" className="docket-primary" disabled={!message}>Send</button>
              </div>
              {slash && <p role="status">Slash commands are unavailable in chat.</p>}
              {relay && !slash && <div className="docket-tools">
                <small>Delegate in order via Anthropic · {relay.names.join(" → ")} · Results in Report inbox</small>
                {assignment ? <Confirmation title="Delegate this task?" trigger="Delegate in order" confirm="Allow and delegate"
                  onConfirm={()=>void act({type:"send",message:assignment,relayCode:relay.code})}>
                  <p>Anthropic receives this request and each agent’s findings for the next review.</p>
                  <p>{relay.names.join(" → ")}</p>
                  <blockquote>{message?.text}</blockquote>
                  <p>Open the task to check progress. Only you can read the combined report in Report inbox.</p>
                </Confirmation> : <>
                  <button type="button" disabled>Delegate in order</button>
                  <small>Write a new message without mentions or attachments.</small>
                </>}
              </div>}
              {room.teamReport && room.kind==="team" && room.replyAccess?.enabled && !slash && <div className="docket-tools">
                <button type="button" disabled={!message || message.threadId!==undefined || message.quoteId!==undefined ||
                  room.replyAccess.code!==consent || /(?:^|\s)@/.test(draft.text)}
                  onClick={()=>{if(message) void act({type:"send",message,teamReport:true});}}>
                  Request PM + QA report
                </button>
                <small>Allow AI replies and write a new message without mentions. Anthropic reviews this message as QA,
                  then as PM with the QA findings. Only you can read the report in Report inbox.</small>
              </div>}
              {!slash && draft.text.trim() && !message && <p role="alert">Check the message and try again.</p>}
            </fieldset>
          </form>
        ) : <p>Read only</p>}
      </section>
      <aside aria-label="Thread" tabIndex={-1} ref={thread} data-open={!!current}
        onKeyDown={event => {
          if (event.key === "Escape" && current && !event.currentTarget.querySelector("dialog[open]")) closeThread();
        }}>
        <header><h2>Thread</h2>
          {current && <button type="button" onClick={closeThread}>Close</button>}
        </header>
        {!current ? <p>Select a message to see replies and evidence.</p> : (
          <>
            <AuthorMessage message={current} />
            {room.messages.filter(m => m.parentId === current.id).map(m => <AuthorMessage key={m.id} message={m} />)}
            {room.canSend && (
              <fieldset disabled={busy} className="docket-tools">
                <button type="button" onClick={() =>
                  setDraft({ ...draft, parentId: current.id, quoteId: undefined })}>Reply</button>
                <button type="button" onClick={() =>
                  setDraft({ ...draft, quoteId: current.id, parentId: undefined })}>Quote</button>
                {current.command && ["/task","/assign","/review","/meeting","/report"].includes(current.command) && <>
                  <button type="button" onClick={() => void act({type:"workflow",messageId:current.id,event:"status"})}>
                    Check status
                  </button>
                  {(current.command==="/report" ? ["flush"] : current.command==="/meeting" ? ["resume"] :
                    ["pause","resume","accept","rework"]).map(type=>
                    <button key={type} type="button" onClick={() => void act({type:"workflow",messageId:current.id,event:{type}})}>
                      {type==="flush" ? "Check report" : type[0]!.toUpperCase()+type.slice(1)}
                    </button>)}
                  <Confirmation title="Stop this workflow?" trigger="Stop" confirm="Stop workflow"
                    onConfirm={() => void act({type:"workflow",messageId:current.id,event:{type:"stop"}})}>
                    <p>Meetings will pause. Tasks and reports will be cancelled.</p>
                  </Confirmation>
                </>}
                {room.canPin && <button type="button" onClick={() =>
                  void act({ type: "pin", messageId: current.id, pinned: !current.pinned })}>{current.pinned ? "Unpin" : "Pin"}</button>}
                {commands.includes("/skill") && <button type="button" onClick={() =>
                  void act({ type: "save-skill", messageId: current.id })}>Save as skill</button>}
                {!!room.forwardTargets?.length && (
                  <select aria-label="Forward to" value={targetId} onChange={e => setTarget(e.target.value)}>
                    <option value="">Forward to</option>
                    {room.forwardTargets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                )}
                {recipient && <Confirmation title="Share this message?" trigger="Review" confirm="Forward"
                  onConfirm={() => void act({ type: "forward", messageId: current.id, destinationId: recipient.id,
                    recipients: recipient.recipients.map(r => r.id), excerpt: current.text })}>
                  <p>{recipient.label} · {recipient.recipients.map(r => r.name).join(", ")}</p><p>{current.text}</p>
                </Confirmation>}
              </fieldset>
            )}
          </>
        )}
      </aside>
    </>
  );
}
