import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { ReleaseTeamStore } from "../src/forge/release-store";
import { RevisionStore } from "../src/forge/storage";
import { RELEASE_REVIEW_PRESET, processReleaseReview, runReleaseReview, saveReleaseTeam } from "../src/domain/release-team";
import { mina, jin, world } from "./fixtures/release-team.mjs";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql,args) => db.prepare(sql).get(...args) as any,
    write: async (sql,args) => Number(db.prepare(sql).run(...args).changes)
  });
  return { revisions, store: new ReleaseTeamStore(revisions, mina) };
}
const install = mina.installationId;
const team = {
  ...RELEASE_REVIEW_PRESET, members:[...RELEASE_REVIEW_PRESET.members],
  installationId: install, ownerAccountId: mina.accountId, teamId:"team", projectId:"PAY",
  normalizedName:"release review team", version:1, createdAt:"now", updatedAt:"now"
};
const claim = {installationId:install,ownerAccountId:mina.accountId,key:"claim",body:"body",createdAt:"now"};

test("first-write races enforce per-project and normalized-name uniqueness, then compare versions", async () => {
  const { store, revisions } = setup();
  const second = new ReleaseTeamStore(revisions, mina);
  const concurrent = await Promise.all([
    store.putTeam(team,null),
    second.putTeam({...team,teamId:"two",projectId:"NEW",name:" RELEASE   REVIEW TEAM "},null)
  ]);
  expect(concurrent.sort()).toEqual([false,true]);
  const [winner] = await store.listTeams(install,mina.accountId);
  expect(await store.putTeam({...winner!,teamId:"third",name:"New",normalizedName:"new"},null)).toBe(false);
  const next = {...winner!,version:2};
  expect(await store.putTeam(next,1)).toBe(true);
  expect(await store.putTeam(next,1)).toBe(false);
  expect(await second.getTeamById(install,winner!.teamId)).toEqual(next);
});

test("claims, private records and room messages stay isolated on reconnect and revocation", async () => {
  const { store, revisions } = setup();
  expect((await Promise.all([store.claim(claim),store.claim(claim)])).sort()).toEqual([false,true]);
  expect(await store.putTeam(team,null)).toBe(true);
  const message = {messageId:"m1",installationId:install,teamId:"team",sender:"pm" as const,
    kind:"reply" as const,text:"Ready?",createdAt:"now"};
  await Promise.all([store.appendMessage(message),store.appendMessage({...message,messageId:"m2"})]);
  expect((await store.listMessages(install,"team")).map(m=>m.sequence)).toEqual([1,2]);
  for(const other of [
    new ReleaseTeamStore(revisions,jin),
    new ReleaseTeamStore(revisions,{...mina,installationId:"other"}),
    new ReleaseTeamStore(revisions,mina,()=>false)
  ]){
    expect(await other.getTeamById(install,"team")).toBeNull();
    expect(await other.listMessages(install,"team")).toEqual([]);
    expect(await other.getClaim(install,mina.accountId,claim.key)).toBeNull();
    expect(await other.putTeam({...team,version:2},1)).toBe(false);
    await expect(other.appendMessage(message)).rejects.toThrow();
  }
});

test("a persisted release job survives worker restart and duplicate delivery", async () => {
  const { store,revisions } = setup();
  const deps = world({store});
  const saved = await saveReleaseTeam(deps,mina,{projectId:"PAY",name:"Review",reportFormat:"brief",idempotencyKey:"save"});
  if(!saved.ok) throw Error("save failed");
  const teamId = saved.data.teamId!;
  const payload = {teamId,issueRef:{issueKey:"PAY-142"},idempotencyKey:"run"};
  await Promise.all([runReleaseReview(deps,mina,payload),runReleaseReview(deps,mina,{...payload,idempotencyKey:"run2"})]);
  expect(deps.runs.jobs).toHaveLength(1);
  const worker = {...deps, store:new ReleaseTeamStore(revisions,mina)};
  const job = deps.runs.jobs[0]!;
  await processReleaseReview(worker,job);
  await processReleaseReview(worker,job);
  const tasks = await store.listTasks(install,teamId);
  expect(tasks).toHaveLength(1);
  const task = tasks[0]!;
  expect(task.state).toBe("done");
  expect(await store.putTask({...task,version:task.version+1},task.version-1)).toBe(false);
  const report = await store.getReport(install,task.reportId!);
  expect(report?.taskId).toBe(job.taskId);
  expect(await store.putReport(report!)).toBe(false);
  const other = new ReleaseTeamStore(revisions,jin);
  expect(await other.getTask(install,job.taskId)).toBeNull();
  expect(await other.getReport(install,task.reportId!)).toBeNull();
});

test("revoked claim attempts fail closed instead of signaling a retryable duplicate", async () => {
  const { revisions } = setup();
  const revoked = new ReleaseTeamStore(revisions,mina,()=>false);
  await expect(revoked.claim(claim)).rejects.toThrow("NOT_AVAILABLE");
});
