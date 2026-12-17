import { invoke } from "@forge/bridge";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusNote } from "../components/Workspace";
import { Messenger, type Action, type RoomView } from "./Messenger";

type Snapshot = { scopeKey: string; rooms: RoomView[] };
type Result = { ok: boolean; intent?: string };

// Forge can return a direct response or a resolver envelope.
function body<T>(value: T | { body: T }): T {
  return value && typeof value === "object" && "body" in value ? value.body : value as T;
}

export default function ConnectedMessenger() {
  const client = useQueryClient();
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const ticket = useRef(0);

  const reload = useCallback(async (roomId = "", notice = "") => {
    const current = ++ticket.current;
    setFailed(false);
    setSnapshot(undefined);
    setSelected("");
    setNotice("");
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
      setNotice(notice);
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
      const feedback = result.intent === "/help"
        ? "Choose a mention to address a teammate. Open a thread to reply, quote or forward. The command menu lists available actions."
        : result.intent ? "Request recorded. No action has been executed." : "";
      await reload(roomId, feedback);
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
  if (snapshot === undefined) return <p role="status">Checking conversations…</p>;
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
    <>
      <button type="button" onClick={() => void reload(active?.id)}>Refresh conversations</button>
      {notice && <p role="status">{notice}</p>}
      <Messenger scopeKey={snapshot.scopeKey} rooms={snapshot.rooms} room={active}
        onRoom={roomId => void reload(roomId)} onAction={apply} />
    </>
  );
}
