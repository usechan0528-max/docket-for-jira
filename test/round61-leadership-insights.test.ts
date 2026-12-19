import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost, type TrackCHostPorts } from "../src/forge/track-c-host";

// Synthetic accounts, projects and work samples only. No Jira or model is called.
const NOW = Date.parse("2026-12-19T09:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function world(ports?: () => TrackCHostPorts) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const host = () => new TrackCPersistentHost(revisions, { nowMs: () => NOW, ports: ports?.() });
  const personal = (accountId = "mina") => ({ scopeType: "personal" as const, ownerAccountId: accountId, installationId: "inst" });
  const shared = { scopeType: "shared" as const, projectId: "43", installationId: "inst" };
  const as = (scope: ReturnType<typeof personal> | typeof shared, accountId = "mina", canManageProject = false) =>
    (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
      liveOperation(host(), scope, { accountId, installationId: "inst", canManageProject }, name, fields, async () => true);
  const team = async (scope: ReturnType<typeof personal> | typeof shared, templateId = "TEAM-02") => {
    const saved = await host().saveDefinition(scope, { kind: "team", name: "Release", roleOrTemplateId: templateId });
    return host().publishDefinition(scope, saved.definitionId, saved.version) as Promise<any>;
  };
  return { as, host, personal, shared, team, call: as(personal()),
    raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

test("leadership moves between the user, a named AI member and no fixed leader", async () => {
  const { call, team, personal } = world();
  const squad = await team(personal());
  const deployed = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  expect(deployed).toMatchObject({ leaderMode: "ai_leader", leaderAgentId: squad.leaderAgentId });
  const target = { deploymentId: deployed.deploymentId };
  const other = deployed.members.find((m: { agentId: string; isHuman?: boolean }) => !m.isHuman && m.agentId !== deployed.leaderAgentId);

  const user = await call("studio.leadership", { ...target, expectedVersion: 1, patch: { leaderMode: "user_leader", leaderPreset: "Advisor" } });
  expect(user).toMatchObject({ leaderMode: "user_leader", leaderAgentId: null, leaderPreset: "Advisor" });
  // A stale version changes nothing.
  await expect(call("studio.leadership", { ...target, expectedVersion: 1, patch: { leaderMode: "leaderless", leaderPreset: "Advisor" } })).rejects.toThrow();
  const none = await call("studio.leadership", { ...target, expectedVersion: user.deploymentVersion, patch: { leaderMode: "leaderless", leaderPreset: "Coordinator" } });
  expect(none).toMatchObject({ leaderMode: "leaderless", leaderAgentId: null });
  // An AI leader is always a named, current AI member. A person or an unknown ID is refused.
  for (const leaderAgentId of [undefined, "agent-404", "mina"])
    await expect(call("studio.leadership", { ...target, expectedVersion: none.deploymentVersion,
      patch: { leaderMode: "ai_leader", leaderPreset: "Manager", ...(leaderAgentId ? { leaderAgentId } : {}) } })).rejects.toThrow();
  const ai = await call("studio.leadership", { ...target, expectedVersion: none.deploymentVersion,
    patch: { leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId: other.agentId } });
  expect(ai).toMatchObject({ leaderMode: "ai_leader", leaderAgentId: other.agentId });
  expect((await call("studio.deployments"))[0]).toMatchObject({ leaderMode: "ai_leader", leaderAgentId: other.agentId });
});

test("after the AI leader leaves the team, the redeployed team is led by the user until a member is named", async () => {
  const { call, team, host, personal } = world();
  const squad = await team(personal());
  const first = await call("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  const gone: string = squad.leaderAgentId;
  await call("studio.members", { definitionId: squad.definitionId, expectedVersion: 1, remove: [gone] });
  // The running team keeps its leader until the change is published and redeployed.
  expect((await call("studio.deployments"))[0]).toMatchObject({ leaderMode: "ai_leader", leaderAgentId: gone });
  await host().publishDefinition(personal(), squad.definitionId, 2);
  const next = await call("studio.redeploy", { deploymentId: first.deploymentId, expectedVersion: first.deploymentVersion });
  expect(next).toMatchObject({ leaderMode: "user_leader", leaderAgentId: null });
  expect(next.members.some((m: { agentId: string }) => m.agentId === gone)).toBe(false);

  const target = { deploymentId: next.deploymentId, expectedVersion: next.deploymentVersion };
  await expect(call("studio.leadership", { ...target, patch: { leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId: gone } })).rejects.toThrow();
  const member = next.members.find((m: { isHuman?: boolean }) => !m.isHuman);
  expect(await call("studio.leadership", { ...target, patch: { leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId: member.agentId } }))
    .toMatchObject({ leaderMode: "ai_leader", leaderAgentId: member.agentId });
  // The stopped deployment can no longer be changed.
  await expect(call("studio.leadership", { deploymentId: first.deploymentId, expectedVersion: first.deploymentVersion + 1,
    patch: { leaderMode: "leaderless", leaderPreset: "Manager" } })).rejects.toThrow();
});

test("personal and shared teams are listed and managed only inside their own boundary", async () => {
  const { as, team, personal, shared } = world();
  const mine = await team(personal());
  const project = await team(shared);
  const me = as(personal()), admin = as(shared, "mina", true), member = as(shared, "jin", false), stranger = as(personal(), "jin");
  const own = await me("studio.deploy", { teamDefinitionId: mine.definitionId, projectIds: ["43"] });
  const common = await admin("studio.deploy", { teamDefinitionId: project.definitionId, projectIds: ["43"] });

  expect((await me("studio.deployments")).map((d: { deploymentId: string }) => d.deploymentId)).toEqual([own.deploymentId]);
  expect((await admin("studio.deployments")).map((d: { deploymentId: string }) => d.deploymentId)).toEqual([common.deploymentId]);
  // Another person never reads or changes a personal team.
  await expect(stranger("studio.deployments")).rejects.toThrow();
  await expect(stranger("studio.revoke", { deploymentId: own.deploymentId, expectedVersion: 1 })).rejects.toThrow();
  // A project member without administration cannot change the shared team.
  const patch = { leaderMode: "user_leader", leaderPreset: "Advisor" };
  await expect(member("studio.leadership", { deploymentId: common.deploymentId, expectedVersion: 1, patch })).rejects.toThrow();
  await expect(member("studio.revoke", { deploymentId: common.deploymentId, expectedVersion: 1 })).rejects.toThrow();
  // IDs from one boundary do not resolve in the other.
  await expect(admin("studio.leadership", { deploymentId: own.deploymentId, expectedVersion: 1, patch })).rejects.toThrow();
  await expect(me("studio.leadership", { deploymentId: common.deploymentId, expectedVersion: 1, patch })).rejects.toThrow();
  // A shared team is deployed to its own project only, and a project has one active shared team.
  await expect(admin("studio.deploy", { teamDefinitionId: project.definitionId, projectIds: ["44"] })).rejects.toThrow();
  await expect(admin("studio.deploy", { teamDefinitionId: project.definitionId, projectIds: ["43"] })).rejects.toThrow();
  // Personal learning data is never served in a shared scope.
  for (const name of ["insights.get", "skills.list", "knowledge.list", "memory.list", "overview.save"])
    await expect(admin(name, {}), name).rejects.toThrow("NOT_AVAILABLE");
});

test("an agent that needs consent joins only after the owner grants it, in the personal workspace", async () => {
  const { as, team, personal, shared } = world();
  const squad = await team(personal(), "TEAM-01");
  const me = as(personal());
  const deployed = await me("studio.deploy", { teamDefinitionId: squad.definitionId, projectIds: [] });
  const coach = deployed.members.find((m: { requiresConsent?: boolean }) => m.requiresConsent);
  expect(coach).toBeTruthy();
  const target = { deploymentId: deployed.deploymentId, agentId: coach.agentId };
  await expect(as(shared, "mina", true)("studio.consent", { ...target, consented: true, expectedVersion: 1 })).rejects.toThrow();
  await expect(as(personal(), "jin")("studio.consent", { ...target, consented: true, expectedVersion: 1 })).rejects.toThrow();
  const granted = await me("studio.consent", { ...target, consented: true, expectedVersion: 1 });
  expect(granted.deploymentVersion).toBeGreaterThan(1);
  const withdrawn = await me("studio.consent", { ...target, consented: false, expectedVersion: granted.deploymentVersion });
  expect(withdrawn.deploymentVersion).toBeGreaterThan(granted.deploymentVersion);
});

const samples = (available = { value: true }): TrackCHostPorts => ({
  taskSnapshot: async () => {
    if (!available.value) throw Error("NOT_AVAILABLE");
    return { fingerprint: "f1", tasks: [], samples: ["t1", "t2", "t3"].map((taskId, i) => ({
      taskId, ownerAccountId: "mina", createdAtMs: NOW - (i + 2) * DAY, completedAtMs: NOW - DAY, planned: true,
      initialDueMs: null, currentDueMs: null, requestedAtMs: NOW - (i + 2) * DAY, firstResponseAtMs: NOW - (i + 2) * DAY + 5 * HOUR,
      fulfilledAtMs: null, aiAssisted: false, loggedIntervals: [] })) };
  }
});

test("Work Insights and Coach exist only between the owner's consent and its withdrawal", async () => {
  const { as, personal, raw } = world(() => samples());
  const me = as(personal());
  const before = await me("insights.get");
  expect(before).toMatchObject({ consentActive: false, coachingPlan: { status: "consent_required", suggestions: [] } });
  expect(JSON.stringify(before)).not.toMatch(/"t1"|medianResponseMinutes":\d/);
  for (const [name, fields] of [["coach.mode", { mode: "Active" }], ["coach.export", { format: "markdown" }],
    ["coach.feedback", { suggestionId: "coach-sug-resp-1", decision: "accept" }]] as const)
    await expect(me(name, fields), name).rejects.toThrow();

  expect(await me("insights.consent", { active: true })).toMatchObject({ active: true });
  const active = await me("insights.get");
  expect(active).toMatchObject({ consentActive: true, coachingPlan: { status: "ok" } });
  expect(active.coachingPlan.suggestions).toHaveLength(1);
  // Advice names its observation and the samples behind it, and never acts by itself.
  expect(active.coachingPlan.suggestions[0]).toMatchObject({ evidenceSampleIds: expect.arrayContaining(["t1", "t2", "t3"]),
    requiresExplicitConfirmationForDownstreamChanges: true });
  expect(typeof await me("coach.export", { format: "markdown" })).toBe("string");
  // Another account gets nothing, with or without the owner's consent.
  await expect(as(personal(), "jin")("insights.get")).rejects.toThrow();
  expect(await as(personal("jin"), "jin")("insights.get")).toMatchObject({ consentActive: false });

  expect(await me("insights.consent", { active: false })).toMatchObject({ active: false });
  const after = await me("insights.get");
  expect(after).toMatchObject({ consentActive: false, coachingPlan: { status: "consent_required", suggestions: [] }, goals: [] });
  expect(JSON.stringify(after)).not.toMatch(/"t1"/);
  await expect(me("coach.export", { format: "markdown" })).rejects.toThrow();
  await expect(me("coach.mode", { mode: "Light" })).rejects.toThrow();
  // No sample or derived metric is stored at any point.
  expect(raw()).not.toMatch(/firstResponseAtMs|medianResponseMinutes/);
});

test("when the task feed is unavailable, insights fail closed instead of showing earlier numbers", async () => {
  const available = { value: true };
  const { as, personal } = world(() => samples(available));
  const me = as(personal());
  await me("insights.consent", { active: true });
  expect((await me("insights.get")).coachingPlan.suggestions).toHaveLength(1);
  available.value = false;
  await expect(me("insights.get")).rejects.toThrow();
  await expect(me("coach.export", { format: "csv" })).rejects.toThrow();
  // Consent can still be withdrawn while the feed is down.
  expect(await me("insights.consent", { active: false })).toMatchObject({ active: false });
  expect(await me("insights.get")).toMatchObject({ consentActive: false });
});
