import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic accounts and projects only. No Jira or model is called.
function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const host = () => new TrackCPersistentHost(revisions);
  const personal = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
  const shared = { scopeType: "shared" as const, projectId: "43", installationId: "inst" };
  const as = (scope: typeof personal | typeof shared, canManageProject = false, accountId = "mina") =>
    (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
      liveOperation(host(), scope, { accountId, installationId: "inst", canManageProject }, name, fields, async () => true);
  const agent = async (scope: typeof personal | typeof shared, name: string, publish = true): Promise<any> => {
    const saved = await host().saveDefinition(scope, { kind: "agent", name, roleOrTemplateId: "PM" });
    return publish ? host().publishDefinition(scope, saved.definitionId, saved.version) : saved;
  };
  const team = async (scope: typeof personal | typeof shared, name = "Release"): Promise<any> => {
    const saved = await host().saveDefinition(scope, { kind: "team", name, roleOrTemplateId: "TEAM-02" });
    return host().publishDefinition(scope, saved.definitionId, saved.version);
  };
  return { call: as(personal), as, host, personal, shared, agent, team,
    raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

test("two agents from the same role keep their own instructions and report format through edits", async () => {
  const { call, agent, host, personal } = world();
  const first = await agent(personal, "Release PM");
  const second = await agent(personal, "Support PM");

  await expect(call("studio.edit", { definitionId: first.definitionId, expectedVersion: 7, patch: { goal: "x" } })).rejects.toThrow();
  const edited = await call("studio.edit", { definitionId: first.definitionId, expectedVersion: 1,
    patch: { instructions: "Lead with release risks.", reportFormat: "Detailed", goal: "Ship safely" } });
  expect(edited).toMatchObject({ version: 2, status: "Draft", publishedVersion: 1, instructions: "Lead with release risks.",
    reportFormat: "Detailed", roleId: "PM", permissionPreset: first.permissionPreset, autonomyLevel: first.autonomyLevel });
  // Names that differ only by case or spacing are the same name.
  await expect(call("studio.edit", { definitionId: first.definitionId, expectedVersion: 2, patch: { name: "  support   pm " } })).rejects.toThrow();
  // An edit cannot widen permissions or autonomy.
  await expect(call("studio.edit", { definitionId: first.definitionId, expectedVersion: 2, patch: { permissionPreset: "Trusted" } })).rejects.toThrow();
  await expect(call("studio.edit", { definitionId: first.definitionId, expectedVersion: 2, patch: { autonomyLevel: "D" } })).rejects.toThrow();

  const items = await host().listDefinitions(personal);
  expect(items.find(d => d.definitionId === second.definitionId)).toMatchObject({ version: 1, reportFormat: second.reportFormat, instructions: second.instructions });
  expect(items.find(d => d.definitionId === first.definitionId)).toMatchObject({ version: 2, reportFormat: "Detailed" });
  const live = await host().publishDefinition(personal, first.definitionId, 2);
  expect(live).toMatchObject({ status: "Active", publishedVersion: 2 });
});

test("versions are compared, restored as a new draft, and a duplicate starts unpublished", async () => {
  const { call, agent, personal } = world();
  const base = await agent(personal, "Release PM");
  await call("studio.edit", { definitionId: base.definitionId, expectedVersion: 1, patch: { instructions: "Second wording" } });
  const { versions } = await call("studio.versions", { definitionId: base.definitionId });
  expect(versions.map((v: { version: number }) => v.version)).toEqual([1, 2]);
  expect(versions[1]).toMatchObject({ changedFields: expect.arrayContaining(["instructions"]) });
  expect(JSON.stringify(versions[1].changes.instructions)).toContain("Second wording");

  await expect(call("studio.restore", { definitionId: base.definitionId, expectedVersion: 2, version: 9 })).rejects.toThrow();
  const restored = await call("studio.restore", { definitionId: base.definitionId, expectedVersion: 2, version: 1 });
  expect(restored).toMatchObject({ version: 3, status: "Draft", restoredFromVersion: 1, publishedVersion: 1 });
  expect(restored.instructions).toBe(base.instructions);

  await expect(call("studio.duplicate", { definitionId: base.definitionId, name: "release pm" })).rejects.toThrow();
  const copy = await call("studio.duplicate", { definitionId: base.definitionId, name: "Release PM (EU)" });
  expect(copy).toMatchObject({ kind: "agent", version: 1, status: "Draft", publishedVersion: null, createdVia: "clone", roleId: "PM" });
  expect(copy.definitionId).not.toBe(base.definitionId);
  expect((await call("studio.versions", { definitionId: copy.definitionId })).versions).toHaveLength(1);
});

test("agents are placed in and removed from a team, and removing the AI leader hands leadership to the user", async () => {
  const { call, agent, team, personal } = world();
  const squad = await team(personal);
  expect(squad.leaderMode).toBe("ai_leader");
  const leaderId: string = squad.leaderAgentId;
  const mine = await agent(personal, "Release PM");
  const draft = await agent(personal, "Unpublished PM", false);

  await expect(call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: [draft.definitionId] })).rejects.toThrow();
  await expect(call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: ["agent-404"] })).rejects.toThrow();
  const placed = await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: [mine.definitionId] });
  expect(placed).toMatchObject({ version: 2, status: "Draft", publishedVersion: 1, leaderAgentId: leaderId });
  expect(placed.members.at(-1)).toMatchObject({ agentId: mine.definitionId, roleId: "PM", isHuman: false });
  await expect(call("studio.members", { definitionId: squad.definitionId, expectedVersion: 2, add: [mine.definitionId] })).rejects.toThrow();

  const removed = await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 2, remove: [leaderId] });
  // No other AI is promoted on its own. The user leads until they name a leader.
  expect(removed).toMatchObject({ version: 3, leaderMode: "user_leader", leaderAgentId: null });
  expect(removed.members.some((m: { agentId: string }) => m.agentId === leaderId)).toBe(false);
  await expect(call("studio.members", { definitionId: squad.definitionId, expectedVersion: 3, remove: ["not-a-member"] })).rejects.toThrow();
});

test("a team cannot hold more than 15 AI members", async () => {
  const { call, agent, team, personal } = world();
  const squad = await team(personal);
  const current = squad.members.filter((m: { isHuman?: boolean }) => !m.isHuman).length;
  const ids: string[] = [];
  for (let i = 0; i < 16 - current; i += 1) ids.push((await agent(personal, "Agent " + i)).definitionId);
  await expect(call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: ids })).rejects.toThrow();
  const full = await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: ids.slice(1) });
  expect(full.members.filter((m: { isHuman?: boolean }) => !m.isHuman)).toHaveLength(15);
});

test("a definition in use cannot be removed, and a removed one leaves no versions behind", async () => {
  const { call, agent, team, host, personal, raw } = world();
  const squad = await team(personal);
  const mine = await agent(personal, "Release PM");
  await call("studio.edit", { definitionId: mine.definitionId, expectedVersion: 1, patch: { instructions: "REMOVE_MARK wording" } });
  expect(raw()).toContain("REMOVE_MARK");

  await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: [mine.definitionId] });
  await expect(call("studio.remove", { definitionId: mine.definitionId, expectedVersion: 2 })).rejects.toThrow();
  await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 2, remove: [mine.definitionId] });
  await expect(call("studio.remove", { definitionId: mine.definitionId, expectedVersion: 1 })).rejects.toThrow();
  expect(await call("studio.remove", { definitionId: mine.definitionId, expectedVersion: 2 })).toBeNull();
  expect(raw()).not.toContain("REMOVE_MARK");
  await expect(call("studio.versions", { definitionId: mine.definitionId })).rejects.toThrow();

  await host().publishDefinition(personal, squad.definitionId, 3);
  const deployed = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  await expect(call("studio.remove", { definitionId: squad.definitionId, expectedVersion: 3 })).rejects.toThrow();
  await call("studio.revoke", { deploymentId: deployed.deploymentId, expectedVersion: deployed.deploymentVersion });
  expect(await call("studio.remove", { definitionId: squad.definitionId, expectedVersion: 3 })).toBeNull();
  expect(await host().listDefinitions(personal)).toEqual([]);
});

test("a published change reaches a running team only through an explicit redeploy", async () => {
  const { call, team, host, personal } = world();
  const squad = await team(personal);
  const first = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: ["43"] });
  expect(first).toMatchObject({ definitionVersion: 1, status: "Active" });

  await call("studio.edit", { definitionId: squad.definitionId, expectedVersion: 1, patch: { purpose: "Ship the December release" } });
  // An unpublished draft is never deployed.
  await expect(call("studio.redeploy", { deploymentId: first.deploymentId, expectedVersion: first.deploymentVersion })).rejects.toThrow();
  expect((await call("studio.deployments"))[0]).toMatchObject({ deploymentId: first.deploymentId, definitionVersion: 1, status: "Active" });

  await host().publishDefinition(personal, squad.definitionId, 2);
  await expect(call("studio.redeploy", { deploymentId: first.deploymentId, expectedVersion: 99 })).rejects.toThrow();
  const next = await call("studio.redeploy", { deploymentId: first.deploymentId, expectedVersion: first.deploymentVersion });
  expect(next).toMatchObject({ definitionVersion: 2, status: "Active", connectedProjectIds: ["43"] });
  expect(next.deploymentId).not.toBe(first.deploymentId);
  const all = await call("studio.deployments");
  expect(all.find((d: { deploymentId: string }) => d.deploymentId === first.deploymentId)).toMatchObject({ status: "Undeployed" });
  expect(all.filter((d: { status: string }) => d.status === "Active")).toHaveLength(1);
});

test("personal and shared libraries stay separate and shared changes need project administration", async () => {
  const { as, agent, team, personal, shared } = world();
  const mine = await agent(personal, "Release PM");
  const sharedAgent = await agent(shared, "Project PM");
  const sharedTeam = await team(shared, "Project team");
  const member = as(shared, false), admin = as(shared, true), me = as(personal);

  for (const [name, fields] of [
    ["studio.edit", { definitionId: sharedAgent.definitionId, expectedVersion: 1, patch: { goal: "x" } }],
    ["studio.duplicate", { definitionId: sharedAgent.definitionId, name: "Copy" }],
    ["studio.members", { definitionId: sharedTeam.definitionId, expectedVersion: 1, add: [sharedAgent.definitionId] }],
    ["studio.remove", { definitionId: sharedAgent.definitionId, expectedVersion: 1 }]
  ] as const) await expect(member(name, fields), name).rejects.toThrow();

  // A personal agent is never placed in a shared team, and a shared agent never in a personal one.
  await expect(admin("studio.members", { definitionId: sharedTeam.definitionId, expectedVersion: 1, add: [mine.definitionId + "-x"] })).rejects.toThrow();
  const personalTeam = await team(personal, "My team");
  expect(sharedAgent.definitionId).toBe(mine.definitionId);
  await me("studio.edit", { definitionId: mine.definitionId, expectedVersion: 1, patch: { instructions: "PERSONAL_ONLY wording" } });
  const placed = await admin("studio.members", { definitionId: sharedTeam.definitionId, expectedVersion: 1, add: [sharedAgent.definitionId] });
  // The same ID resolves inside each library only. Nothing personal is copied into the project.
  expect(JSON.stringify(placed)).not.toContain("PERSONAL_ONLY");
  expect(JSON.stringify(await admin("studio.versions", { definitionId: sharedAgent.definitionId }))).not.toContain("PERSONAL_ONLY");
  expect((await me("studio.versions", { definitionId: personalTeam.definitionId })).versions).toHaveLength(1);
  await expect(me("studio.versions", { definitionId: "team-99" })).rejects.toThrow();
});
test("removing an agent also deletes the memory kept for it", async () => {
  const { call, agent, personal, raw } = world();
  const mine = await agent(personal, "Release PM");
  const { proposalId } = await call("memory.propose", { agentId: mine.definitionId, text: "AGENT_MEMORY_MARK tables first" });
  await call("memory.decide", { proposalId, decision: "approve", memoryScope: "agent_common" });
  await call("memory.propose", { agentId: mine.definitionId, text: "AGENT_MEMORY_MARK pending" });
  await call("studio.remove", { definitionId: mine.definitionId, expectedVersion: 1 });
  expect(raw()).not.toContain("AGENT_MEMORY_MARK");
  await expect(call("memory.list", { agentId: mine.definitionId })).rejects.toThrow();
  expect((await call("memory.list", {})).proposals).toEqual([]);
});

test("redeploy keeps the people already in a shared team and refuses a deployment that changed meanwhile", async () => {
  const { as, team, host, shared } = world();
  const admin = as(shared, true);
  const squad = await team(shared, "Project team");
  const first = await admin("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: ["43"] });
  const people = [{ id: "mina", name: "Mina", canSend: true, canPin: true }, { id: "jin", name: "Jin", canSend: true, canPin: false }];
  const withPeople = await admin("studio.participants", { deploymentId: first.deploymentId, expectedVersion: first.deploymentVersion, humans: people });
  await admin("studio.edit", { definitionId: squad.definitionId, expectedVersion: 1, patch: { purpose: "December" } });
  const published = await host().publishDefinition(shared, squad.definitionId, 2);

  // The store itself refuses a stale version, so a revoke that lands first is not undone.
  const actor = { accountId: "mina", installationId: "inst", canManageProject: true };
  await expect(host().deployments.redeploy(actor, shared, published as never, first.deploymentId,
    { expectedPreviousVersion: first.deploymentVersion })).rejects.toThrow();

  const next = await admin("studio.redeploy", { deploymentId: first.deploymentId, expectedVersion: withPeople.deploymentVersion });
  expect(await admin("studio.participants.list", { deploymentId: next.deploymentId, expectedVersion: next.deploymentVersion }))
    .toEqual(people);
  const revoked = await admin("studio.revoke", { deploymentId: next.deploymentId, expectedVersion: next.deploymentVersion });
  await expect(host().deployments.redeploy(actor, shared, published as never, next.deploymentId,
    { expectedPreviousVersion: revoked.deploymentVersion })).rejects.toThrow();
});
