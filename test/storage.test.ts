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

test("bounded compressed revisions preserve the journal and guard through contention", async () => {
  const { db, store } = setup();
  const rows = Array.from({length:4000}, (_,i)=>({i, label:"태스크".repeat(25)}));
  const command = {...change, value: rows};
  await store.commit(scope,"batch",0,command);
  const record = db.prepare("SELECT body FROM docket_state").get()!;
  expect(Buffer.byteLength(String(record.body))).toBeLessThan(750_000);
  expect((await store.read(scope,"batch"))?.value).toEqual(rows);
  const attempts = await Promise.allSettled(["a","b"].map(commandId=>
    store.commit(scope,"batch",1,{...command, commandId, value:[]})
  ));
  expect(attempts.filter(a=>a.status==="fulfilled")).toHaveLength(1);
  expect((await store.read(scope,"batch"))?.history).toHaveLength(2);
  await expect(store.transition(scope,"dependent",{},state=>({state,result:true}),
    {resource:"batch",version:1})).rejects.toThrow("NOT_AVAILABLE");
  expect(await store.read(scope,"dependent")).toBeNull();
  db.exec("UPDATE docket_state SET body='gzip:invalid'");
  await expect(store.read(scope,"batch")).rejects.toThrow("INVALID_RECORD");
});

test("a competing first transition retries the known insert conflict", async () => {
  const { store } = setup();
  const increment = () => store.transition(scope,"count",0,n=>({state:n+1,result:n+1}));
  expect((await Promise.all([increment(),increment()])).sort()).toEqual([1,2]);
});

test("even compressible payloads have a decoded limit and cannot erase a previous revision", async () => {
  const {store} = setup();
  await store.commit(scope,"large",0,change);
  await expect(store.commit(scope,"large",1,{...change,commandId:"huge",
    value:Array(12).fill("v".repeat(700_000))})).rejects.toThrow("CAPACITY_HELD");
  expect((await store.read(scope,"large"))?.version).toBe(1);
});

test("the installation ledger fences both first publication and updates with the directory version", async () => {
  const {store} = setup();
  await store.commit(scope,"directory",0,change);
  const control = {installationId:scope.installationId,area:"execution"} as const;
  const deliver = (executionVersion:number,version=1)=>store.transition(scope,"messages",0,
    n=>({state:n+1,result:n+1}),{resource:"directory",version,executionVersion});
  expect(await deliver(0)).toBe(1);
  await store.commit(control,"ledger",0,change);
  await expect(deliver(0)).rejects.toThrow("NOT_AVAILABLE");
  await expect(deliver(2)).rejects.toThrow("NOT_AVAILABLE");
  expect(await deliver(1)).toBe(2);
  await store.commit(control,"ledger",1,{...change,commandId:"stop"});
  await expect(deliver(1)).rejects.toThrow("NOT_AVAILABLE");
  await expect(store.transition(scope,"new",0,n=>({state:n+1,result:true}),
    {resource:"directory",version:1,executionVersion:0})).rejects.toThrow("NOT_AVAILABLE");
  await expect(store.transition(scope,"new",0,n=>({state:n+1,result:true}),
    {resource:"directory",version:1,executionVersion:1})).rejects.toThrow("NOT_AVAILABLE");
  await store.commit(scope,"directory",1,{...change,commandId:"revoke"});
  await expect(deliver(2)).rejects.toThrow("NOT_AVAILABLE");
  expect((await store.read(scope,"messages"))?.value).toBe(2);
  expect(await store.read(scope,"new")).toBeNull();
});

test("Forge SQL binds the destination, directory and optional ledger in a single guarded update",async()=>{
  const key = scopeKey(scope,"scheduled");
  const acl = scopeKey(scope,"channels");
  const ledger = scopeKey({installationId:scope.installationId,area:"execution"},"ledger");
  for (const executionVersion of [undefined,0,7]) {
    let calls = 0;
    const store = new RevisionStore({
      dialect:"mysql",
      read:async()=>({version:3,body:JSON.stringify({version:3,value:0,history:[]})}),
      write:async(query,args)=>{
        calls++;
        expect(query).toContain("UPDATE docket_state AS dest CROSS JOIN docket_state AS acl");
        expect(query.match(/\?/g)).toHaveLength(args.length);
        expect(args).toEqual([...(executionVersion === undefined ? [] : [ledger]),
          JSON.stringify({version:4,value:1,history:[]}),key,3,acl,2,...(executionVersion ? [executionVersion] : [])]);
        if (executionVersion===0) expect(query).toContain("ctl.record_key IS NULL");
        if (executionVersion===7) expect(query).toContain("ctl.version=?");
        return 1;
      }
    });
    await store.transition(scope,"scheduled",0,n=>({state:n+1,result:true}),
      {resource:"channels",version:2,executionVersion});
    expect(calls).toBe(1);
  }
});
