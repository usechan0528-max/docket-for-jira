import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { publishTeamChannels, type TeamAssignment } from "../src/forge/team-channels";
import { channelSnapshot } from "../src/forge/channels";
import { RevisionStore } from "../src/forge/storage";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, params) => db.prepare(sql).get(...params) as {version: number; body: string} | undefined,
    write: async (sql, params) => Number(db.prepare(sql).run(...params).changes)
  });
  return { store, db };
}
const me = { installationId: "install", accountId: "u" };
const personal = { installationId: "install", area: "personal", ownerId: "u" } as const;
const project = { installationId: "install", area: "project", projectId: "proj" } as const;
const access = async () => true;

function assignment(assignmentId: string, shared = false): TeamAssignment {
  return {
    assignmentId,
    deployment: {
      deploymentId: "dep-1", teamDefinitionId: "def", definitionVersion: 1, deploymentVersion: 1,
      scope: shared ? { installationId: "install", scopeType: "shared", projectId: "proj" }
        : { installationId: "install", scopeType: "personal", ownerAccountId: "u" },
      status: "Active", name: "Delivery", leaderMode: "ai_leader", leaderAgentId: "qa",
      leaderPreset: "Manager", aiMemberCount: 2, connectedProjectIds: ["proj"],
      members: [
        { agentId: "qa", roleId: "QA Engineer", groups: [] },
        { agentId: "coach", roleId: "Work Coach", groups: [], requiresConsent: true }
      ],
      groups: [], filters: {}, agentOverrides: {}, deployedAt: "2026-01-01", updatedAt: "2026-01-01"
    },
    humans: [
      { id: "u", name: "Sam", canSend: true, canPin: true },
      ...(shared ? [{ id: "v", name: "Alex", canSend: false, canPin: false }] : [])
    ],
    agents: [
      { id: "qa", name: "Quinn", roleId: "QA Engineer", consented: true },
      { id: "coach", name: "Coach", roleId: "Work Coach", consented: false }
    ]
  };
}

test("assignment identities isolate teams and DMs even if deployment counters restart", async () => {
  const { db, store } = setup();
  try {
    const first = assignment("persistent-first");
    const second = assignment("persistent-second");
    const publish = (version: number, set: TeamAssignment[]) =>
      publishTeamChannels(store, personal, me, version, set);
    await publish(0, [first, second]);
    const snapshot = await channelSnapshot(store, personal, me, access);
    expect(snapshot?.rooms.map(r => r.kind)).toEqual(["team", "dm", "team", "dm"]);
    const ids = snapshot!.rooms.map(r => r.id);
    expect(new Set(ids).size).toBe(4);
    expect(JSON.stringify(snapshot!.rooms)).not.toContain("Coach");
    const request = { roomId: ids[1], requestId: "msg", scopeKey: snapshot!.scopeKey,
      action: { type: "send", message: { text: "Only first" } } };
    expect((await snapshot!.apply(request)).ok).toBe(true);
    await publish(1, [{ ...first, deployment: { ...first.deployment, deploymentId: "dep-2", deploymentVersion: 2 } }, second]);
    const next = await channelSnapshot(store, personal, me, access);
    expect(next?.rooms.map(r => r.id)).toEqual(ids);
    expect(next?.rooms.map(r => r.messages.length)).toEqual([0, 1, 0, 0]);
    await publish(2, []);
    expect((await next!.apply({ ...request, requestId: "late", scopeKey: next!.scopeKey })).ok).toBe(false);
    expect((await channelSnapshot(store, personal, me, access))?.rooms).toEqual([]);
    await expect(publish(1, [first])).rejects.toThrow("VERSION_CONFLICT");
  } finally { db.close(); }
});

test("project publication requires admin rights and confines each DM to one human and one agent", async () => {
  const { db, store } = setup();
  try {
    const team = assignment("shared", true);
    const admin = { ...me, canManageProject: true };
    await expect(publishTeamChannels(store, project, me, 0, [team])).rejects.toThrow();
    await expect(publishTeamChannels(store, project, admin, 0, [team, assignment("x", true)])).rejects.toThrow();
    await publishTeamChannels(store, project, admin, 0, [team]);
    const owner = await channelSnapshot(store, project, me, access);
    const reader = await channelSnapshot(store, project, { ...me, accountId: "v" }, access);
    expect(reader?.rooms.map(r => r.kind)).toEqual(["project", "dm"]);
    expect(owner?.rooms[0]?.id).toBe(reader?.rooms[0]?.id);
    expect(owner?.rooms[1]?.id).not.toBe(reader?.rooms[1]?.id);
    expect(owner?.rooms.every(r => r.canPin && r.canSend)).toBe(true);
    expect(reader?.rooms.every(r => !r.canPin && !r.canSend)).toBe(true);
    expect(reader?.rooms[1]?.mentions).not.toContain("@Sam");
  } finally { db.close(); }
});

test("misbound, inactive or malformed assignments fail before replacing the last valid projection", async () => {
  const { db, store } = setup();
  try {
    const a = assignment("stable");
    const invalid: TeamAssignment[][] = [
      [a, a], [assignment("dep-1")], [assignment("foreign", true)],
      [{ ...a, deployment: { ...a.deployment, status: "Paused" } }],
      [{ ...a, agents: [{ id: "other", name: "Agent", roleId: "PM", consented: true }] }],
      [{ ...a, humans: [{ id: "u", name: "Sam" } as TeamAssignment["humans"][number]] }]
    ];
    for (const set of invalid) await expect(publishTeamChannels(store, personal, me, 0, set)).rejects.toThrow();
    expect(await publishTeamChannels(store, personal, me, 0, [a])).toBe(1);
  } finally { db.close(); }
});
