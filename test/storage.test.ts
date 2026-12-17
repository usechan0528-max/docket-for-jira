import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore, scopeKey, type Database } from "../src/forge/storage";
const scope = { installationId: "install", area: "project", projectId: "1" } as const;
const change = { commandId: "update", actor: "reviewer", action: "correct", value: { decision: "pending" } };

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const port: Database = {
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  };
  return { db, store: new RevisionStore(port) };
}

test("only one concurrent revision wins and activity is part of that revision", async () => {
  const { store } = setup();
  const results = await Promise.allSettled([store.commit(scope,"request",0,change),
    store.commit(scope,"request",0,{ ...change, commandId: "other" })]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const result = await store.read(scope,"request");
  expect(result).toMatchObject({version:1, value:change.value, history:[{ version:1, actor:"reviewer", before:null, after:change.value }]});
  expect(await store.read({...scope, installationId:"new"},"request")).toBeNull();
  expect(await store.read({installationId:"install",area:"personal",ownerId:"1"},"request")).toBeNull();
});
test("replaying an identical command does not advance a revision or overwrite a newer decision", async () => {
  const { store } = setup();
  await store.commit(scope,"x",0,change);
  await store.commit(scope,"x",1,{...change,commandId:"next",value:{decision:"review"}});
  expect((await store.commit(scope,"x",0,change)).version).toBe(2);
  await expect(store.commit(scope,"x",2,{...change,action:"overwrite"})).rejects.toThrow("IDEMPOTENCY");
  await expect(store.commit(scope,"x",1,{...change,commandId:"late"})).rejects.toThrow("VERSION");
  expect((await store.read(scope,"x"))?.history).toHaveLength(2);
});
test("atomic transitions re-read balances under contention and isolate scopes", async () => {
  const {store} = setup();
  const reserve = () => store.transition(scope,"budget", {site:1, team:1}, value => {
    if (value.site < 1 || value.team < 1) throw Error("held");
    return {state:{site:0,team:0},result:true};
  });
  const outcomes = await Promise.allSettled([reserve(),reserve()]);
  expect(outcomes.filter(o=>o.status==="fulfilled")).toHaveLength(1);
  expect((await store.read(scope,"budget"))?.value).toEqual({site:0,team:0});
  expect(()=>scopeKey({...scope,projectId:""},"x")).toThrow();
});
test("unconfirmed writes cannot be treated as successes",async()=>{
  const store = new RevisionStore({read:async()=>undefined,write:async()=>NaN});
  await expect(store.commit(scope,"x",0,change)).rejects.toThrow("UNKNOWN");
});
