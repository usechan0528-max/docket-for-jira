import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { channelSnapshot, publishRooms } from "../src/forge/channels";
import { publishTeamChannels, type TeamAssignment } from "../src/forge/team-channels";
import { RevisionStore } from "../src/forge/storage";

const actor = { installationId: "site", accountId: "human-0", canManageProject: true };
const scope = { area: "project", projectId: "p", installationId: "site" } as const;
const agents = Array.from({ length: 15 }, (_, i) => ({
  id: "qa-" + i, name: "Quinn " + i, roleId: "QA Engineer" as const, consented: true
}));
const assignment: TeamAssignment = {
  assignmentId: "permanent-team",
  humans: Array.from({ length: 30 }, (_, i) => ({
    id: "human-" + i, name: "Reader " + i, canSend: true, canPin: false
  })),
  agents,
  deployment: {
    deploymentId: "dep-1", teamDefinitionId: "definition", name: "Review", status: "Active",
    definitionVersion: 1, deploymentVersion: 1,
    scope: { installationId: "site", scopeType: "shared", projectId: "p" },
    leaderMode: "leaderless", leaderAgentId: null, leaderPreset: "Manager",
    members: agents.map(a => ({ agentId: a.id, roleId: a.roleId, groups: [] })),
    groups: [], aiMemberCount: agents.length, connectedProjectIds: ["p"], filters: {},
    agentOverrides: {}, deployedAt: "2026-12-01", updatedAt: "2026-12-01"
  }
};

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  return { store, db };
}

test("a full project directory stores one deployment and rechecks read access per snapshot", async () => {
  const { db, store } = setup();
  try {
    await publishTeamChannels(store, scope, actor, 0, [assignment]);
    const row = db.prepare("SELECT body FROM docket_state").get()!;
    const body = String(row.body);
    expect(JSON.parse(body).value.rooms).toHaveLength(451);
    expect(body.match(/"deploymentVersion":/g)).toHaveLength(1);
    expect(Buffer.byteLength(body)).toBeLessThan(750_000);
    const recheck = vi.fn(async () => true);
    const view = await channelSnapshot(store, scope, actor, recheck);
    expect(view?.rooms).toHaveLength(16);
    expect(recheck).toHaveBeenCalledTimes(2);
    const revoked = vi.fn(async () => false).mockResolvedValueOnce(true);
    expect(await channelSnapshot(store, scope, actor, revoked)).toBeNull();
  } finally { db.close(); }
});

test("legacy embedded deployments remain readable and migrate on the next replacement", async () => {
  const { db, store } = setup();
  try {
    const room = {
      id: "legacy", title: "Existing", kind: "project" as const, deployment: assignment.deployment,
      deploymentId: assignment.deployment.deploymentId, teamId: "definition",
      agents, humans: assignment.humans, canSend: true, canPin: false
    };
    const data = { rooms: [room], version: 1 };
    await store.transition(scope, "messenger:deployments", data, state => ({ state, result: null }));
    const view = await channelSnapshot(store, scope, actor, async () => true);
    expect(view?.rooms[0]?.id).toBe("legacy");
    await publishRooms(store, scope, actor.accountId, 1, [room]);
    expect((await channelSnapshot(store, scope, actor, async () => true))?.rooms[0]?.id).toBe("legacy");
    expect((await view!.apply({ scopeKey: view!.scopeKey, requestId: "stale", roomId: "legacy",
      action: { type: "send", message: { text: "stale" } } })).ok).toBe(false);
  } finally { db.close(); }
});

test("scheduled sends still recheck permission before publishing", async () => {
  const { db, store } = setup();
  const now = vi.spyOn(Date, "now").mockReturnValue(100);
  try {
    await publishTeamChannels(store, scope, actor, 0, [assignment]);
    const view = (await channelSnapshot(store, scope, actor, async () => true))!;
    expect((await view.apply({ roomId: view.rooms[0]!.id, scopeKey: view.scopeKey, requestId: "later",
      action: { type: "send", message: { text: "Scheduled", sendAt: 150 } } })).ok).toBe(true);
    now.mockReturnValue(200);
    const blocked = vi.fn(async () => false).mockResolvedValueOnce(true);
    expect(await channelSnapshot(store, scope, actor, blocked)).toBeNull();
    const check = vi.fn(async () => true);
    const access = vi.fn(async (_subject:{accountId:string}) => true);
    const confirmed = await channelSnapshot(store, scope, actor, check, {access});
    expect(access.mock.calls.map(([recipient])=>recipient.accountId)).toEqual(assignment.humans.map(h=>h.id));
    expect(confirmed?.rooms[0]?.messages).toHaveLength(1);
    expect(check.mock.calls.length).toBeGreaterThan(2);
  } finally { now.mockRestore(); db.close(); }
});
