import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { WorkspaceStore } from "../src/forge/workspace-store";
import { RevisionStore, schema } from "../src/forge/storage";

const scope = { area: "personal", installationId: "site", ownerId: "mine" } as const;
const change = { actor: "mine", commandId: "create", action: "task.create", signature: "request-body",
  at: "2026-01-01T00:00:00Z", value: { ownerId: "mine", title: "private" } };
const record = { id: "cache", kind: "cache" as const, consumer: {teamId:"personal"},
  inputs: [{taskId:"one", accessVersion:1}], value: "result" };

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql,args) => db.prepare(sql).get(...args) as any,
    write: async (sql,args) => Number(db.prepare(sql).run(...args).changes)
  });
  return { db, revisions, store: new WorkspaceStore(revisions, scope) };
}

test("replays request signatures across instances without a revision or snapshot write", async () => {
  const {store, revisions, db} = setup();
  const other = new WorkspaceStore(revisions,scope);
  const results = await Promise.all([store.commit(scope,"task",0,change), other.commit(scope,"task",0,change)]);
  expect(results[0]).toEqual(results[1]);
  expect(results[0].history).toEqual([{actor:"mine",commandId:"create",action:"task.create",
    signature:"request-body",version:1,at:change.at}]);
  const next = await other.commit(scope,"task",1,{...change, commandId:"edit", signature:"other",
    value: {...change.value,title:"edited"}});
  expect(await store.commit(scope,"task",0,change)).toEqual(next);
  await expect(store.commit(scope,"task",0,{...change,signature:"bad"})).rejects.toThrow("IDEMPOTENCY_CONFLICT");
  await expect(store.commit(scope,"task",1,{...change,commandId:"third"})).rejects.toThrow("VERSION_CONFLICT");
  expect(db.prepare("SELECT version FROM docket_state").get()).toMatchObject({version:2});
  expect(JSON.stringify(db.prepare("SELECT body FROM docket_state").get())).not.toContain("private");
});

test("keeps callers and installations separate and limits the discovery actor", async () => {
  const {store,revisions} = setup();
  const discovery = {...change, actor:"ai-discovery", action:"candidate.propose"};
  await store.commit(scope,"candidates",0,discovery);
  await store.put(scope,record);
  await expect(store.commit(scope,"task",0,discovery)).rejects.toThrow("NOT_AVAILABLE");
  await expect(store.commit(scope,"task",0,{...change,actor:"other"})).rejects.toThrow("NOT_AVAILABLE");
  await expect(store.commit(scope,"task",0,{...change,value:{ownerId:"other"}})).rejects.toThrow("NOT_AVAILABLE");
  for (const foreign of [{...scope,ownerId:"other"}, {...scope,installationId:"other"}]) {
    await expect(store.read(foreign,"candidates")).rejects.toThrow("NOT_AVAILABLE");
    await expect(store.commit(foreign,"task",0,change)).rejects.toThrow("NOT_AVAILABLE");
    await expect(store.put(foreign,record)).rejects.toThrow("NOT_AVAILABLE");
    await expect(store.invalidateTask(foreign,"one")).rejects.toThrow("NOT_AVAILABLE");
    await expect(store.list(foreign)).rejects.toThrow("NOT_AVAILABLE");
    const other = new WorkspaceStore(revisions,foreign);
    expect(await other.read(foreign,"candidates")).toBeNull();
    expect(await other.list(foreign)).toEqual([]);
  }
});

test("invalidates all matching inputs once, retaining unrelated concurrent writes and replacements", async () => {
  const {store,revisions} = setup();
  const second = new WorkspaceStore(revisions,scope);
  const updated = {...record,id:"report",inputs:[{taskId:"two",accessVersion:2}]};
  await Promise.all([store.put(scope,record), second.put(scope,{...record,id:"report"}),
    store.put(scope,{...record,id:"mixed",inputs:[...updated.inputs,...record.inputs]})]);
  await second.put(scope,updated);
  const counts = await Promise.all([store.invalidateTask(scope,"one"),second.invalidateTask(scope,"one")]);
  expect(counts.sort()).toEqual([0,2]);
  const list = await second.list(scope);
  expect(list).toHaveLength(3);
  expect(list.filter(r=>!r.invalidated)).toEqual([updated]);
  expect(list.filter(r=>r.invalidated).every(r=>r.value === null)).toBe(true);
});

test("versioned cleanup preserves replacements when only the second input changes",async()=>{
  const {store}=setup();
  const older={...record,inputs:[...record.inputs,{taskId:"two",accessVersion:1}]};
  const newer={...record,inputs:[...record.inputs,{taskId:"two",accessVersion:3}]};
  await store.put(scope,newer);
  await store.put(scope,{...older,id:"old"});
  expect(await store.invalidateTask(scope,"two",{beforeVersion:3})).toBe(1);
  expect(await store.invalidateTask(scope,"one",{recordId:record.id,inputs:older.inputs})).toBe(0);
  await store.put(scope,older);
  expect((await store.list(scope)).filter(v=>!v.invalidated)).toEqual([newer]);
});
