import {PROJECT_RESOURCES} from "../src/forge/hosts/project";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { channelSnapshot } from "../src/forge/channels";
import { RevisionStore } from "../src/forge/storage";
import { studioCall } from "../src/forge/studio-host";
import type { OutgoingReport } from "../src/forge/studio-report-delivery";
import { StudioReportRuntime, commandReport, type WorkflowReportSource } from "../src/forge/studio-report-runtime";
import { publishTeamChannels, type TeamAssignment } from "../src/forge/team-channels";

// Synthetic accounts, rooms and issues. Jira is a fake that answers per issue key and per caller; no model, no transport.
const jira = vi.hoisted(() => ({
  issues: new Map<string, number | "throw">(),
  permissions: 200 as number | "throw",
  calls: [] as { account: string | undefined; path: string }[]
}));
vi.mock("@forge/api", () => ({
  getAppContext: () => ({ installationAri: { installationId: "install" } }),
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args),
  default: { asUser: (account?: string) => ({ requestConfluence: vi.fn(), requestJira: async (path: string) => {
    jira.calls.push({ account, path });
    if (path.includes("/mypermissions")) {
      if (jira.permissions === "throw") throw Error("network");
      return { ok: jira.permissions === 200, status: jira.permissions,
        json: async () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }) };
    }
    if (path.includes("/search/jql")) {
      const visible = jira.issues.get("PAY-1") === 200;
      return { ok: true, json: async () => ({ issues: visible ? [
        {id:"13", key:"PAY-1", fields:{project:{id:"33"}, labels:[], security:null}}
      ] : [] }) };
    }
    const key = /^\/rest\/api\/3\/issue\/([^?/]+)\?/.exec(path)?.[1];
    if (!key) throw Error("Unexpected Jira request: " + path);
    const status = jira.issues.get(key) ?? 404;
    if (status === "throw") throw Error("network");
    return { ok: status === 200, status, json: async () => ({ id: "1", key }) };
  } }) }
}));
beforeEach(() => { jira.issues.clear(); jira.permissions = 200; jira.calls.length = 0; });

const owner = { installationId: "install", accountId: "owner" };
const area = { installationId: "install", area: "personal", ownerId: "owner" } as const;
const ctx = { accountId: "owner", cloudId: "site", installContext: "ari:cloud:jira::site/site",
  installation: { ari: { installationId: "install" } } };

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  // The producer side: delivers with permissive fakes so that only the interactive listing is under test.
  const producer = (room?: () => Promise<any>) => new StudioReportRuntime(store, {
    evidenceAccess: async () => true, workflowAccess: async () => true, ...(room ? { room } : {}) });
  let n = 0;
  const call = (name: string, fields: Record<string, unknown> = {}, context: unknown = ctx,
    scope: "personal" | "shared" = "personal"): Promise<any> =>
    studioCall(store, context, scope, { name, payload: { requestId: "r" + (++n), ...fields } });
  const inbox = async () => {
    const result = await call("reports.inbox");
    expect(result.ok).toBe(true);
    return result.data as { incidentId: string; summary: string; acknowledged: boolean }[];
  };
  return { store, producer, call, inbox };
}

const issueReport = (id: string, refs: string[], route: OutgoingReport["route"] = { kind: "owner" }): OutgoingReport => ({
  eventId: "e:" + id, incidentId: "i:" + id, version: 1, eventType: "risk_detected", severity: "Critical",
  sourceRefs: refs, rootTaskId: "root:" + id, taskId: "task:" + id, origin: "personal", summary: "Report " + id, route });

test("the owner's inbox lists a delivered report while its issue is readable as the caller", async () => {
  const w = world();
  jira.issues.set("PAY-1", 200);
  expect(await w.producer().emit(owner, issueReport("a", ["issue:PAY-1"]))).toMatchObject({ outcome: "delivered" });
  jira.calls.length = 0;

  const listed = await w.inbox();
  expect(listed).toEqual([expect.objectContaining({ incidentId: "i:a", summary: "Report a", acknowledged: false })]);
  // Routing detail, references and ownership stay on the server.
  for (const key of ["sourceRefs", "route", "origin", "ownerAccountId", "deliveryKey", "recipientId"])
    expect(listed[0]).not.toHaveProperty(key);
  // The evidence was read in the caller's own interactive session, never through a stored account.
  const reads = jira.calls.filter(c => c.path.startsWith("/rest/api/3/issue/PAY-1?"));
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every(c => c.account === undefined)).toBe(true);
});

test("a report disappears when the issue is revoked or cannot be checked, and returns with access", async () => {
  const w = world();
  jira.issues.set("PAY-1", 200);
  jira.issues.set("PAY-2", 200);
  await w.producer().emit(owner, issueReport("a", ["issue:PAY-1"]));
  await w.producer().emit(owner, issueReport("b", ["issue:PAY-2"]));
  await w.producer().emit(owner, issueReport("both", ["issue:PAY-1", "issue:PAY-2"]));
  expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:both", "i:b", "i:a"]);

  for (const lost of [403, 404, 401, 500, 429, "throw"] as const) {
    jira.issues.set("PAY-1", lost);
    expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:b"]);
  }
  jira.issues.set("PAY-1", 200);
  expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:both", "i:b", "i:a"]);
});

test("references nobody can check interactively are denied, alone or beside a readable issue", async () => {
  const w = world();
  jira.issues.set("PAY-1", 200);
  const refs = [["message:task-1"], ["run:call-1"], ["task:t-1"], ["attachment:f-1"], ["issue:not a key"], ["PAY-1"],
    ["issue:PAY-1", "run:call-1"], ["issue:PAY-1", "task:t-1"]];
  for (const [i, some] of refs.entries())
    expect(await w.producer().emit(owner, issueReport("u" + i, some))).toMatchObject({ outcome: "delivered" });
  await w.producer().emit(owner, issueReport("ok", ["issue:PAY-1"]));
  expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:ok"]);
  // A deployment route has no room to ask either.
  await w.producer().emit(owner, issueReport("dep", ["run:call-2"],
    { kind: "deployment", scope: { scopeType: "personal", ownerAccountId: "owner", installationId: "install" }, deploymentId: "dep" }));
  expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:ok"]);
});

test("another account, another installation and the project page never see or acknowledge the owner's reports", async () => {
  const w = world();
  jira.issues.set("PAY-1", 200);
  await w.producer().emit(owner, issueReport("a", ["issue:PAY-1"]));

  const other = { ...ctx, accountId: "other" };
  expect(await w.call("reports.inbox", {}, other)).toMatchObject({ ok: true, data: [] });
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" }, other)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  const elsewhere = { ...ctx, installation: { ari: { installationId: "elsewhere" } } };
  expect(await w.call("reports.inbox", {}, elsewhere)).toMatchObject({ ok: true, data: [] });
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" }, elsewhere)).toMatchObject({ ok: false });

  const projectPage = { ...ctx, extension: { project: { id: "10" } } };
  expect(await w.call("reports.inbox", {}, projectPage, "shared")).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" }, projectPage, "shared")).toMatchObject({ ok: false });
  // The browser cannot name an owner, a route or references.
  expect(await w.call("reports.inbox", { ownerAccountId: "owner" }, other)).toMatchObject({ ok: false });
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a", ownerAccountId: "owner" }, other)).toMatchObject({ ok: false });

  expect(await w.inbox()).toEqual([expect.objectContaining({ incidentId: "i:a", acknowledged: false })]);
});

test("acknowledging needs the report to be readable now, and is checked again after revocation", async () => {
  const w = world();
  jira.issues.set("PAY-1", 200);
  jira.issues.set("PAY-2", 200);
  await w.producer().emit(owner, issueReport("a", ["issue:PAY-1"]));
  await w.producer().emit(owner, issueReport("b", ["issue:PAY-2"]));

  // Revoked or unknown: the incident is neither confirmed nor changed.
  for (const lost of [403, 500, "throw"] as const) {
    jira.issues.set("PAY-1", lost);
    expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  }
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:missing" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  // The denial reads the same whether the incident exists or not.
  const denied = [await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" }), await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:missing" })]
    .map(({ requestId, ...rest }) => rest);
  expect(denied[0]).toEqual(denied[1]);

  jira.issues.set("PAY-1", 200);
  expect(await w.inbox()).toEqual([expect.objectContaining({ incidentId: "i:b", acknowledged: false }),
    expect.objectContaining({ incidentId: "i:a", acknowledged: false })]);

  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "i:a" })).toMatchObject({ ok: true, data: { acknowledged: true } });
  expect(await w.inbox()).toEqual([expect.objectContaining({ incidentId: "i:b", acknowledged: false }),
    expect.objectContaining({ incidentId: "i:a", acknowledged: true })]);
  // An acknowledged report is still hidden once its issue is lost.
  jira.issues.set("PAY-1", 403);
  expect((await w.inbox()).map(e => e.incidentId)).toEqual(["i:b"]);
});

function assignment(): TeamAssignment {
  return {
    assignmentId: "asgn-one",
    deployment: {
      deploymentId: "dep-1", teamDefinitionId: "def", definitionVersion: 1, deploymentVersion: 1,
      scope: { installationId: "install", scopeType: "personal", ownerAccountId: "owner" },
      status: "Active", name: "Delivery", leaderMode: "ai_leader", leaderAgentId: "qa",
      leaderPreset: "Manager", aiMemberCount: 1, connectedProjectIds: [],
      members: [{ agentId: "qa", roleId: "QA Engineer", groups: [] }],
      groups: [], filters: {}, agentOverrides: {}, deployedAt: "2026-01-01", updatedAt: "2026-01-01"
    },
    humans: [{ id: "owner", name: "Sam", canSend: true, canPin: true }],
    agents: [{ id: "qa", name: "Quinn", roleId: "QA Engineer", consented: true }]
  };
}

test("a room report is listed only while the caller's room is current, checked in the caller's own session", async () => {
  const w = world();
  await publishTeamChannels(w.store, area, owner, 0, [assignment()]);
  const snapshot = (await channelSnapshot(w.store, area, owner, async () => true))!;
  const roomId = snapshot.rooms.find(r => r.kind === "team")!.id;
  const grant = (await snapshot.live(owner, roomId))!;
  const source: WorkflowReportSource = { taskId: "task-1", rootTaskId: "root-1", teamId: grant.room.teamId, scope: area,
    roomId, roomKind: "team", scopeKey: snapshot.scopeKey, dependencies: [], stopEpoch: 0 };
  // Delivered through the room: its only evidence is the workflow message, which the room vouches for.
  expect(await w.producer(async () => grant).emit(owner, commandReport(source, "Critical", "Release blocked")))
    .toMatchObject({ outcome: "delivered" });
  // A room report that also names an issue: no interactive check proves that issue inside a room.
  jira.issues.set("PAY-1", 200);
  await w.producer(async () => ({ ...grant, canRead: () => true })).emit(owner,
    commandReport({ ...source, taskId: "task-2", dependencies: [{ kind: "issue", id: "PAY-1" }] }, "Critical", "With an issue"));
  jira.calls.length = 0;

  expect((await w.inbox()).map(e => e.summary)).toEqual(["Release blocked"]);
  expect(jira.calls.length).toBeGreaterThan(0);
  expect(jira.calls.every(c => c.account === undefined)).toBe(true);

  // The caller's Jira session is refused or cannot be checked: the room is not established.
  for (const lost of [401, 403, 500, "throw"] as const) {
    jira.permissions = lost;
    expect(await w.inbox()).toEqual([]);
    expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "report:task-1" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  }
  jira.permissions = 200;
  expect(await w.inbox()).toHaveLength(1);

  // The room was withdrawn after delivery: the stored route no longer matches anything current.
  await publishTeamChannels(w.store, area, owner, 1, []);
  expect(await w.inbox()).toEqual([]);
  expect(await w.call("reports.acknowledge", { expectedVersion: 1, incidentId: "report:task-1" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  // Publishing the same team again is a new directory revision; the old route stays unproven.
  await publishTeamChannels(w.store, area, owner, 2, [assignment()]);
  expect(await w.inbox()).toEqual([]);
});

test("the personal bridge rechecks a project room and its Jira dependency before display and acknowledgement",async()=>{
  const w=world();
  const scope={area:"project",installationId:"install",projectId:"33"} as const;
  const team=assignment();
  const shared={...team,deployment:{...team.deployment,scope:{scopeType:"shared" as const,
    installationId:"install",projectId:"33"},connectedProjectIds:["33"]}};
  await publishTeamChannels(w.store,scope,{...owner,canManageProject:true},0,[shared]);
  const put=(key:string,value:unknown)=>w.store.transition(scope,key,null,()=>({state:value,result:null}));
  await put("studio:deployments:v1",{channelDirectoryVersion:1,deployments:[{...shared,agentConsents:{qa:true}}]});
  await put(PROJECT_RESOURCES.settings,{rev:1,data:{enabled:true,paused:false,excludedLabels:[]}});
  await put(PROJECT_RESOURCES.tracking,{rev:1,data:{runtime:{issues:[{issueId:"13",phase:"current"}]}}});
  const view=(await channelSnapshot(w.store,scope,owner,async()=>true))!;
  const roomId=view.rooms.find(r=>r.kind==="project")!.id;
  const grant=(await view.live(owner,roomId))!;
  const source:WorkflowReportSource={scope,roomId,roomKind:"project",teamId:grant.room.teamId,scopeKey:view.scopeKey,
    taskId:"job",rootTaskId:"job",stopEpoch:0,dependencies:[{kind:"issue",id:"13"}]};
  const report=commandReport(source,"Critical","Project update");
  await w.producer(async()=>({...grant,canRead:()=>true})).emit(owner,report);
  jira.issues.set("PAY-1",200);
  expect(await w.inbox()).toMatchObject([{summary:"Project update",acknowledged:false}]);
  jira.issues.set("PAY-1",403);
  expect(await w.inbox()).toEqual([]);
  expect(await w.call("reports.acknowledge",{incidentId:report.incidentId,expectedVersion:1})).toMatchObject({ok:false});
  jira.issues.set("PAY-1",200);
  expect(await w.inbox()).toMatchObject([{acknowledged:false}]);
  expect(jira.calls.every(c=>c.account===undefined)).toBe(true);
});
