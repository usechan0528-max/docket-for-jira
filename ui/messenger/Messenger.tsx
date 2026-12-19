import React, { useState } from "react";
import { MESSENGER_COMMANDS, type MessengerCommand } from "../../src/domain/messenger";
import { AiBadge, Confirmation } from "../components/Workspace";
import "./messenger.css";

const levels = ["Summary", "Progress", "Detailed"] as const;
type Level = typeof levels[number];
type Message = {
  command?: MessengerCommand; id: string; text: string; author: string; ai: boolean; level: Level; parentId?: string;
  quote?: string; pinned?: boolean; references?: string[];
};
type Channel = {
  id: string; scopeKey: string; title: string; kind: "dm" | "team" | "project" | "meeting";
};

// Only server-filtered labels and public message projections belong here.
// Rotate scopeKey on identity, deployment, permission or connection changes.
export type RoomView = Channel & {
  messages: Message[]; canSend: boolean; canPin?: boolean;
  commands: readonly MessengerCommand[]; mentions: string[];
  references: { id: string; label: string; kind: "attachment" | "task" | "issue" }[];
  forwardTargets?: { id: string; label: string; recipients: { id: string; name: string }[] }[];
};

type Draft = { text: string; reference?: string; parentId?: string; quoteId?: string; scheduledAt?: string };
export type Action =
  | { type: "send"; message: NonNullable<ReturnType<typeof composeMessage>> }
  | { type:"workflow"; messageId:string; event:string | {type:string} }
  | { type: "pin"; messageId: string; pinned: boolean }
  | { type: "save-skill"; messageId: string }
  | { type: "forward"; messageId: string; destinationId: string; recipients: string[]; excerpt: string };

type Props = {
  initialThread?: string;
  scopeKey: string; room: RoomView | null; rooms: Channel[];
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
  if (command==="/schedule" && (!draft.scheduledAt || !text.slice(9).trim() || text.slice(9).trim().startsWith("/"))) return null;
  const ref = room.references.find(r => r.id === draft.reference);
  if (draft.reference && !ref) return null;
  if (draft.parentId && !room.messages.some(m => m.id === draft.parentId && !m.parentId)) return null;
  if (draft.quoteId && !room.messages.some(m => m.id === draft.quoteId)) return null;
  if (draft.scheduledAt && !(Date.parse(draft.scheduledAt) > Date.now())) return null;
  return { text, threadId: draft.parentId, quoteId: draft.quoteId,
    refs: ref ? [{ kind: ref.kind, id: ref.id }] : [],
    sendAt: draft.scheduledAt ? Date.parse(draft.scheduledAt) : undefined };
}

export function Messenger({ room, rooms, scopeKey, onRoom, onAction, initialThread }: Props) {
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
        {active ? <Conversation key={JSON.stringify([roomKey(active), active.canSend])} room={active} onAction={onAction} initialThread={initialThread} /> :
          <p role="status">Select an available conversation.</p>}
      </div>
    </div>
  );
}

function AuthorMessage({ message }: { message: Message }) {
  return (
    <article>
      <strong>{message.author}</strong> {message.ai && <AiBadge />}
      {message.pinned && <span className="docket-scope">Pinned</span>}
      {message.quote && <blockquote>{message.quote}</blockquote>}
      <p>{message.text}</p>
      {message.references?.map(label => <small key={label}>{label}</small>)}
    </article>
  );
}

function Conversation({ room, onAction, initialThread }: { room: RoomView; onAction: Props["onAction"]; initialThread?:string }) {
  const [level, setLevel] = useState<Level>("Progress");
  const [search, setSearch] = useState("");
  const [selected, select] = useState(initialThread ?? "");
  const [draft, setDraft] = useState<Draft>({ text: "" });
  const [targetId, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const messages = visibleMessages(room, level, search);
  const opener = React.useRef<HTMLButtonElement | null>(null);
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
  const message = composeMessage(room, draft);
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
        <div className="docket-tools">
          <input aria-label="Search conversation" type="search" placeholder="Search messages"
            value={search} onChange={e => setSearch(e.target.value)} />
          <select aria-label="Message detail" value={level} onChange={e => setLevel(e.target.value as Level)}>
            {levels.map(name => <option key={name}>{name}</option>)}
          </select>
        </div>
        <ol aria-label="Messages" className="docket-list">
          {messages.map(m => (
            <li key={m.id}>
              <AuthorMessage message={m} />
              <button type="button" aria-pressed={m.id === current?.id}
                ref={m.id===current?.id ? opener : undefined}
                onClick={() => {
                  select(m.id);
                  setTarget("");
                  requestAnimationFrame(() => thread.current?.focus());
                }}>View thread</button>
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
              <textarea aria-label="Message" value={draft.text} placeholder="Write a message"
                onChange={e => setDraft({ ...draft, text: e.target.value })} />
              <div className="docket-tools">
                <select aria-label="Mention" value="" onChange={e =>
                  setDraft({ ...draft, text: draft.text.trimEnd() + " " + e.target.value + " " })}>
                  <option value="" disabled>Mention</option>
                  {room.mentions.map(name => <option key={name}>{name}</option>)}
                </select>
                <select aria-label="Command" value="" onChange={e =>
                  setDraft({ ...draft, text: e.target.value + " " + draft.text.replace(/^\/\S+\s*/, "") })}>
                  <option value="" disabled>Command</option>
                  {commands.map(c => <option key={c}>{c}</option>)}
                </select>
                <select aria-label="Attach reference" value={draft.reference ?? ""}
                  onChange={e => setDraft({ ...draft, reference: e.target.value || undefined })}>
                  <option value="">Attach reference</option>
                  {room.references.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
                <input aria-label="Schedule delivery" type="datetime-local" value={draft.scheduledAt ?? ""}
                  onChange={e => setDraft({ ...draft, scheduledAt: e.target.value || undefined })} />
                <button type="submit" className="docket-primary" disabled={!message}>
                  {draft.scheduledAt ? "Schedule" : "Send"}
                </button>
              </div>
              {draft.scheduledAt && <p role="status">
                Delivery is checked when you refresh or reopen Messenger after the scheduled time.
              </p>}
              {draft.scheduledAt && draft.text.trim().startsWith("/") && !draft.text.trim().startsWith("/schedule ") &&
                <p>Scheduled commands are delivered as text only.</p>}
              {draft.text.trim() && !message &&
                <p role="alert">Check the command, references and delivery time.</p>}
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
