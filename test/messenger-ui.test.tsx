import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { CommandHelp, Messenger, type RoomView, composeMessage, visibleMessages, roomKey } from "../ui/messenger/Messenger";
import { MESSENGER_COMMANDS } from "../src/domain/messenger";

const room: RoomView = {
  id: "r", title: "Release", scopeKey: "viewer-v1", kind: "team",
  mentions: ["@QA", "@leader", "@everyone"], commands: ["/task", "/help"],
  canSend: true, references: [{ id: "a", label: "Notes", kind: "attachment" }],
  messages: [
    { id: "1", author: "QA", ai: true, level: "Summary", text: "Conclusion" },
    { id: "2", author: "Lee", ai: false, level: "Progress", text: "Reviewing" },
    { id: "3", author: "QA", ai: true, level: "Detailed", text: "Evidence", parentId: "1" },
    { id: "4", author: "Lee", ai: false, level: "Detailed", text: "Detail" }
  ]
};
function render(active: RoomView | null, scopeKey = "viewer-v1") {
  return renderToStaticMarkup(<Messenger scopeKey={scopeKey} room={active} rooms={[room]}
    onRoom={vi.fn()} onAction={vi.fn()} />);
}

test("help describes only commands available in the refreshed conversation", () => {
  const help = (view:RoomView) => renderToStaticMarkup(<CommandHelp room={view} />);
  const limited = help(room);
  expect(limited).toContain("/task");
  expect(limited).toContain("/help");
  expect(limited).not.toMatch(/\/assign|\/schedule|\/stop|\/meeting/);
  expect(help({...room,canSend:false})).toBe("");
  expect(help({...room,commands:["/task"]})).toBe("");
  const full = help({...room,commands:MESSENGER_COMMANDS});
  for (const command of MESSENGER_COMMANDS) expect(full).toContain(command);
  expect(full).toContain("every Monday 10:00 KST");
});

test("stale rooms, revoked access and cross-scope lists are cleared", () => {
  expect(render(room, "viewer-v2")).not.toMatch(/Conclusion|Reviewing|Release|Notes/);
  expect(render(null)).not.toContain("Conclusion");
  expect(roomKey(room)).not.toEqual(roomKey({ ...room, id: "other" }));
  expect(roomKey(room)).not.toEqual(roomKey({ ...room, scopeKey: "viewer-v2" }));
});

test("progress shows summary and status, with thread content separate", () => {
  const markup = render(room);
  expect(markup).toContain("Conclusion");
  expect(markup).toContain("Reviewing");
  expect(markup).not.toContain("Evidence");
  expect(markup).toContain("@QA");
  expect(markup).toContain("/task");
  expect(markup).not.toContain("/meeting");
  expect(visibleMessages(room, "Summary", "")).toHaveLength(1);
  expect(visibleMessages(room, "Detailed", "detail").map(m => m.id)).toEqual(["4"]);
  expect(visibleMessages(room,"Detailed","EVIDENCE").map(m=>m.id)).toEqual(["1"]);
  expect(visibleMessages(room,"Summary","EVIDENCE")).toEqual([]);
  const quoted = render({...room,messages:[{...room.messages[0]!,quote:"<untrusted>"}]});
  expect(quoted).toContain("<blockquote>&lt;untrusted&gt;</blockquote>");
  expect(render({ ...room, canSend: false })).not.toContain("<textarea");
});

test("disabled commands, unauthorized references and past dates fail closed", () => {
  expect(composeMessage(room, { text: "/approval" })).toBeNull();
  expect(composeMessage(room, { text: "/unknown" })).toBeNull();
  expect(composeMessage(room, { text: "Hi", reference: "stale" })).toBeNull();
  expect(composeMessage(room, { text: "Hi", scheduledAt: "2001-01-01" })).toBeNull();
  expect(composeMessage(room, { text: "Hi", parentId: "gone" })).toBeNull();
  expect(composeMessage(room, { text: " /task check ", reference: "a" }))
    .toMatchObject({ text: "/task check", refs: [{ kind: "attachment", id: "a" }] });
});

test("scheduling requires a delivery date and preserves literal slash text", () => {
  const channel={...room,commands:["/task","/schedule"] as const};
  expect(composeMessage(channel,{text:"/schedule Later"})).toBeNull();
  expect(composeMessage(channel,{text:"/task Review",scheduledAt:"2099-01-01"})).toMatchObject({text:"/task Review"});
  expect(composeMessage(channel,{text:"/schedule Later",scheduledAt:"2099-01-01"})).toBeTruthy();
});

test("all thirteen commands validate their inputs before submission",()=>{
  const channel={...room,commands:MESSENGER_COMMANDS};
  expect(MESSENGER_COMMANDS).toHaveLength(13);
  for(const command of MESSENGER_COMMANDS){
    const reply=["/status","/stop"].includes(command);
    const local=["/summary","/help","/approval","/remember","/skill"].includes(command);
    const valid=reply?{text:command,parentId:"1"}:local?{text:command}:
      {text:command+" Review",...(command==="/schedule"?{scheduledAt:"2099-01-01"}:{})};
    expect(composeMessage(channel,valid),command).toBeTruthy();
    expect(composeMessage(channel,{text:local?command+" discarded":command}),command).toBeNull();
  }
});
