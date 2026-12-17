import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { createProjectRuntime, type ProjectGrant } from "../src/forge/project-runtime";
import type { InterpretationInput } from "../src/domain/requests";

const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: request }) },
  route: (parts:TemplateStringsArray,...args:string[]) => String.raw(parts,...args.map(encodeURIComponent))
}));
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql,args) => db.prepare(sql).get(...args) as any,
    write: async (sql,args) => Number(db.prepare(sql).run(...args).changes)
  });
  const identity = { installationId: "installation", projectId: "12", accountId: "alex" };
  const flags = { revoked:false, restricted:false, stale:false, failed:false };
  const grant: ProjectGrant = {
    ...identity, canRead:true, canAnalyze:true, enabled:true,
    current: () => !flags.stale
  };
  const created = "2026-12-18T06:00:00.000Z";
  const fields = { project:{id:"12"}, labels:[], created, updated:created, description:null,
    creator:{accountId:"owner"},status:{name:"Done",statusCategory:{key:"done"}} };
  const issue = {id:"22",key:"PAY-22",fields};
  request.mockReset().mockImplementation(async (path:string) => {
    if (flags.revoked) return {ok:false,status:403};
    const comment = {
      id:"14",author:fields.creator,created,updated:created,
      ...(flags.restricted ? {visibility:{type:"role"}} : {}),
      body:{type:"doc",version:1,content:[{type:"paragraph",content:[
        {type:"mention",attrs:{id:"alex"}},{type:"text",text:" please approve release"}
      ]}]}
    };
    if (path.includes("/comment") && flags.failed) return {ok:false,status:500};
    const body = path.includes("/search/jql") ? {issues:[issue],isLast:true} :
      path.includes("/comment") ? {startAt:0,total:1,comments:[comment]} : issue;
    return {ok:true,status:200,json:async()=>body};
  });
  const interpret = vi.fn(async ({ sources }:InterpretationInput) => ({
    candidates:[{sourceId:sources[0]!.id,revision:sources[0]!.revision,unit:0,quote:"approve release",
      kind:"approval" as const,assignment:"single" as const,responderIds:["alex"],deliverable:"Release approval"}],
    claims:[]
  }));
  const options = {
    ...identity, revisions, access: async () => grant, policy:{version:"v1"}, clock:()=>created,
    interpreter:{role:"QA",modelVersion:"fake",interpret},
    budget:{reserve:vi.fn(()=>({ok:true as const,reservationId:"one"})),settle:vi.fn(),release:vi.fn()}
  };
  return { options, runtime:createProjectRuntime(options), interpret, grant, flags };
}

test("paginated as-user evidence reaches Track B and durable results remain viewer-filtered", async () => {
  const { runtime, options, interpret, grant, flags } = setup();
  await runtime.reconcile();
  await runtime.runPending();
  expect(interpret).toHaveBeenCalledTimes(1);
  expect(options.budget.settle).toHaveBeenCalledTimes(1);
  grant.canAnalyze = false;
  const viewer = createProjectRuntime(options);
  expect((await viewer.results())[0]?.requests[0]).toMatchObject({state:"waiting",responderIds:["alex"]});
  expect(await viewer.activity()).toHaveLength(1);
  await expect(viewer.analyzeNow("22")).rejects.toThrow("NOT_AVAILABLE");
  for (const flag of ["restricted","failed","revoked","stale"] as const) {
    flags[flag] = true;
    expect(await viewer.results()).toEqual([]);
    expect(await viewer.activity()).toEqual([]);
    flags[flag] = false;
  }
  expect(await viewer.results()).toHaveLength(1);
});

test("no Jira calls or model work for missing, stale, disabled or cross-scope grants", async () => {
  const { options, grant, interpret } = setup();
  for (const access of [null, {...grant, accountId:"other"}, {...grant,installationId:"other"},
    {...grant,projectId:"other"}, {...grant,enabled:false}, {...grant,canRead:false}, {...grant,current:()=>false}]) {
    const service = createProjectRuntime({...options, access:async()=>access});
    await expect(service.analyzeNow("22")).rejects.toThrow("NOT_AVAILABLE");
    expect(await service.results()).toEqual([]);
  }
  expect(request).not.toHaveBeenCalled();
  expect(interpret).not.toHaveBeenCalled();
});

test("a grant revoked in flight or a newly restricted comment cannot be committed", async () => {
  for (const flag of ["stale","restricted"] as const) {
    const { runtime, options, flags, interpret } = setup();
    const original = interpret.getMockImplementation()!;
    interpret.mockImplementationOnce(async input => { flags[flag] = true; return original(input); });
    await expect(runtime.analyzeNow("22")).rejects.toThrow("NOT_AVAILABLE");
    flags[flag] = false;
    const reopened = createProjectRuntime(options);
    expect(await reopened.results()).toEqual([]);
    expect(await reopened.activity()).toEqual([]);
  }
});
