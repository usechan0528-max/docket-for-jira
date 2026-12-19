import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic accounts and projects only. No Jira or model is called.
function world(readable: (projectId: string) => boolean = () => true) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const host = () => new TrackCPersistentHost(revisions, { nowMs: () => Date.parse("2026-12-19T09:00:00Z") });
  const personal = (ownerAccountId = "mina") => ({ scopeType: "personal" as const, ownerAccountId, installationId: "inst" });
  const shared = (projectId = "43") => ({ scopeType: "shared" as const, projectId, installationId: "inst" });
  type AnyScope = ReturnType<typeof personal> | ReturnType<typeof shared>;
  const as = (scope: AnyScope, accountId = "mina", canManageProject = false) =>
    (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
      liveOperation(host(), scope, { accountId, installationId: "inst", canManageProject }, name, fields, async id => readable(id));
  const agent = async (scope: AnyScope, name: string): Promise<any> => {
    const saved = await host().saveDefinition(scope, { kind: "agent", name, roleOrTemplateId: "PM" });
    return host().publishDefinition(scope, saved.definitionId, saved.version);
  };
  const team = async (scope: AnyScope, name = "Release", templateId = "TEAM-02"): Promise<any> => {
    const saved = await host().saveDefinition(scope, { kind: "team", name, roleOrTemplateId: templateId });
    return host().publishDefinition(scope, saved.definitionId, saved.version);
  };
  return { as, host, personal, shared, agent, team, call: as(personal()),
    raw: () => JSON.stringify(db.prepare("SELECT record_key, body FROM docket_state").all()) };
}

test("groups are single-level, uniquely named and reference only current members", async () => {
  const { call, team, personal, host } = world();
  const squad = await team(personal());
  const [a, b] = squad.members.filter((m: any) => !m.isHuman).map((m: any) => m.agentId);
  const target = { definitionId: squad.definitionId, expectedVersion: 1 };

  // Nesting and sub-leaders are not part of the input at all.
  await expect(call("studio.groups", { ...target, groups: [{ name: "QA", members: [a], parentGroupId: "g1" }] })).rejects.toThrow();
  await expect(call("studio.groups", { ...target, groups: [{ name: "QA", members: [a], subGroups: [{ name: "x", members: [] }] }] })).rejects.toThrow();
  await expect(call("studio.groups", { ...target, groups: [{ name: "QA", members: [a], subLeaderId: a }] })).rejects.toThrow();
  await expect(call("studio.groups", { ...target, groups: [{ name: "QA", members: [a] }, { name: " qa ", members: [b] }] }))
    .rejects.toThrow("DUPLICATE_NAME");
  await expect(call("studio.groups", { ...target, groups: [{ name: "QA", members: ["agent-404"] }] })).rejects.toThrow();

  const saved = await call("studio.groups", { ...target,
    groups: [{ name: "QA", roleDescription: "Checks release evidence", members: [a, b] }, { name: "Planning", members: [a] }] });
  expect(saved).toMatchObject({ version: 2, status: "Draft", publishedVersion: 1 });
  expect(saved.groups).toHaveLength(2);
  expect(saved.groups.every((g: any) => g.parentGroupId == null && g.subLeaderId == null)).toBe(true);
  const groupsOf = (id: string) => saved.members.find((m: any) => m.agentId === id).groups;
  expect(groupsOf(a)).toHaveLength(2);
  expect(groupsOf(b)).toHaveLength(1);
  // A member in two groups is still one member.
  expect(saved.members).toHaveLength(squad.members.length);

  // The running team gets the groups only after publish and deploy.
  await host().publishDefinition(personal(), squad.definitionId, 2);
  const deployed = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  expect(deployed.groups.map((g: any) => g.name)).toEqual(["QA", "Planning"]);

  // Removing a member also removes it from every group.
  const removed = await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 2, remove: [b] });
  expect(removed.members.some((m: any) => m.agentId === b)).toBe(false);
  // Clearing all groups is allowed.
  const cleared = await call("studio.groups", { definitionId: squad.definitionId, expectedVersion: 3, groups: [] });
  expect(cleared.groups).toEqual([]);
  expect(cleared.members.every((m: any) => m.groups.length === 0)).toBe(true);
});

test("an exported agent carries only definition fields and imports as an unpublished draft with default permissions", async () => {
  const { as, agent, personal, raw } = world();
  const mina = as(personal("mina"), "mina"), joon = as(personal("joon"), "joon");
  const source = await agent(personal("mina"), "Release PM");
  await mina("studio.edit", { definitionId: source.definitionId, expectedVersion: 1,
    patch: { instructions: "Lead with release risks.", reportTarget: "team_channel" } });

  const exported = await mina("studio.export", { definitionId: source.definitionId });
  expect(exported.fileName).toMatch(/\.json$/);
  const body = JSON.parse(exported.content);
  expect(body).toMatchObject({ schemaVersion: "docket.definition.v1", kind: "agent", name: "Release PM", instructions: "Lead with release risks." });
  for (const leaked of ["definitionId", "scope", "ownerAccountId", "installationId", "publishedVersion", "createdAt", "version"])
    expect(body).not.toHaveProperty(leaked);
  expect(exported.content).not.toContain("mina");
  // Another person cannot export it.
  await expect(joon("studio.export", { definitionId: source.definitionId })).rejects.toThrow();

  // A file may ask for more than its role allows. The import never grants it.
  const greedy = JSON.stringify({ ...body, permissionPreset: "Operator", autonomyLevel: "D",
    skills: [...body.skills, "skill-from-nowhere"], executionGrantsApplied: true, status: "Active", publishedVersion: 9,
    scope: { scopeType: "personal", ownerAccountId: "mina", installationId: "inst" }, memories: ["private note"] });
  const imported = await joon("studio.import", { content: greedy });
  expect(imported).toMatchObject({ kind: "agent", status: "Draft", publishedVersion: null, version: 1, createdVia: "import",
    requiresRebinding: true, executionGrantsApplied: false, permissionPreset: source.permissionPreset, name: "Release PM",
    scope: { scopeType: "personal", ownerAccountId: "joon" } });
  expect(["A", "B"]).toContain(imported.autonomyLevel);
  expect(imported.skills).not.toContain("skill-from-nowhere");
  expect(imported.skills.length).toBeLessThanOrEqual(20);
  expect(JSON.stringify(imported)).not.toContain("private note");
  expect(raw()).not.toContain("private note");

  // Same name again is refused, a new name is accepted, and neither touches the source library.
  await expect(joon("studio.import", { content: exported.content })).rejects.toThrow("DUPLICATE_NAME");
  expect(await joon("studio.import", { content: exported.content, name: "Release PM (copy)" })).toMatchObject({ name: "Release PM (copy)" });
  await expect(joon("studio.import", { content: "{not json" })).rejects.toThrow();
  await expect(joon("studio.import", { content: JSON.stringify({ kind: "agent", name: "No schema" }) })).rejects.toThrow();
  await expect(joon("studio.import", { content: JSON.stringify({ ...body, name: "Leaky", instructions: "password: hunter2" }) })).rejects.toThrow();
});

test("a definition holding credential-like text is not exported", async () => {
  const { call, agent, host, personal } = world();
  const source = await agent(personal(), "Release PM");
  // Written directly to storage: the request path already refuses such text.
  await host().changeDefinitions(personal(), state => ({ result: null,
    state: { ...state, items: state.items.map(i => i.definitionId === source.definitionId ? { ...i, instructions: "api_key = abc123" } as typeof i : i) } }));
  await expect(call("studio.export", { definitionId: source.definitionId })).rejects.toThrow();
});

test("an imported team never binds to local agents it did not name and a shared library keeps one team", async () => {
  const { as, team, agent, personal, shared } = world();
  const mina = as(personal("mina"), "mina"), joon = as(personal("joon"), "joon");
  const squad = await team(personal("mina"));
  const custom = await agent(personal("mina"), "Release PM");
  await mina("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, add: [custom.definitionId] });
  // Joon has an unrelated agent that happens to share the same local ID.
  await agent(personal("joon"), "Filler");
  const other = await agent(personal("joon"), "Private Helper");
  expect(other.definitionId).toBe(custom.definitionId);

  const exported = await mina("studio.export", { definitionId: squad.definitionId });
  expect(exported.content).not.toContain(custom.definitionId);
  const forged = JSON.parse(exported.content);
  forged.members.push({ agentId: other.definitionId, roleId: "PM", groups: [] });
  forged.leaderMode = "ai_leader";
  forged.leaderAgentId = other.definitionId;
  const imported = await joon("studio.import", { content: JSON.stringify(forged) });
  expect(imported).toMatchObject({ kind: "team", status: "Draft", publishedVersion: null, requiresRebinding: true });
  expect(imported.members.some((m: any) => m.agentId === other.definitionId)).toBe(false);
  // The named leader was dropped, so the person leads until they choose one.
  expect(imported).toMatchObject({ leaderMode: "user_leader", leaderAgentId: null });

  const admin = as(shared(), "mina", true), member = as(shared(), "joon", false);
  await team(shared(), "Project team");
  await expect(admin("studio.import", { content: exported.content, name: "Second team" })).rejects.toThrow();
  await expect(member("studio.import", { content: JSON.stringify({ schemaVersion: "docket.definition.v1", kind: "agent", name: "X", roleId: "PM" }) })).rejects.toThrow();
  expect(await admin("studio.import", { content: JSON.stringify({ schemaVersion: "docket.definition.v1", kind: "agent", name: "Imported QA", roleId: "QA Engineer" }) }))
    .toMatchObject({ kind: "agent", scope: { scopeType: "shared", projectId: "43" } });
});

test("a personal team's project links change only to projects the owner can open", async () => {
  const { call, as, team, personal, shared } = world(id => id !== "99");
  const squad = await team(personal());
  const first = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: ["43"] });
  const target = { deploymentId: first.deploymentId };

  await expect(call("studio.projects", { ...target, expectedVersion: 1, projectIds: ["43", "99"] })).rejects.toThrow();
  await expect(call("studio.projects", { ...target, expectedVersion: 7, projectIds: ["44"] })).rejects.toThrow();
  const linked = await call("studio.projects", { ...target, expectedVersion: 1, projectIds: ["43", "44", "44"] });
  expect(linked).toMatchObject({ deploymentVersion: 2, connectedProjectIds: ["43", "44"], status: "Active" });
  // Disconnecting every project keeps the team but leaves it nothing to read.
  const none = await call("studio.projects", { ...target, expectedVersion: 2, projectIds: [] });
  expect(none.connectedProjectIds).toEqual([]);
  expect((await call("studio.deployments"))[0].connectedProjectIds).toEqual([]);
  // Someone else cannot change it, and a shared team stays on its own project.
  await expect(as(personal("joon"), "joon")("studio.projects", { ...target, expectedVersion: 3, projectIds: ["43"] })).rejects.toThrow();
  const projectTeam = await team(shared(), "Project team");
  const admin = as(shared(), "mina", true);
  const sharedDeployment = await admin("studio.deploy", { teamDefinitionId: projectTeam.definitionId, projectIds: ["43"] });
  await expect(admin("studio.projects", { deploymentId: sharedDeployment.deploymentId, expectedVersion: 1, projectIds: ["44"] })).rejects.toThrow();
});

test("two personal teams can serve one project while a project keeps a single shared team", async () => {
  const { call, as, team, personal, shared } = world();
  const one = await team(personal(), "Release");
  const two = await team(personal(), "Support", "TEAM-01");
  await call("studio.deploy", { teamDefinitionId: one.definitionId, projectIds: ["43"] });
  await call("studio.deploy", { teamDefinitionId: two.definitionId, projectIds: ["43"] });
  const mine = await call("studio.deployments");
  expect(mine.filter((d: any) => d.status === "Active" && d.connectedProjectIds.includes("43"))).toHaveLength(2);

  const admin = as(shared(), "mina", true);
  const projectTeam = await team(shared(), "Project team");
  const results = await Promise.allSettled([
    admin("studio.deploy", { teamDefinitionId: projectTeam.definitionId, projectIds: ["43"] }),
    admin("studio.deploy", { teamDefinitionId: projectTeam.definitionId, projectIds: ["43"] })
  ]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect((await admin("studio.deployments")).filter((d: any) => d.status === "Active")).toHaveLength(1);
  // Personal deployments are not visible from the project library and the reverse.
  expect((await admin("studio.deployments")).some((d: any) => d.scope.scopeType === "personal")).toBe(false);
  expect(mine.some((d: any) => d.scope.scopeType === "shared")).toBe(false);
});

test("suspending an AI leader hands leadership to the person and marks earlier approvals for revalidation", async () => {
  const { call, team, personal, host } = world();
  const squad = await team(personal());
  const first = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  const target = { deploymentId: first.deploymentId };
  expect(first.leaderSuspended ?? false).toBe(false);

  await expect(call("studio.leadership.suspend", { ...target, expectedVersion: 9, suspended: true })).rejects.toThrow();
  const paused = await call("studio.leadership.suspend", { ...target, expectedVersion: 1, suspended: true });
  // The AI leader stays named so it can resume, but it no longer leads and nobody is promoted.
  expect(paused).toMatchObject({ deploymentVersion: 2, leaderMode: "ai_leader", leaderAgentId: squad.leaderAgentId,
    leaderSuspended: true, effectiveLeader: "user", status: "Active" });
  expect(typeof paused.leaderChangedAt).toBe("string");
  await expect(call("studio.leadership.suspend", { ...target, expectedVersion: 2, suspended: true })).rejects.toThrow();

  const record = (await host().deployments.listDeployments({ accountId: "mina", installationId: "inst" }, personal()))[0]!;
  expect(record.lastLeaderReplacement).toMatchObject({ previousLeaderId: squad.leaderAgentId, newLeaderId: null,
    inheritedApprovalIds: [], autoExecutedCount: 0 });

  const resumed = await call("studio.leadership.suspend", { ...target, expectedVersion: 2, suspended: false });
  expect(resumed).toMatchObject({ deploymentVersion: 3, leaderSuspended: false, effectiveLeader: "ai", leaderAgentId: squad.leaderAgentId });

  // Changing the leader clears a suspension and stamps the change. Nothing is inherited.
  const again = await call("studio.leadership.suspend", { ...target, expectedVersion: 3, suspended: true });
  const user = await call("studio.leadership", { ...target, expectedVersion: again.deploymentVersion,
    patch: { leaderMode: "user_leader", leaderPreset: "Advisor" } });
  expect(user).toMatchObject({ leaderMode: "user_leader", leaderSuspended: false, effectiveLeader: "user" });
  // Only an AI leader can be suspended.
  await expect(call("studio.leadership.suspend", { ...target, expectedVersion: user.deploymentVersion, suspended: true })).rejects.toThrow();
  const leaderless = await call("studio.leadership", { ...target, expectedVersion: user.deploymentVersion,
    patch: { leaderMode: "leaderless", leaderPreset: "Coordinator" } });
  expect(leaderless).toMatchObject({ leaderMode: "leaderless", effectiveLeader: "none" });
});

test("approvals pending at a leader change are listed for revalidation and never inherited", async () => {
  const { team, personal, host } = world();
  const squad = await team(personal());
  const actor = { accountId: "mina", installationId: "inst" };
  const first = await liveOperation(host(), personal(), actor, "studio.deploy",
    { teamDefinitionId: squad.definitionId, projectIds: [] }, async () => true) as any;
  const pending = async (deploymentId: string) => deploymentId === first.deploymentId ? ["apr-1", "apr-2"] : [];
  const changed = await liveOperation(host(), personal(), actor, "studio.leadership",
    { deploymentId: first.deploymentId, expectedVersion: 1, patch: { leaderMode: "user_leader", leaderPreset: "Advisor" } },
    async () => true, undefined, { pendingApprovals: pending }) as any;
  expect(changed.leaderMode).toBe("user_leader");
  const record = (await host().deployments.listDeployments(actor, personal()))[0]!;
  expect(record.lastLeaderReplacement).toMatchObject({ revalidationRequiredApprovalIds: ["apr-1", "apr-2"],
    inheritedApprovalIds: [], autoExecutedCount: 0 });
});
