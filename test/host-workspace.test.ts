import { DatabaseSync } from "node:sqlite";
import { workSnapshot } from "../ui/shell/WorkView";
import { expect, test } from "vitest";
import type { Caller } from "../src/forge/hosts/common";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace";
import { RevisionStore, schema } from "../src/forge/storage";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { fakeDirectory, fakeRunControl } from "./fixtures/workspace-scenario.mjs";

const INSTALL = "inst-1";
const USER = "acct-user";
const OTHER = "acct-other";
const who = (accountId = USER): Caller => ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "docket-my-tasks" });

let seq = 0;
const key = () => `idem-key-${++seq}`;

const ISSUES = [
  { issueId: "20001", issueKey: "PAY-1", projectId: "10001", summary: "Fix payment retry", status: { name: "In Progress", category: "indeterminate" },
    assigneeId: USER, priority: "High", dueDate: "2026-12-18" },
  { issueId: "20002", issueKey: "SEC-9", projectId: "10002", summary: "Restricted", status: { name: "To Do", category: "new" },
    assigneeId: USER, priority: null, dueDate: null }
];

function setup(zone:string|null="Asia/Seoul") {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = Date.parse("2026-12-18T01:00:00.000Z");
  const jiraCalls: string[] = [];
  let readable = (issueId: string) => issueId !== "20002";
  const deps: WorkspaceHostDeps = {
    revisions, clock: { now: () => new Date(now).toISOString() }, directory: fakeDirectory([]), runs: fakeRunControl(),
    jira: caller => ({
      async workItems() { jiraCalls.push(caller.accountId); return { items: structuredClone(ISSUES) as never, complete: true }; },
      async canRead(_ctx, issueId) { return readable(issueId); }
    }),
    requests: { async requestsFor() { return []; } },
    timeZone: async () => zone ?? undefined
  };
  return {
    db, jiraCalls, host: (payload: unknown, caller: Caller | null = who()) => workspaceHost(deps, caller, payload),
    advance: (ms: number) => { now += ms; },
    setReadable: (fn: (id: string) => boolean) => { readable = fn; }
  };
}

type Task = { id: string; version: number; checklist: { id: string }[]; timeEntries: unknown[]; timer: unknown; trackedMinutes: number };
const data = <T>(result: unknown): T => {
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  return (result as { data: T }).data;
};

test("viewer calendar hints align Quick add, lists and My Day without changing identity or overriding a profile",async()=>{
  const env=setup(null);
  env.advance(15*3600000);
  const hint={timeZone:"Asia/Seoul"};
  const task=data<{id:string;dueDate:string}>(await env.host({...hint,action:"quickAdd",idempotencyKey:key(),input:{text:"Call today"}}));
  expect(task.dueDate).toBe("2026-12-19");
  expect(await env.host({...hint,action:"myTasks"})).toMatchObject({data:{today:"2026-12-19",assumedUtc:false}});
  expect(await env.host({...hint,action:"previewMyDay"})).toMatchObject({data:{date:"2026-12-19"}});
  expect(await env.host({...hint,action:"applyMyDay",expectedVersion:0,idempotencyKey:key(),
    input:{date:"2026-12-19",itemIds:["task:"+task.id]}})).toMatchObject({ok:true});
  expect(await env.host({action:"myTasks",timeZone:"Invalid/Place"})).toMatchObject({data:{today:"2026-12-18",assumedUtc:true}});
  expect(await setup().host({action:"myTasks",timeZone:"America/New_York"})).toMatchObject({data:{timeZone:"Asia/Seoul"}});
  expect(await env.host({...hint,action:"myTasks",accountId:OTHER})).toMatchObject({ok:false});
});

test("private task CRUD, checklist, recurrence, time entries and the timer are owner-only", async () => {
  const env = setup();
  let task = data<Task>(await env.host({ action: "create", idempotencyKey: key(), input: {
    title: "Weekly sync notes", startDate: "2026-12-14", recurrence: { freq: "weekly", interval: 1, count: 4 },
    reminders: [{ id: "rem-1", at: "2026-12-18T00:30:00.000Z" }]
  } }));
  const run = async (command: object) => {
    task = data<Task>(await env.host({ action: "command", idempotencyKey: key(), expectedVersion: task.version, taskId: task.id, command }));
  };
  await run({ type: "checklist.add", text: "Agenda" });
  await run({ type: "occurrence.set", date: "2026-12-14", status: "done" });
  await run({ type: "time.add", start: "2026-12-17T00:00:00.000Z", end: "2026-12-17T01:00:00.000Z" });
  await run({ type: "timer.start" });
  expect(task.timer).not.toBeNull();
  env.advance(30 * 60_000);
  await run({ type: "timer.stop" });
  expect(task).toMatchObject({ timer: null, trackedMinutes: 90 });
  expect(task.timeEntries).toHaveLength(2);
  expect(task.checklist).toHaveLength(1);

  expect(await env.host({ action: "command", idempotencyKey: key(), expectedVersion: task.version - 1, taskId: task.id,
    command: { type: "complete" } })).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  expect(data<{ items: unknown[] }>(await env.host({ action: "reminders" })).items).toHaveLength(1);
  expect(data<{ items: unknown[] }>(await env.host({ action: "list" })).items).toHaveLength(1);

  // Another account sees nothing and changes nothing.
  expect(await env.host({ action: "get", taskId: task.id }, who(OTHER))).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.host({ action: "command", idempotencyKey: key(), expectedVersion: task.version, taskId: task.id,
    command: { type: "delete" } }, who(OTHER))).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(data<{ items: unknown[] }>(await env.host({ action: "list" }, who(OTHER))).items).toHaveLength(0);
  expect(await env.host({ action: "get", taskId: task.id })).toMatchObject({ ok: true, data: { version: task.version } });
  expect(await env.host({ action: "list" }, null)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.host({ action: "get", taskId: task.id, accountId: OTHER })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
});

test("Quick add parses trailing words and replays the same idempotency key", async () => {
  const env = setup();
  const k = key();
  const added = data<{ id: string; title: string; tags: string[] }>(
    await env.host({ action: "quickAdd", idempotencyKey: k, input: { text: "Draft release notes #docs" } }));
  expect(added).toMatchObject({ title: "Draft release notes", tags: ["docs"] });
  expect(data<{ id: string }>(await env.host({ action: "quickAdd", idempotencyKey: k, input: { text: "Draft release notes #docs" } })).id)
    .toBe(added.id);
});

test("Quick add rejects a stale access default before creating a task and preserves idempotent replays",async()=>{
  const env=setup();
  const first={action:"quickAdd",expectedVersion:0,idempotencyKey:key(),input:{text:"Initial task"}};
  const {id}=data<Task>(await env.host(first));
  data(await env.host({action:"setDefaultTeam",teamId:null,idempotencyKey:key(),expectedVersion:0}));
  expect(await env.host(first)).toMatchObject({ok:true,data:{id}});
  expect(await env.host({...first,idempotencyKey:key()})).toMatchObject({ok:false,code:"VERSION_CONFLICT"});
  expect(data<{items:Task[]}>(await env.host({action:"list"})).items).toHaveLength(1);
});

test("My Work merges readable Jira items with private tasks across views and remembers the last view", async () => {
  const env = setup();
  data(await env.host({ action: "create", idempotencyKey: key(), input: { title: "Private prep", dueDate: "2026-12-18" } }));
  const list = data<{ total: number; list: { rows: { issueKey: string | null; title: string }[] }; summary: { total: number } }>(
    await env.host({ action: "myTasks", view: "list" }));
  expect(list.total).toBe(2);
  expect(list.summary.total).toBe(2);
  expect(list.list.rows.map(r => r.issueKey ?? r.title).sort()).toEqual(["PAY-1", "Private prep"]);
  expect(JSON.stringify(list)).not.toContain("SEC-9");
  expect(env.jiraCalls).toEqual([USER]);

  for (const view of ["list", "board", "calendar", "timeline"]) {
    const result = await env.host({ action: "myTasks", view,filters:{statuses:["todo","in_progress","done"]} });
    const work = workSnapshot.parse(data(result));
    expect(work).toMatchObject({view,total:2,dayPreview:{date:"2026-12-18"}});
    expect(JSON.stringify(work)).not.toContain("SEC-9");
  }
  data(await env.host({ action: "savePreferences", idempotencyKey: key(), input: { lastView: "board" } }));
  expect(await env.host({ action: "myTasks" })).toMatchObject({ ok: true, data: { view: "board" } });

  // Access lost between calls: the item and its count disappear on the next read.
  env.setReadable(() => false);
  expect(await env.host({ action: "myTasks", view: "list" })).toMatchObject({ ok: true, data: { total: 1, summary: { total: 1 } } });
  expect(await env.host({action:"applyMyDay",expectedVersion:1,idempotencyKey:key(),
    input:{date:"2026-12-18",itemIds:["jira:20001"]}})).toMatchObject({ok:false,code:"INVALID_INPUT"});
  expect(await env.host({ action: "myTasks", view: "agenda" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
});
