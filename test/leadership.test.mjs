import test from "node:test";
import assert from "node:assert/strict";
import {
  LEADER_PRESETS,
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY_LEVEL,
  DEFAULT_LEADER_PRESET,
  routeTask,
  resolveEffectiveActionPolicy,
  resolveReportRoute,
  transitionDefinitionLifecycle,
  handleLeaderReplacement,
  resolveLeaderlessConflict
} from "../dist/domain/routing/index.js";

const makeMember = (overrides) => ({
  agentId: "agent-pm",
  deploymentId: "dep-1",
  teamScopeKey: "inst-1:personal:acc-mina",
  roleId: "PM",
  teamRole: "member",
  groups: [],
  lifecycleStatus: "Active",
  runtimeStatus: "Idle",
  autonomyLevel: "B",
  authorizedBackupAgentId: null,
  ...overrides
});

test("exposes 5 leader presets (Manager default) and 4 autonomy levels (B Proactive default)", () => {
  assert.deepEqual(Object.keys(LEADER_PRESETS), [
    "Coordinator",
    "Advisor",
    "Manager",
    "Director",
    "Custom"
  ]);
  assert.equal(DEFAULT_LEADER_PRESET, "Manager");
  assert.deepEqual(Object.keys(AUTONOMY_LEVELS), ["A", "B", "C", "D"]);
  assert.equal(DEFAULT_AUTONOMY_LEVEL, "B");
});

test("leader preset NEVER bypasses execution permissions and enforces Disabled > Require approval > Automatic", () => {
  // Director leader preset tries to execute a Jira comment where project policy says Require approval
  const commentDecision = resolveEffectiveActionPolicy({
    action: "jira_comment",
    leaderPreset: "Director",
    jiraPermission: "Automatic",
    projectPolicy: "Require approval",
    teamPolicy: "Automatic",
    leaderDelegationScope: "Automatic",
    assigneePolicy: "Automatic",
    skillPolicy: "Automatic"
  });
  assert.equal(commentDecision.effectivePolicy, "Require approval");

  // Disabled in any layer always wins
  const disabledDecision = resolveEffectiveActionPolicy({
    action: "jira_transition",
    leaderPreset: "Director",
    jiraPermission: "Automatic",
    projectPolicy: "Automatic",
    teamPolicy: "Disabled",
    leaderDelegationScope: "Automatic",
    assigneePolicy: "Automatic",
    skillPolicy: "Automatic"
  });
  assert.equal(disabledDecision.effectivePolicy, "Disabled");

  // AI Jira delete, permission change, and proxy approval are ALWAYS Disabled regardless of inputs
  for (const forbidden of ["jira_delete", "jira_permission_change", "proxy_approval"]) {
    const decision = resolveEffectiveActionPolicy({
      action: forbidden,
      leaderPreset: "Director",
      jiraPermission: "Automatic",
      projectPolicy: "Automatic",
      teamPolicy: "Automatic",
      leaderDelegationScope: "Automatic",
      assigneePolicy: "Automatic",
      skillPolicy: "Automatic"
    });
    assert.equal(decision.effectivePolicy, "Disabled", `${forbidden} must always be Disabled`);
  }
});

test("routes tasks in order: explicit -> user rule -> leader -> eligible role -> ask_user, and blocks cross-team delegation", () => {
  const pm = makeMember({ agentId: "a-pm", roleId: "PM", groups: ["Core"] });
  const qa = makeMember({ agentId: "a-qa", roleId: "QA Engineer", teamRole: "reviewer", groups: ["QA"] });
  const risk = makeMember({ agentId: "a-risk", roleId: "Risk Analyst", teamRole: "advisor" });
  const pausedQa = makeMember({
    agentId: "a-qa-paused",
    roleId: "QA Engineer",
    lifecycleStatus: "Paused",
    authorizedBackupAgentId: "a-qa"
  });
  const foreignAgent = makeMember({
    agentId: "a-foreign",
    deploymentId: "dep-shared",
    teamScopeKey: "inst-1:shared:proj-pay",
    roleId: "QA Engineer"
  });

  // 1. Explicit nominee (active, same team)
  const r1 = routeTask(
    {
      taskId: "t-1",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      explicitNomineeId: "a-qa",
      triggerType: "direct_request"
    },
    [pm, qa, risk]
  );
  assert.equal(r1.outcome, "assigned");
  assert.equal(r1.assigneeId, "a-qa");
  assert.equal(r1.matchedBy, "explicit_nominee");

  // 1b. Cross-team explicit delegation is strictly rejected
  const crossTeam = routeTask(
    {
      taskId: "t-cross",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      explicitNomineeId: "a-foreign",
      triggerType: "delegation"
    },
    [pm, qa, foreignAgent]
  );
  assert.equal(crossTeam.outcome, "rejected");
  assert.equal(crossTeam.code, "CROSS_TEAM_DELEGATION_FORBIDDEN");

  // 1c. Inactive nominee with pre-authorized backup vs without authorized backup
  const withBackup = routeTask(
    {
      taskId: "t-bak",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      explicitNomineeId: "a-qa-paused",
      allowPreAuthorizedBackup: true,
      triggerType: "direct_request"
    },
    [pm, qa, pausedQa]
  );
  assert.equal(withBackup.outcome, "assigned");
  assert.equal(withBackup.assigneeId, "a-qa");
  assert.equal(withBackup.usedBackup, true);
  assert.equal(withBackup.inheritedApprovalAuthority, false);

  const withoutBackupAuth = routeTask(
    {
      taskId: "t-nobak",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      explicitNomineeId: "a-qa-paused",
      allowPreAuthorizedBackup: false,
      triggerType: "direct_request"
    },
    [pm, qa, pausedQa]
  );
  assert.equal(withoutBackupAuth.outcome, "ineligible_nominee");
  assert.ok(withoutBackupAuth.alternativeCandidateIds.includes("a-qa"));

  // 2. User routing rule beats AI leader
  const rRule = routeTask(
    {
      taskId: "t-2",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      tags: ["security"],
      routingRules: [{ ruleId: "rule-sec", matchTag: "security", targetAgentId: "a-risk" }],
      triggerType: "event"
    },
    [pm, qa, risk]
  );
  assert.equal(rRule.outcome, "assigned");
  assert.equal(rRule.assigneeId, "a-risk");
  assert.equal(rRule.matchedBy, "user_routing_rule");

  // 3. AI leader handles general task when no explicit nominee or rule matches
  const rLeader = routeTask(
    {
      taskId: "t-3",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "ai_leader",
      leaderAgentId: "a-pm",
      triggerType: "direct_request"
    },
    [pm, qa, risk]
  );
  assert.equal(rLeader.outcome, "assigned");
  assert.equal(rLeader.assigneeId, "a-pm");
  assert.equal(rLeader.matchedBy, "leader");

  // 4. Leaderless falls back to eligible role, or asks user when no match
  const rRole = routeTask(
    {
      taskId: "t-4",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "leaderless",
      requiredRoleId: "QA Engineer",
      triggerType: "direct_request"
    },
    [pm, qa, risk]
  );
  assert.equal(rRole.outcome, "assigned");
  assert.equal(rRole.assigneeId, "a-qa");
  assert.equal(rRole.matchedBy, "eligible_role");

  const rAsk = routeTask(
    {
      taskId: "t-5",
      teamDeploymentId: "dep-1",
      teamScopeKey: "inst-1:personal:acc-mina",
      leaderMode: "leaderless",
      requiredRoleId: "Release Manager",
      triggerType: "direct_request"
    },
    [pm, qa, risk]
  );
  assert.equal(rAsk.outcome, "ask_user");
});

test("reports directly to user leader, escalates leaderless conflicts to user, and prevents approval inheritance on leader swap", () => {
  // User leader receives all reports and decision requests directly
  const userRoute = resolveReportRoute({
    leaderMode: "user_leader",
    ownerAccountId: "acc-mina",
    leaderAgentId: null,
    severity: "Normal",
    configuredTarget: "team_leader"
  });
  assert.equal(userRoute.recipientType, "user");
  assert.equal(userRoute.recipientId, "acc-mina");

  // Leaderless conflict goes straight to user with conflicting positions preserved
  const conflict = resolveLeaderlessConflict({
    taskId: "t-conflict",
    ownerAccountId: "acc-mina",
    positions: [
      { agentId: "a-qa", verdict: "block_release", evidenceIds: ["ev-1"] },
      { agentId: "a-pm", verdict: "ready", evidenceIds: ["ev-2"] }
    ]
  });
  assert.equal(conflict.escalatedToUserId, "acc-mina");
  assert.equal(conflict.autoResolved, false);
  assert.equal(conflict.positions.length, 2);

  // Leader swap invalidates pending leader delegations and NEVER auto-approves or inherits approvals
  const swapResult = handleLeaderReplacement({
    previousLeaderId: "a-pm-old",
    newLeaderId: "a-pm-new",
    pendingApprovalIds: ["appr-1", "appr-2"]
  });
  assert.deepEqual(swapResult.revalidationRequiredApprovalIds, ["appr-1", "appr-2"]);
  assert.deepEqual(swapResult.inheritedApprovalIds, []);
  assert.equal(swapResult.autoExecutedCount, 0);

  // Lifecycle transitions: Draft -> Active <-> Paused -> Archived (Archived is terminal)
  assert.equal(transitionDefinitionLifecycle("Draft", "Active"), "Active");
  assert.equal(transitionDefinitionLifecycle("Active", "Paused"), "Paused");
  assert.equal(transitionDefinitionLifecycle("Paused", "Active"), "Active");
  assert.equal(transitionDefinitionLifecycle("Paused", "Archived"), "Archived");
  assert.throws(() => transitionDefinitionLifecycle("Archived", "Active"), /INVALID_LIFECYCLE_TRANSITION/);
});
