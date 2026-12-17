import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { ChatStore, type RoomGrant, type RoomProvider } from "../src/forge/chat";
import { RevisionStore } from "../src/forge/storage";

const actor = { installationId: "install", accountId: "owner" };
const request = {
  roomId: "dm", scopeKey: "session", requestId: "r1",
  action: { type: "send", message: { text: "Find risks", refs: [{ id: "i", kind: "issue" }] } }
};
function setup(afterWrite?: () => void) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => {
      const count = Number(db.prepare(sql).run(...args).changes);
      if (count) afterWrite?.();
      return count;
    }
  });
  const grant: RoomGrant = {
    scope: { area: "personal", installationId: "install", ownerId: "owner" },
    scopeKey: "session", title: "Review", canPin: true, canSend: true, allowedCommands: ["/help"],
    references: [{ kind: "issue", id: "i", label: "PAY-2" }],
    current: () => true, canRead: () => true,
    room: { id: "dm", installationId: "install", teamId: "team", kind: "dm",
      members: [{id:"owner",kind:"human",name:"Alex"},{id:"qa",kind:"agent",name:"QA"}], groups:{} }
  };
  const provider: RoomProvider = async (_, id) => ["dm","next"].includes(id)
    ? { ...grant, room: { ...grant.room, id } } : null;
  return { grant, store, chat: new ChatStore(store, provider) };
}

test("no client claims, unavailable providers, stale grants or foreign actors can access a room", async () => {
  const { grant, store, chat } = setup();
  expect(await new ChatStore(store).getRoom(actor, "dm")).toBeNull();
  expect(await new ChatStore(store).apply(actor, request)).toEqual({ok:false, code:"NOT_AVAILABLE"});
  expect(await chat.apply(actor, { ...request, ownerId:"u" })).toMatchObject({ok:false});
  expect(await chat.getRoom({ ...actor, installationId: "other" }, "dm")).toBeNull();
  expect(await chat.getRoom({ ...actor, accountId: "other" }, "dm")).toBeNull();
  expect(await chat.apply(actor, { ...request, scopeKey: "previous" })).toMatchObject({ok:false});
  grant.current = () => false;
  expect(await chat.apply(actor, request)).toMatchObject({ok:false});
  expect(await chat.getRoom(actor, "dm")).toBeNull();
});

test("CAS storage deduplicates requests and rechecks current ACL before projecting content", async () => {
  const { chat, grant } = setup();
  expect(await chat.apply(actor, request)).toMatchObject({ok:true});
  expect(await chat.apply(actor, request)).toMatchObject({ok:false});
  const view = await chat.getRoom(actor, "dm");
  expect(view?.messages).toHaveLength(1);
  expect(view?.messages[0]).toMatchObject({ text:"Find risks", author:"Alex", ai:false, references:["PAY-2"] });
  expect(JSON.stringify(view)).not.toMatch(/dependencies|audience|installationId/);
  expect((await chat.getRoom(actor, "next"))?.messages).toEqual([]);
  const pin = { type:"pin", messageId:view?.messages[0]?.id, pinned:true };
  expect(await chat.apply(actor, { ...request, requestId:"r2", action:pin })).toMatchObject({ok:true});
  expect((await chat.getRoom(actor,"dm"))?.messages[0]?.pinned).toBe(true);
  const quote={type:"send",message:{text:"Please check",quoteId:view!.messages[0]!.id}};
  expect(await chat.apply(actor,{...request,requestId:"quote",action:quote})).toEqual({ok:true});
  expect((await chat.getRoom(actor,"dm"))?.messages[1]?.quote).toBe("Find risks");
  grant.canRead = () => false;
  expect((await chat.getRoom(actor,"dm"))?.messages).toEqual([]);
  expect((await chat.getRoom(actor,"dm"))?.references).toEqual([]);
});

test("commands produce intentions only and forwarding checks the reviewed recipients", async () => {
  const { chat } = setup();
  const send = { type:"send", message:{ text:"/help" } };
  expect(await chat.apply(actor, { ...request, action:send })).toMatchObject({ok:true, intent:"/help"});
  const view = await chat.getRoom(actor,"dm");
  const forward = { type:"forward", messageId:view?.messages[0]?.id, destinationId:"next",
    recipients:["owner"], excerpt:"/help" };
  expect(await chat.apply(actor, {...request, requestId:"f", action:forward})).toMatchObject({ok:false});
  expect(await chat.apply(actor, {...request, requestId:"f", action:{ ...forward, recipients:["owner","qa"] }}))
    .toEqual({ok:true});
  expect((await chat.getRoom(actor,"next"))?.messages[0]?.text).toBe("/help");
});

const scheduled = (sendAt: number, requestId = "scheduled") => ({
  ...request, requestId, action: { type: "send", message: { ...request.action.message, sendAt } }
});

test("empty, future, foreign and already delivered schedules do not write", async () => {
  let writes = 0;
  const { chat, grant } = setup(() => { writes++; });
  grant.scope = { area: "project", installationId: "install", projectId: "p" };
  grant.room = { ...grant.room, kind: "project",
    members: [...grant.room.members, {id: "other", kind: "human", name: "Other"}] };
  const due = Date.now() + 60_000;
  expect(await chat.deliverDue(actor, "dm", due)).toBe(0);
  expect(writes).toBe(0);
  await chat.apply(actor, scheduled(due));
  expect(await chat.deliverDue(actor, "dm", due - 1)).toBe(0);
  expect(await chat.deliverDue({ ...actor, accountId: "other" }, "dm", due)).toBe(0);
  expect(writes).toBe(1);
  const results = await Promise.all([chat.deliverDue(actor, "dm", due), chat.deliverDue(actor, "dm", due)]);
  expect(results.sort()).toEqual([0,1]);
  expect(await chat.deliverDue(actor, "dm", due)).toBe(0);
  expect(writes).toBe(2);
  expect((await chat.getRoom(actor, "dm"))?.messages).toHaveLength(1);
});

test("delivery refuses stale membership, revoked send permission and inaccessible references", async () => {
  let writes = 0;
  const { chat, grant } = setup(() => { writes++; });
  const due = Date.now() + 60_000;
  await chat.apply(actor, scheduled(due));
  grant.canSend = false;
  expect(await chat.deliverDue(actor, "dm", due)).toBeNull();
  grant.canSend = true;
  grant.canRead = member => member !== "qa";
  expect(await chat.deliverDue(actor, "dm", due)).toBe(0);
  grant.canRead = () => true;
  let checks = 0;
  grant.current = () => ++checks === 1;
  expect(await chat.deliverDue(actor, "dm", due)).toBeNull();
  grant.current = () => true;
  expect((await chat.getRoom(actor, "dm"))?.messages).toEqual([]);
  expect(writes).toBe(1);
});

test("lost delivery acknowledgement never duplicates the internal message or replays commands", async () => {
  let writes = 0;
  const { chat } = setup(() => { if (++writes === 2) throw Error("lost acknowledgement"); });
  const due = Date.now() + 60_000;
  expect(await chat.apply(actor, { ...request, action: { type: "send", message: { text: "/help", sendAt: due } } }))
    .toEqual({ok: true});
  expect(await chat.deliverDue(actor, "dm", due)).toBeNull();
  expect(await chat.deliverDue(actor, "dm", due)).toBe(0);
  expect((await chat.getRoom(actor, "dm"))?.messages.map(m => m.text)).toEqual(["/help"]);
  expect(writes).toBe(2);
});
