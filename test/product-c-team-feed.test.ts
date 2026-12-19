import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { LibraryScope } from "../src/domain/library/types";
import { RevisionStore, schema } from "../src/forge/storage";
import { StudioDeploymentStore, assertNoCrossScopeExchange } from "../src/forge/studio-deployments";
import { studioTeamDirectory } from "../src/forge/studio-feed";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
  });
  const host = new TrackCPersistentHost(revisions);
  const deployments = new StudioDeploymentStore(revisions);
  const actor = { installationId: "inst-c", accountId: "usr-mina", displayName: "Mina", canManageProject: true };
  const personalScope: LibraryScope = { scopeType: "personal", installationId: "inst-c", ownerAccountId: "usr-mina" };
  return { db, revisions, host, deployments, actor, personalScope };
}

describe("product-c studio team directory, leadership, and isolation", () => {
  it("does not grant leader role in studioTeamDirectory when AI leader is suspended via setLeaderSuspended", async () => {
    const { db, revisions, host, deployments, actor, personalScope } = setup();

    const team = await host.saveDefinition(personalScope, { kind: "team", name: "Ops Squad", roleOrTemplateId: "TEAM-02" });
    await host.publishDefinition(personalScope, team.definitionId, 1);
    const savedTeam = (await host.listDefinitions(personalScope)).find((d) => d.definitionId === team.definitionId);
    if (!savedTeam || savedTeam.kind !== "team") throw new Error("Expected saved team");

    const deployed = await deployments.deploy(actor, personalScope, savedTeam, { overrides: { projectIds: ["10420"] } });
    const leaderId = deployed.deployment.leaderAgentId;
    expect(leaderId).toBeTruthy();

    // Grant consent to leader agent if required
    let version = deployed.deployment.deploymentVersion;
    if (leaderId && deployed.record.agentConsents[leaderId] !== true) {
      const consented = await deployments.setAgentConsent(actor, personalScope, deployed.deployment.deploymentId, leaderId, true, version);
      version = consented.deployment.deploymentVersion;
    }

    // Positive control: active, unsuspended AI leader MUST have role: "leader"
    const dir = studioTeamDirectory(revisions, actor);
    const activeTeams = await dir.personalTeams("inst-c", "usr-mina");
    const activeOps = activeTeams.find((t) => t.teamId === deployed.record.assignmentId);
    expect(activeOps).toBeDefined();
    expect(activeOps!.members.find((m) => m.agentId === leaderId)?.role).toBe("leader");

    // Suspend the AI leader using public StudioDeploymentStore API
    await deployments.setLeaderSuspended(
      actor,
      personalScope,
      deployed.deployment.deploymentId,
      version,
      true
    );

    const teams = await dir.personalTeams("inst-c", "usr-mina");
    const ops = teams.find((t) => t.teamId === deployed.record.assignmentId);
    expect(ops).toBeDefined();
    // Suspended leader MUST NOT retain role: "leader" in TeamDirectory
    expect(ops!.members.find((m) => m.agentId === leaderId)?.role).toBe("member");

    // Cross-scope auto-delegation and private data transfer remain forbidden
    const sharedScope: LibraryScope = { scopeType: "shared", installationId: "inst-c", projectId: "10420" };
    expect(assertNoCrossScopeExchange(personalScope, sharedScope, "auto_delegation").allowed).toBe(false);
    expect(assertNoCrossScopeExchange(personalScope, sharedScope, "private_material").allowed).toBe(false);

    db.close();
  });

  it("drops leader role when leaderMode switches to user_leader and invalidates pending approvals", async () => {
    const { db, revisions, host, deployments, actor, personalScope } = setup();

    const team = await host.saveDefinition(personalScope, { kind: "team", name: "Release Squad", roleOrTemplateId: "TEAM-02" });
    await host.publishDefinition(personalScope, team.definitionId, 1);
    const savedTeam = (await host.listDefinitions(personalScope)).find((d) => d.definitionId === team.definitionId);
    if (!savedTeam || savedTeam.kind !== "team") throw new Error("Expected saved team");

    const deployed = await deployments.deploy(actor, personalScope, savedTeam, { overrides: { projectIds: ["10420"] } });
    const updated = await deployments.updateLeadership(
      actor,
      personalScope,
      deployed.deployment.deploymentId,
      deployed.deployment.deploymentVersion,
      {
        leaderMode: "user_leader",
        leaderAgentId: null,
        pendingApprovalIds: ["apr-pending-1"],
      }
    );
    expect(updated.record.lastLeaderReplacement?.revalidationRequiredApprovalIds).toContain("apr-pending-1");

    const dir = studioTeamDirectory(revisions, actor);
    const teams = await dir.personalTeams("inst-c", "usr-mina");
    const active = teams.find((t) => t.teamId === deployed.record.assignmentId);
    expect(active).toBeDefined();
    expect(active!.members.every((m) => m.role === "member")).toBe(true);

    db.close();
  });

  it("isolates cross-project redeployment and refuses second shared team creation", async () => {
    const { db, host, deployments, actor, personalScope } = setup();

    const team = await host.saveDefinition(personalScope, { kind: "team", name: "Shared Release", roleOrTemplateId: "TEAM-02" });
    await host.publishDefinition(personalScope, team.definitionId, 1);
    const savedTeam = (await host.listDefinitions(personalScope)).find((d) => d.definitionId === team.definitionId);
    if (!savedTeam || savedTeam.kind !== "team") throw new Error("Expected saved team");

    const sharedScope1: LibraryScope = { scopeType: "shared", installationId: "inst-c", projectId: "10420" };
    const sharedScope2: LibraryScope = { scopeType: "shared", installationId: "inst-c", projectId: "10421" };

    const team1 = await host.saveDefinition(sharedScope1, { kind: "team", name: "Shared Release", roleOrTemplateId: "TEAM-02" });
    await host.publishDefinition(sharedScope1, team1.definitionId, 1);
    const savedTeam1 = (await host.listDefinitions(sharedScope1)).find((d) => d.definitionId === team1.definitionId);
    if (!savedTeam1 || savedTeam1.kind !== "team") throw new Error("Expected saved shared team 1");

    const team2 = await host.saveDefinition(sharedScope2, { kind: "team", name: "Shared Release 2", roleOrTemplateId: "TEAM-02" });
    await host.publishDefinition(sharedScope2, team2.definitionId, 1);
    const savedTeam2 = (await host.listDefinitions(sharedScope2)).find((d) => d.definitionId === team2.definitionId);
    if (!savedTeam2 || savedTeam2.kind !== "team") throw new Error("Expected saved shared team 2");

    const first = await deployments.deploy(actor, sharedScope1, savedTeam1, { overrides: { projectIds: ["10420"] } });
    expect(first.deployment.connectedProjectIds).toEqual(["10420"]);

    // Second shared team on the same project must be rejected
    await expect(deployments.deploy(actor, sharedScope1, savedTeam1, { overrides: { projectIds: ["10420"] } })).rejects.toThrow();

    // Deploying definition to a different project (10421) produces isolated assignment & zero inherited runs
    const second = await deployments.deploy(actor, sharedScope2, savedTeam2, { overrides: { projectIds: ["10421"] } });
    expect(second.record.assignmentId).not.toBe(first.record.assignmentId);
    expect(second.deployment.connectedProjectIds).toEqual(["10421"]);
    expect(second.record.activeRunIds).toEqual([]);
    expect(second.record.activeSchedules).toEqual([]);

    db.close();
  });
});
