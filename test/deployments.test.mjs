import test from "node:test";
import assert from "node:assert/strict";
import { DefinitionLibrary } from "../dist/domain/library/index.js";
import { DeploymentManager, deployTeam } from "../dist/domain/deployments/index.js";

const INSTALL_ID = "inst-1";
const OWNER_MINA = "acc-mina";
const PROJECT_PAY = "proj-pay";
const PROJECT_CORE = "proj-core";

const personalScope = (owner = OWNER_MINA) => ({
  installationId: INSTALL_ID,
  scopeType: "personal",
  ownerAccountId: owner
});

const sharedScope = (projectId = PROJECT_PAY) => ({
  installationId: INSTALL_ID,
  scopeType: "shared",
  projectId
});

test("personal teams allow 0+ explicit projects without auto-adding new projects and isolate cross-deployed teams", () => {
  const lib = new DefinitionLibrary();
  const manager = new DeploymentManager();

  const teamA = lib.createTeamFromTemplate(personalScope(), { templateId: "TEAM-01", name: "Personal Ops A" });
  const pubA = lib.publishDefinition(personalScope(), teamA.definitionId, teamA.version);

  const teamB = lib.createTeamFromTemplate(personalScope(), { templateId: "TEAM-02", name: "Release Team B" });
  const pubB = lib.publishDefinition(personalScope(), teamB.definitionId, teamB.version);

  // 0 projects allowed for personal team
  const depA = manager.deployTeam(pubA, personalScope(), { projectIds: [] });
  assert.deepEqual(depA.connectedProjectIds, []);
  assert.equal(depA.status, "Active");

  // Explicitly connect two projects to both Team A and Team B
  const depA2 = manager.connectProjects(personalScope(), depA.deploymentId, [PROJECT_PAY, PROJECT_CORE]);
  assert.deepEqual(depA2.connectedProjectIds, [PROJECT_PAY, PROJECT_CORE]);

  const depB = manager.deployTeam(pubB, personalScope(), {
    projectIds: [PROJECT_PAY, PROJECT_CORE],
    filters: { issueTypes: ["Bug", "Story"], labels: ["release"], jql: "project = PAY AND priority = High" }
  });
  assert.deepEqual(depB.connectedProjectIds, [PROJECT_PAY, PROJECT_CORE]);

  // New project discovered in Jira is NOT auto-added
  assert.equal(depA2.connectedProjectIds.includes("proj-new"), false);

  // Conversations & execution logs stay completely isolated between Team A and Team B
  manager.recordDeploymentActivity(depA2.deploymentId, {
    threadId: "thread-a-1",
    summary: "Team A private note"
  });
  manager.recordDeploymentActivity(depB.deploymentId, {
    threadId: "thread-b-1",
    summary: "Team B private note"
  });

  const histA = manager.getDeploymentHistory(personalScope(), depA2.deploymentId, { hasProjectAccess: () => true });
  const histB = manager.getDeploymentHistory(personalScope(), depB.deploymentId, { hasProjectAccess: () => true });
  assert.equal(histA.length, 1);
  assert.equal(histA[0].threadId, "thread-a-1");
  assert.equal(histB.length, 1);
  assert.equal(histB[0].threadId, "thread-b-1");

  // Source team definition edits do NOT silently alter existing pinned deployment version
  const draftV2 = lib.saveTeamDraft(personalScope(), teamA.definitionId, pubA.version, {
    purpose: "Updated purpose v2"
  });
  lib.publishDefinition(personalScope(), teamA.definitionId, draftV2.version);
  assert.equal(manager.getDeployment(personalScope(), depA2.deploymentId).definitionVersion, 1);
});

test("rejects second shared team deployment on same project even under concurrent requests", async () => {
  const lib = new DefinitionLibrary();
  const manager = new DeploymentManager();

  const team1 = lib.createTeamFromTemplate(personalScope(), { templateId: "TEAM-02", name: "Shared Candidate 1" });
  const pub1 = lib.publishDefinition(personalScope(), team1.definitionId, team1.version);

  const team2 = lib.createTeamFromTemplate(personalScope(), { templateId: "TEAM-03", name: "Shared Candidate 2" });
  const pub2 = lib.publishDefinition(personalScope(), team2.definitionId, team2.version);

  const settled = await Promise.allSettled([
    manager.deployTeamAsync(pub1, sharedScope(PROJECT_PAY), { projectIds: [PROJECT_PAY] }),
    manager.deployTeamAsync(pub2, sharedScope(PROJECT_PAY), { projectIds: [PROJECT_PAY] })
  ]);

  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = settled.filter((r) => r.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /SHARED_TEAM_ALREADY_EXISTS/);
});

test("enforces max 15 AI members on concurrent add, deduplicates across groups, and rejects nested groups or sub-leaders", async () => {
  const lib = new DefinitionLibrary();
  const manager = new DeploymentManager();

  const initial14 = Array.from({ length: 14 }, (_, i) => ({
    agentId: `agent-${i + 1}`,
    roleId: "PM",
    isHuman: false,
    groups: i === 0 ? ["Backend", "Release"] : ["Backend"]
  }));

  const team = lib.createTeamBlank(personalScope(), {
    name: "Large Team",
    purpose: "Stress test cap",
    leaderMode: "ai_leader",
    leaderAgentId: "agent-1",
    members: initial14,
    groups: [
      { groupId: "g-be", name: "Backend", parentGroupId: null, subLeaderId: null },
      { groupId: "g-rel", name: "Release", parentGroupId: null, subLeaderId: null }
    ]
  });
  const pub = lib.publishDefinition(personalScope(), team.definitionId, team.version);

  const dep = deployTeam(manager, pub, personalScope(), { projectIds: [PROJECT_PAY] });
  assert.equal(dep.aiMemberCount, 14);

  // Human member does not consume AI quota
  const withHuman = manager.addMember(personalScope(), dep.deploymentId, {
    agentId: "human-1",
    roleId: "Custom",
    isHuman: true,
    groups: ["Backend"]
  });
  assert.equal(withHuman.aiMemberCount, 14);

  // Concurrent attempt to add 15th and 16th AI members: exactly one succeeds
  const race = await Promise.allSettled([
    manager.addMemberAsync(personalScope(), dep.deploymentId, {
      agentId: "agent-15",
      roleId: "QA Engineer",
      isHuman: false,
      groups: ["Release"]
    }),
    manager.addMemberAsync(personalScope(), dep.deploymentId, {
      agentId: "agent-16",
      roleId: "Risk Analyst",
      isHuman: false,
      groups: ["Release"]
    })
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(race.filter((r) => r.status === "rejected").length, 1);
  assert.match(race.find((r) => r.status === "rejected").reason.message, /AI_MEMBER_LIMIT_EXCEEDED/);

  // Nested group and sub-leader rejected
  assert.throws(
    () =>
      manager.addGroup(personalScope(), dep.deploymentId, {
        groupId: "g-sub",
        name: "Sub-Backend",
        parentGroupId: "g-be"
      }),
    /NESTED_GROUP_FORBIDDEN/
  );
  assert.throws(
    () =>
      manager.addGroup(personalScope(), dep.deploymentId, {
        groupId: "g-subleader",
        name: "QA Group",
        subLeaderId: "agent-2"
      }),
    /SUB_LEADER_FORBIDDEN/
  );
});

test("reuses one agent across multiple teams, supports add/remove/replace and overrides, and stops runs on undeploy", () => {
  const lib = new DefinitionLibrary();
  const manager = new DeploymentManager();

  const sharedAgent = lib.createAgentFromTemplate(personalScope(), { roleId: "QA Engineer", name: "Core QA" });

  const team1 = lib.createTeamBlank(personalScope(), {
    name: "Team One",
    purpose: "First team",
    leaderMode: "user_leader",
    members: [{ agentId: sharedAgent.definitionId, roleId: "QA Engineer", isHuman: false, groups: [] }]
  });
  const team2 = lib.createTeamBlank(personalScope(), {
    name: "Team Two",
    purpose: "Second team",
    leaderMode: "user_leader",
    members: [{ agentId: sharedAgent.definitionId, roleId: "QA Engineer", isHuman: false, groups: [] }]
  });

  const pub1 = lib.publishDefinition(personalScope(), team1.definitionId, team1.version);
  const pub2 = lib.publishDefinition(personalScope(), team2.definitionId, team2.version);

  const dep1 = manager.deployTeam(pub1, personalScope(), {
    projectIds: [PROJECT_PAY],
    agentOverrides: {
      [sharedAgent.definitionId]: {
        instructionsOverride: "Focus on payment regression links",
        extraSkills: ["Release Readiness"]
      }
    }
  });
  const dep2 = manager.deployTeam(pub2, personalScope(), {
    projectIds: [PROJECT_CORE],
    agentOverrides: {
      [sharedAgent.definitionId]: {
        instructionsOverride: "Focus on core API latency checks"
      }
    }
  });

  assert.equal(
    dep1.agentOverrides[sharedAgent.definitionId].instructionsOverride,
    "Focus on payment regression links"
  );
  assert.equal(
    dep2.agentOverrides[sharedAgent.definitionId].instructionsOverride,
    "Focus on core API latency checks"
  );

  // Duplicate agent in same team rejected
  assert.throws(
    () =>
      manager.addMember(personalScope(), dep1.deploymentId, {
        agentId: sharedAgent.definitionId,
        roleId: "QA Engineer",
        isHuman: false,
        groups: []
      }),
    /DUPLICATE_TEAM_MEMBER/
  );

  // Replace member and remove member
  const replaced = manager.replaceMember(personalScope(), dep1.deploymentId, sharedAgent.definitionId, {
    agentId: "agent-replacement",
    roleId: "Risk Analyst",
    isHuman: false,
    groups: []
  });
  assert.equal(replaced.members[0].agentId, "agent-replacement");
  const removed = manager.removeMember(personalScope(), dep1.deploymentId, "agent-replacement");
  assert.equal(removed.members.length, 0);

  // Register scheduled job + active run -> undeploy stops both and enforces ACL on past history
  const stoppedEvents = [];
  manager.registerActiveWork(dep2.deploymentId, {
    schedules: ["sched-1"],
    activeRunIds: ["run-1"]
  });
  manager.recordDeploymentActivity(dep2.deploymentId, {
    threadId: "t-core",
    projectId: PROJECT_CORE,
    summary: "Core analysis"
  });

  const undeployed = manager.undeployTeam(personalScope(), dep2.deploymentId, {
    onStopSchedule: (id) => stoppedEvents.push(`schedule:${id}`),
    onStopRun: (id) => stoppedEvents.push(`run:${id}`)
  });
  assert.equal(undeployed.status, "Undeployed");
  assert.deepEqual(stoppedEvents, ["schedule:sched-1", "run:run-1"]);

  // Revoked project access hides past history entries for that project
  const afterRevoke = manager.getDeploymentHistory(personalScope(), dep2.deploymentId, {
    hasProjectAccess: (projectId) => projectId !== PROJECT_CORE
  });
  assert.equal(afterRevoke.length, 0);
});
