import { expect, test } from "vitest";
import {
  MESSENGER_COMMANDS, sendMessage, readMessages, pinMessage, deliverScheduled, forwardMessage,
  type Room, type MessengerContext
} from "../src/domain/messenger";

const room: Room = {
  id: "room", installationId: "site", teamId: "team", kind: "team",
  members: [
    { id: "u", name: "User", kind: "human" },
    { id: "qa", name: "QA Engineer", kind: "agent" },
    { id: "pm", name: "PM", kind: "agent" }
  ],
  groups: { Backend: ["pm", "qa"] }, leaderId: "pm", messages: []
};

const ctx: MessengerContext = {
  installationId: "site", actorId: "u", roomIds: ["room", "other"], now: 10,
  messageId: "first", allowedCommands: ["/summary", "/help"],
  canRead: () => true
};
const message = { text: "Review payment", refs: [{ kind: "attachment", id: "a" }] };

test("the 13 supported commands are intentions, and unavailable commands cannot execute", () => {
  expect(new Set(MESSENGER_COMMANDS).size).toBe(13);
  for (const command of MESSENGER_COMMANDS) {
    const updated = sendMessage(room, ctx, { text: command + " now" });
    expect(updated.messages[0]?.command).toEqual(ctx.allowedCommands.includes(command) ? command : undefined);
  }
  expect(sendMessage(room, ctx, { text: "/unknown" })).toBe(room);
  expect(sendMessage(room, ctx, { text: "ok", sender: "pm" })).toBe(room);
});

test("group, named, leader and everyone mentions deduplicate eligible agents", () => {
  const updated = sendMessage(room, ctx, { text: "@Backend @leader @QA Engineer @everyone" });
  expect(updated.messages[0]?.targets.sort()).toEqual(["pm", "qa"]);
  expect(sendMessage(room, ctx, { text: "@qa engineer please" }).messages[0]?.targets).toEqual(["qa"]);
  expect(sendMessage(room, ctx, { text: "@unknown" })).toBe(room);
});

test("deny human DMs, unauthorized rooms and foreign installations", () => {
  const dm: Room = { ...room, kind: "dm", members: room.members.slice(0,2) };
  expect(sendMessage(dm, ctx, message).messages[0]?.targets).toEqual(["qa"]);
  const humans = { ...dm, members: dm.members.map(m => ({ ...m, kind: "human" as const })) };
  expect(sendMessage(humans, ctx, message)).toBe(humans);
  for (const patch of [{ actorId: "other" }, { roomIds: [] }, { installationId: "other" }, { canRead: () => false }]) {
    expect(sendMessage(room, { ...ctx, ...patch }, message)).toBe(room);
  }
});

test("threads, quotes, pins and search lose access with the parent source", () => {
  const first = sendMessage(room, ctx, message);
  const reply = { text: "Agreed", threadId: "first", quoteId: "first" };
  const second = sendMessage(first, { ...ctx, messageId: "second" }, reply);
  expect(sendMessage(room, ctx, reply)).toBe(room);
  expect(readMessages(second, ctx, "agree")).toHaveLength(1);
  expect(readMessages(pinMessage(second, ctx, "first", true), ctx)[0]?.pinned).toBe(true);
  expect(readMessages(second, { ...ctx, canRead: () => false })).toEqual([]);
  expect(readMessages(second, { ...ctx, roomIds: ["other"] })).toEqual([]);
});

test("scheduled messages recheck all recipients, source ACL and permissions at delivery", () => {
  const scheduled = sendMessage(room, ctx, { ...message, sendAt: 20 });
  expect(readMessages(scheduled, ctx)).toEqual([]);
  expect(deliverScheduled(scheduled, ctx, "first")).toBe(scheduled);
  const due = { ...ctx, now: 20 };
  const blocked = deliverScheduled(scheduled, { ...due, canRead: actor => actor !== "qa" }, "first");
  expect(readMessages(blocked, due)).toHaveLength(0);
  const sent = deliverScheduled(scheduled, due, "first");
  expect(readMessages(sent, due)).toHaveLength(1);
  expect(deliverScheduled(sent, due, "first")).toBe(sent);
});

test("only an authorized human may forward a selected excerpt to the reviewed audience", () => {
  const source = sendMessage(room, ctx, message);
  const other = { ...room, id: "other", teamId: "different" };
  const confirmation = { messageId: "first", excerpt: "payment", destinationId: "other", recipients: ["u","qa","pm"] };
  expect(forwardMessage(source, other, ctx, { ...confirmation, recipients: ["u"] })).toBe(other);
  expect(forwardMessage(source, other, { ...ctx, actorId: "pm" }, confirmation)).toBe(other);
  expect(forwardMessage(source, other, { ...ctx, canRead: actor => actor !== "pm" }, confirmation)).toBe(other);
  expect(forwardMessage(source, other, ctx, confirmation).messages[0]?.text).toBe("payment");
});
