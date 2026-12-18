import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { initialBudget } from "../src/domain/budget.js";
import { DefinitionLibrary } from "../src/domain/library/library.js";
import type { LibraryScope, TeamDefinition, TeamDefinitionMember } from "../src/domain/library/types.js";
import {
  previewReleasePresetInPlayground,
  toReleasePresetConfig,
  toStudioReleaseTeamDefinition
} from "../src/domain/playground/releasePresetCompat.js";
import { RELEASE_REVIEW_PRESET, delegationAllowed } from "../src/domain/release-team/preset.js";
import { channelSnapshot } from "../src/forge/channels.js";
import { RevisionStore, type Scope } from "../src/forge/storage.js";
import { StudioDeploymentStore, type StudioDeploymentActor } from "../src/forge/studio-deployments.js";

function createTestEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL)");
  const revisions = new RevisionStore({
    read: async (sql, params) =>
      db.prepare(sql).get(...params) as { version: number; body: string } | undefined,
    write: async (sql, params) => Number(db.prepare(sql).run(...params).changes)
  });
  return { db, revisions };
}

async function listRooms(
  revisions: RevisionStore,
  scope: Exclude<Scope, { area: "execution" }>,
  actor: { installationId: string; accountId: string }
) {
  const snapshot = await channelSnapshot(revisions, scope, actor, async () => true);
  return {
    snapshot,
    rooms: snapshot?.rooms ?? []
  };
}

function makePublishedPersonalProductivityTeam(scope: LibraryScope, name = "Personal Productivity"): TeamDefinition {
  const library = new DefinitionLibrary({ now: () => "2026-05-01T00:00:00.000Z" });
  const draft = library.createTeamFromTemplate(scope, {
    templateId: "TEAM-01",
    name
  });
  return library.publishDefinition(scope, draft.definitionId, draft.version) as TeamDefinition;
}

function makePublishedProjectTeam(scope: LibraryScope, name = "Delivery Core"): TeamDefinition {
  const library = new DefinitionLibrary({ now: () => "2026-05-01T00:00:00.000Z" });
  const draft = library.createTeamFromTemplate(scope, {
    templateId: "TEAM-02",
    name
  });
  return library.publishDefinition(scope, draft.definitionId, draft.version) as TeamDefinition;
}

describe("Round 2 Track C: StudioDeploymentStore & Release Preset Compatibility", () => {
  test("1. personal deployment persists across fresh stores, publishes rooms, and excludes unconsented Work Coach until consented", async () => {
    const { db, revisions } = createTestEnv();
    try {
      const actor: StudioDeploymentActor = {
        installationId: "inst-1",
        accountId: "user-alice",
        displayName: "Alice"
      };
      const personalScope: LibraryScope = {
        installationId: "inst-1",
        scopeType: "personal",
        ownerAccountId: "user-alice"
      };
      const channelScope = {
        installationId: "inst-1",
        area: "personal" as const,
        ownerId: "user-alice"
      };

      const teamDef = makePublishedPersonalProductivityTeam(personalScope);
      const coachMember = teamDef.members.find((m) => m.roleId === "Work Coach");
      expect(coachMember?.requiresConsent).toBe(true);

      const storeA = new StudioDeploymentStore(revisions, { now: () => "2026-05-01T09:00:00.000Z" });
      const deployed = await storeA.deploy(actor, personalScope, teamDef, {
        overrides: { projectIds: ["PROJ-1"] },
        agentNames: {
          [teamDef.members[0]!.agentId]: "Assistant",
          [teamDef.members[1]!.agentId]: "Scheduler",
          [coachMember!.agentId]: "Coach"
        }
      });

      expect(deployed.assignmentId).toMatch(/^asgn-p-[a-f0-9]{8}-1$/);
      expect(deployed.assignmentId).not.toMatch(/^dep-\d+$/i);
      expect(deployed.record.agentConsents[coachMember!.agentId]).toBe(false);
      expect(deployed.channelDirectoryVersion).toBe(1);

      // Fresh StudioDeploymentStore instance reads persisted state from RevisionStore
      const storeB = new StudioDeploymentStore(revisions, { now: () => "2026-05-01T09:05:00.000Z" });
      const persisted = await storeB.listDeployments(actor, personalScope);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]?.assignmentId).toBe(deployed.assignmentId);
      expect(persisted[0]?.agentConsents[coachMember!.agentId]).toBe(false);

      // Before consent: team room + 2 DMs (Assistant, Scheduler); Work Coach is completely excluded
      const beforeConsent = await listRooms(revisions, channelScope, actor);
      expect(beforeConsent.rooms.map((r) => r.kind)).toEqual(["team", "dm", "dm"]);
      expect(JSON.stringify(beforeConsent.rooms)).not.toContain("Coach");

      // Grant consent for Work Coach via fresh store instance
      const consented = await storeB.setAgentConsent(
        actor,
        personalScope,
        deployed.deployment.deploymentId,
        coachMember!.agentId,
        true,
        deployed.deployment.deploymentVersion
      );
      expect(consented.consented).toBe(true);
      expect(consented.consentVersion).toBe(2);
      expect(consented.channelDirectoryVersion).toBe(2);

      // After consent: team room + 3 DMs including Coach
      const afterConsent = await listRooms(revisions, channelScope, actor);
      expect(afterConsent.rooms.map((r) => r.kind)).toEqual(["team", "dm", "dm", "dm"]);
      expect(afterConsent.rooms.some((r) => r.kind === "dm" && r.title === "Coach")).toBe(true);
      expect(afterConsent.rooms[0]?.mentions).toContain("@Coach");

      // Revoking consent removes Coach cleanly again and invalidates stale snapshot grant
      const coachRoomId = afterConsent.rooms.find((r) => r.kind === "dm" && r.title === "Coach")!.id;
      const revokedConsent = await storeB.setAgentConsent(
        actor,
        personalScope,
        deployed.deployment.deploymentId,
        coachMember!.agentId,
        false,
        consented.deployment.deploymentVersion
      );
      expect(revokedConsent.consented).toBe(false);
      const staleSend = await afterConsent.snapshot!.apply({
        roomId: coachRoomId,
        requestId: "stale-coach-msg",
        scopeKey: afterConsent.snapshot!.scopeKey,
        action: { type: "send", message: { text: "Should fail after consent withdrawal" } }
      });
      expect(staleSend.ok).toBe(false);
      const afterRevokeConsent = await listRooms(revisions, channelScope, actor);
      expect(JSON.stringify(afterRevokeConsent.rooms)).not.toContain("Coach");
    } finally {
      db.close();
    }
  });

  test("2. revoking deployment withdraws rooms, stops schedules/runs, preserves message history, and redeploying allocates a non-reusable assignmentId", async () => {
    const { db, revisions } = createTestEnv();
    try {
      const actor: StudioDeploymentActor = {
        installationId: "inst-1",
        accountId: "user-alice",
        displayName: "Alice"
      };
      const personalScope: LibraryScope = {
        installationId: "inst-1",
        scopeType: "personal",
        ownerAccountId: "user-alice"
      };
      const channelScope = {
        installationId: "inst-1",
        area: "personal" as const,
        ownerId: "user-alice"
      };

      const teamDef = toStudioReleaseTeamDefinition(personalScope, {
        name: "My Release Team",
        reportFormat: "brief"
      });
      const store = new StudioDeploymentStore(revisions, { now: () => "2026-05-01T10:00:00.000Z" });
      const first = await store.deploy(actor, personalScope, teamDef, {
        activeSchedules: ["sched-daily-1"],
        activeRunIds: ["run-active-1"]
      });
      await store.registerActiveWork(actor, personalScope, first.deployment.deploymentId, {
        schedules: ["sched-weekly-2"],
        activeRunIds: ["run-active-2"]
      });

      // Send a message into the team room so we can verify history rows remain intact in storage
      const beforeRevoke = await listRooms(revisions, channelScope, actor);
      const teamRoom = beforeRevoke.rooms.find((r) => r.kind === "team")!;
      const sent = await beforeRevoke.snapshot!.apply({
        roomId: teamRoom.id,
        requestId: "msg-1",
        scopeKey: beforeRevoke.snapshot!.scopeKey,
        action: { type: "send", message: { text: "릴리즈 준비 상태 확인 부탁드립니다." } }
      });
      expect(sent.ok).toBe(true);

      const messageResourceKey = JSON.stringify(["messenger", first.assignmentId, "team", teamRoom.id]);
      const historyBefore = await revisions.read<{ messages: unknown[] }>(channelScope, messageResourceKey);
      expect(historyBefore?.value.messages).toHaveLength(1);

      const stoppedSchedules: string[] = [];
      const stoppedRuns: string[] = [];
      const revoked = await store.revokeDeployment(
        actor,
        personalScope,
        first.deployment.deploymentId,
        first.deployment.deploymentVersion,
        {
          onStopSchedule: (id) => stoppedSchedules.push(id),
          onStopRun: (id) => stoppedRuns.push(id)
        }
      );

      expect(revoked.deployment.status).toBe("Undeployed");
      expect(revoked.revocationEpoch).toBe(1);
      expect(stoppedSchedules).toEqual(["sched-daily-1", "sched-weekly-2"]);
      expect(stoppedRuns).toEqual(["run-active-1", "run-active-2"]);

      // Channels withdrawn from directory immediately, stale grant rejected, message history untouched
      const afterRevoke = await listRooms(revisions, channelScope, actor);
      expect(afterRevoke.rooms).toEqual([]);
      const lateWrite = await beforeRevoke.snapshot!.apply({
        roomId: teamRoom.id,
        requestId: "msg-late",
        scopeKey: beforeRevoke.snapshot!.scopeKey,
        action: { type: "send", message: { text: "Should be blocked" } }
      });
      expect(lateWrite.ok).toBe(false);
      const historyAfter = await revisions.read<{ messages: unknown[] }>(channelScope, messageResourceKey);
      expect(historyAfter?.value.messages).toHaveLength(1);

      // Redeploy produces a brand-new never-reused assignmentId
      const redeployed = await store.redeploy(
        actor,
        personalScope,
        teamDef,
        first.deployment.deploymentId
      );
      expect(redeployed.assignmentId).not.toBe(first.assignmentId);
      expect(redeployed.assignmentId).toMatch(/^asgn-p-[a-f0-9]{8}-2$/);
      expect(redeployed.assignmentId).not.toMatch(/^dep-\d+$/i);
      expect(redeployed.previousAssignmentId).toBe(first.assignmentId);

      const afterRedeploy = await listRooms(revisions, channelScope, actor);
      expect(afterRedeploy.rooms.map((r) => r.kind)).toEqual(["team", "dm", "dm"]);
      expect(afterRedeploy.rooms.find((r) => r.kind === "team")!.id).not.toBe(teamRoom.id);

      const state = await store.getState(actor, personalScope);
      expect(state.usedAssignmentIds).toEqual([first.assignmentId, redeployed.assignmentId]);
    } finally {
      db.close();
    }
  });

  test("3. shared deployment requires canManageProject, enforces 1 shared team per project, enforces 15 AI member cap & single-level groups, and isolates personal vs shared scopes", async () => {
    const { db, revisions } = createTestEnv();
    try {
      const admin: StudioDeploymentActor = {
        installationId: "inst-1",
        accountId: "user-admin",
        displayName: "Admin",
        canManageProject: true
      };
      const nonAdmin: StudioDeploymentActor = {
        installationId: "inst-1",
        accountId: "user-member",
        displayName: "Member",
        canManageProject: false
      };
      const sharedScope: LibraryScope = {
        installationId: "inst-1",
        scopeType: "shared",
        projectId: "10001"
      };
      const personalScope: LibraryScope = {
        installationId: "inst-1",
        scopeType: "personal",
        ownerAccountId: "user-admin"
      };
      const sharedChannelScope = {
        installationId: "inst-1",
        area: "project" as const,
        projectId: "10001"
      };

      const store = new StudioDeploymentStore(revisions);
      const sharedTeamA = makePublishedProjectTeam(sharedScope, "Shared Core A");
      const sharedTeamB = makePublishedProjectTeam(sharedScope, "Shared Core B");
      const personalTeam = makePublishedProjectTeam(personalScope, "Personal Core");

      // Non-admin cannot deploy shared team
      await expect(store.deploy(nonAdmin, sharedScope, sharedTeamA)).rejects.toThrow("NOT_AVAILABLE");

      // Cross-scope definition deployment is rejected
      await expect(store.deploy(admin, sharedScope, personalTeam)).rejects.toThrow("INVALID_SCOPE");

      // Max 15 AI members enforced (16 AI members rejected even with humans)
      const sixteenAiMembers: TeamDefinitionMember[] = Array.from({ length: 16 }, (_, idx) => ({
        agentId: `ai-${idx + 1}`,
        roleId: "QA Engineer",
        isHuman: false,
        groups: []
      }));
      const oversizedTeam: TeamDefinition = {
        ...sharedTeamA,
        leaderMode: "ai_leader",
        leaderAgentId: "ai-1",
        members: [...sixteenAiMembers, { agentId: "human-1", roleId: "Custom", isHuman: true, groups: [] }]
      };
      await expect(store.deploy(admin, sharedScope, oversizedTeam)).rejects.toThrow("AI_MEMBER_LIMIT_EXCEEDED");

      // Nested group rejected
      const nestedGroupTeam: TeamDefinition = {
        ...sharedTeamA,
        groups: [{ groupId: "g-nested", name: "Sub Group", parentGroupId: "g-root" as unknown as null }]
      };
      await expect(store.deploy(admin, sharedScope, nestedGroupTeam)).rejects.toThrow("NESTED_GROUP_FORBIDDEN");

      // Admin deploys the first shared team
      const sharedDep = await store.deploy(admin, sharedScope, sharedTeamA, {
        humans: [
          { id: "user-admin", name: "Admin", canSend: true, canPin: true },
          { id: "user-member", name: "Member", canSend: false, canPin: false }
        ]
      });
      expect(sharedDep.assignmentId).toMatch(/^asgn-s-[a-f0-9]{8}-1$/);

      // Second shared team on the same project is blocked
      await expect(store.deploy(admin, sharedScope, sharedTeamB)).rejects.toThrow("SHARED_TEAM_ALREADY_EXISTS");

      // Exactly 15 AI members (counting AI leader, deduplicating multi-group membership, excluding humans) succeeds
      const fifteenAiWithGroups: TeamDefinitionMember[] = Array.from({ length: 15 }, (_, idx) => ({
        agentId: `ai-cap-${idx + 1}`,
        roleId: idx === 0 ? "PM" : "QA Engineer",
        isHuman: false,
        groups: idx === 0 ? ["g-alpha", "g-beta"] : ["g-alpha"]
      }));
      const boundaryTeam: TeamDefinition = {
        ...personalTeam,
        name: "Fifteen AI Cap Team",
        leaderMode: "ai_leader",
        leaderAgentId: "ai-cap-1",
        groups: [
          { groupId: "g-alpha", name: "Alpha" },
          { groupId: "g-beta", name: "Beta" }
        ],
        members: [...fifteenAiWithGroups, { agentId: "human-observer", roleId: "Custom", isHuman: true, groups: [] }]
      };
      const boundaryDep = await store.deploy(admin, personalScope, boundaryTeam);
      expect(boundaryDep.deployment.aiMemberCount).toBe(15);

      // Personal deployment on the same user is completely isolated from shared deployment
      const personalDep = await store.deploy(admin, personalScope, personalTeam);
      expect(await store.listDeployments(admin, personalScope)).toHaveLength(2);
      expect(await store.listDeployments(admin, sharedScope)).toHaveLength(1);
      expect(
        (await store.listDeployments(admin, personalScope)).map((d) => d.deployment.deploymentId)
      ).toEqual([boundaryDep.deployment.deploymentId, personalDep.deployment.deploymentId]);
      expect((await store.listDeployments(admin, sharedScope))[0]?.deployment.deploymentId).toBe(
        sharedDep.deployment.deploymentId
      );

      // Another user cannot read admin's personal scope
      await expect(store.listDeployments(nonAdmin, personalScope)).rejects.toThrow("NOT_AVAILABLE");
      await expect(store.getState(nonAdmin, personalScope)).rejects.toThrow("NOT_AVAILABLE");

      // Shared channels respect per-human grants
      const adminRooms = await listRooms(revisions, sharedChannelScope, admin);
      const memberRooms = await listRooms(revisions, sharedChannelScope, nonAdmin);
      expect(adminRooms.rooms[0]?.kind).toBe("project");
      expect(adminRooms.rooms[0]?.canSend).toBe(true);
      expect(memberRooms.rooms[0]?.canSend).toBe(false);
    } finally {
      db.close();
    }
  });

  test("4. leadership change records zero inherited approvals, zero auto-executions, and persists updated routing rules", async () => {
    const { db, revisions } = createTestEnv();
    try {
      const actor: StudioDeploymentActor = {
        installationId: "inst-1",
        accountId: "user-alice",
        displayName: "Alice"
      };
      const personalScope: LibraryScope = {
        installationId: "inst-1",
        scopeType: "personal",
        ownerAccountId: "user-alice"
      };
      const channelScope = {
        installationId: "inst-1",
        area: "personal" as const,
        ownerId: "user-alice"
      };

      const teamDef = makePublishedProjectTeam(personalScope, "Leadership Team");
      const pmId = teamDef.members.find((m) => m.roleId === "PM")!.agentId;
      const riskId = teamDef.members.find((m) => m.roleId === "Risk Analyst")!.agentId;
      const reporterId = teamDef.members.find((m) => m.roleId === "Reporter")!.agentId;

      const store = new StudioDeploymentStore(revisions);
      const deployed = await store.deploy(actor, personalScope, teamDef);
      expect(deployed.deployment.leaderAgentId).toBe(pmId);

      const updated = await store.updateLeadership(
        actor,
        personalScope,
        deployed.deployment.deploymentId,
        deployed.deployment.deploymentVersion,
        {
          leaderMode: "ai_leader",
          leaderAgentId: riskId,
          leaderPreset: "Director",
          autonomyByAgent: { [riskId]: "C", [reporterId]: "A" },
          backupsByAgent: { [riskId]: reporterId },
          routingRules: [
            { ruleId: "rule-risk", matchTag: "security", targetAgentId: riskId },
            { ruleId: "rule-report", matchRoleId: "Reporter", targetAgentId: reporterId }
          ],
          pendingApprovalIds: ["apr-101", "apr-102"]
        }
      );

      expect(updated.leaderReplacement).not.toBeNull();
      expect(updated.leaderReplacement?.previousLeaderId).toBe(pmId);
      expect(updated.leaderReplacement?.newLeaderId).toBe(riskId);
      expect(updated.leaderReplacement?.revalidationRequiredApprovalIds).toEqual(["apr-101", "apr-102"]);
      expect(updated.leaderReplacement?.inheritedApprovalIds).toEqual([]);
      expect(updated.leaderReplacement?.autoExecutedCount).toBe(0);

      // Verify persistence across fresh instance
      const freshStore = new StudioDeploymentStore(revisions);
      const reloaded = await freshStore.getDeployment(actor, personalScope, deployed.deployment.deploymentId);
      expect(reloaded.leadership.leaderAgentId).toBe(riskId);
      expect(reloaded.leadership.leaderPreset).toBe("Director");
      expect(reloaded.leadership.autonomyByAgent[riskId]).toBe("C");
      expect(reloaded.leadership.backupsByAgent[riskId]).toBe(reporterId);
      expect(reloaded.leadership.routingRules).toHaveLength(2);
      expect(reloaded.lastLeaderReplacement?.inheritedApprovalIds).toEqual([]);
      expect(reloaded.lastLeaderReplacement?.autoExecutedCount).toBe(0);

      // Channels republished cleanly with updated version
      expect(updated.channelDirectoryVersion).toBe(2);
      const rooms = await listRooms(revisions, channelScope, actor);
      expect(rooms.rooms.find((r) => r.kind === "team")?.mentions).toContain("@leader");

      // Stale version rejected with VERSION_CONFLICT
      await expect(
        freshStore.updateLeadership(
          actor,
          personalScope,
          deployed.deployment.deploymentId,
          deployed.deployment.deploymentVersion,
          { leaderMode: "user_leader" }
        )
      ).rejects.toThrow("VERSION_CONFLICT");
    } finally {
      db.close();
    }
  });

  test("5. PM/QA preset round-trips cleanly and previewReleasePresetInPlayground enforces read-only, delegationAllowed, restricted-comment exclusion, and BudgetState hold/settlement", async () => {
    const personalScope: LibraryScope = {
      installationId: "inst-1",
      scopeType: "personal",
      ownerAccountId: "user-alice"
    };

    // Round-trip Track B RELEASE_REVIEW_PRESET -> Track C TeamDefinition -> Track B config
    const briefDef = toStudioReleaseTeamDefinition(personalScope, {
      name: "  Release   Review  Team ",
      reportFormat: "brief"
    });
    expect(briefDef.templateId).toBe("release-review-preset");
    expect(briefDef.publishedVersion).toBe(1);
    expect(briefDef.leaderMode).toBe("ai_leader");
    expect(briefDef.members.map((m) => m.roleId)).toEqual(["PM", "QA Engineer"]);
    expect(toReleasePresetConfig(briefDef)).toEqual({
      templateId: RELEASE_REVIEW_PRESET.templateId,
      name: "Release Review Team",
      reportFormat: "brief",
      members: [
        { role: "pm", title: "PM", leader: true },
        { role: "qa", title: "QA Engineer", leader: false }
      ]
    });

    // Also compatible with TEAM-MVP-RELEASE and "detailed" format
    const detailedMvpDef = toStudioReleaseTeamDefinition(personalScope, {
      templateId: "TEAM-MVP-RELEASE",
      name: "MVP Release Squad",
      reportFormat: "detailed"
    });
    expect(detailedMvpDef.templateId).toBe("TEAM-MVP-RELEASE");
    expect(toReleasePresetConfig(detailedMvpDef)).toEqual({
      templateId: "release-review-preset",
      name: "MVP Release Squad",
      reportFormat: "detailed",
      members: [
        { role: "pm", title: "PM", leader: true },
        { role: "qa", title: "QA Engineer", leader: false }
      ]
    });

    // Rejects incompatible teams (>2 roles or non-PM/QA roles)
    const teamWithExtraRole = makePublishedProjectTeam(personalScope, "Five Role Team");
    expect(() => toReleasePresetConfig(teamWithExtraRole)).toThrow("INCOMPATIBLE_RELEASE_PRESET");

    const nonQaTeam: TeamDefinition = {
      ...briefDef,
      members: [
        briefDef.members[0]!,
        { agentId: "agent-risk", roleId: "Risk Analyst", isHuman: false, groups: [] }
      ]
    };
    expect(() => toReleasePresetConfig(nonQaTeam)).toThrow("INCOMPATIBLE_RELEASE_PRESET");

    // 5a. Offline playground preview enforces read-only policy, delegationAllowed, and restricted-comment exclusion
    const preview = await previewReleasePresetInPlayground(briefDef, {
      prompt: "/review PROJ-101 is this release ready?",
      requestedActions: [
        "read_analyze",
        "jira_comment",
        "jira_transition",
        "jira_create_issue",
        "jira_delete"
      ],
      evidenceSources: [
        { sourceId: "issue-101", title: "PROJ-101 release ticket", accessible: true },
        { sourceId: "att-restricted", title: "Private security dump", accessible: false }
      ],
      comments: [
        { commentId: "c-public", text: "회귀 테스트 통과했습니다.", restricted: false },
        { commentId: "c-secret", text: "내부 보안 감사 제한 댓글", restricted: true }
      ]
    });

    expect(preview.releaseReviewIntent).toBe(true);
    expect(preview.readOnlyEnforced).toBe(true);
    expect(preview.sideEffects.operationalWrites).toBe(0);
    expect(preview.sideEffects.realDelegations).toBe(0);
    expect(preview.delegation.allowed).toBe(true);
    expect(preview.delegation.path).toEqual(["pm", "qa"]);
    expect(delegationAllowed(["pm"], "qa")).toBe(true);
    expect(preview.missingPermissions.map((item) => item.action)).toEqual([
      "jira_comment",
      "jira_transition",
      "jira_create_issue",
      "jira_delete"
    ]);
    expect(preview.missingPermissions.every((item) => item.policy === "Disabled")).toBe(true);
    expect(preview.usedEvidenceIds).toEqual(["issue-101", "c-public"]);
    expect(preview.excludedEvidenceCount).toBe(2);
    expect(preview.simulatedOutput).not.toContain("내부 보안 감사 제한 댓글");
    expect(preview.simulatedOutput).not.toContain("c-secret");

    // 5b. Delegation loop / re-delegation is blocked by Track B's delegationAllowed guard
    const loopAttempt = await previewReleasePresetInPlayground(briefDef, {
      prompt: "Is this release ready to ship?",
      proposedDelegation: { path: ["pm", "qa"], to: "pm" }
    });
    expect(loopAttempt.delegation.allowed).toBe(false);
    expect(loopAttempt.delegation.blockedReason).toBe("DELEGATION_GUARD_BLOCKED");

    // 5c. Non-release-review chat never invokes a real model call or touches budget
    let modelCalls = 0;
    const chatResult = await previewReleasePresetInPlayground(
      briefDef,
      { prompt: "Good morning team, any updates?" },
      {
        useRealModel: true,
        budget: {
          state: initialBudget(),
          rootTaskId: "root-chat",
          nowMs: 1_700_000_000_000,
          limits: [
            { scope: "installation", period: "day", cost: 1_000, calls: 10 },
            { scope: "root:root-chat", period: "lifetime", cost: 1_000, calls: 4 }
          ]
        },
        modelPort: {
          async runPreview() {
            modelCalls += 1;
            return { text: "unexpected", actualCostCents: 10, inputTokens: 10, outputTokens: 10 };
          }
        }
      }
    );
    expect(chatResult.releaseReviewIntent).toBe(false);
    expect(chatResult.delegation.allowed).toBe(false);
    expect(modelCalls).toBe(0);
    expect(chatResult.cost.useRealModel).toBe(false);

    // 5d. Real-model mode wired via Track A BudgetState holds when budget is exhausted
    const held = await previewReleasePresetInPlayground(
      briefDef,
      {
        prompt: "/review PROJ-202",
        estimatedCostCents: 200
      },
      {
        useRealModel: true,
        budget: {
          state: initialBudget(),
          rootTaskId: "root-held",
          callId: "call-held-1",
          nowMs: 1_700_000_000_000,
          limits: [
            { scope: "installation", period: "day", cost: 100, calls: 10 },
            { scope: "root:root-held", period: "lifetime", cost: 100, calls: 4 }
          ]
        },
        modelPort: {
          async runPreview() {
            modelCalls += 1;
            return { text: "must not run", actualCostCents: 50, inputTokens: 20, outputTokens: 10 };
          }
        }
      }
    );
    expect(held.status).toBe("budget_held");
    expect(held.errorCode).toBe("BUDGET_HELD");
    expect(held.budgetReason).toBe("BUDGET_EXHAUSTED");
    expect(modelCalls).toBe(0);
    expect(held.budgetState?.calls).toHaveLength(0);

    // 5e. Real-model mode reserves & settles cleanly in Track A BudgetState when within limits
    const passed = await previewReleasePresetInPlayground(
      briefDef,
      {
        prompt: "/review PROJ-202",
        estimatedCostCents: 80,
        comments: [
          { commentId: "c-ok", text: "QA verdict: pass", restricted: false },
          { commentId: "c-priv", text: "Restricted executive note", restricted: true }
        ]
      },
      {
        useRealModel: true,
        budget: {
          state: initialBudget(),
          rootTaskId: "root-ok",
          callId: "call-ok-1",
          nowMs: 1_700_000_000_000,
          limits: [
            { scope: "installation", period: "day", cost: 500, calls: 10 },
            { scope: "root:root-ok", period: "lifetime", cost: 500, calls: 4 }
          ]
        },
        modelPort: {
          async runPreview(input) {
            modelCalls += 1;
            expect(input.accessibleSourceIds).toEqual(["c-ok"]);
            return {
              text: "Release review preview: QA passed based on c-ok.",
              actualCostCents: 35,
              inputTokens: 120,
              outputTokens: 45
            };
          }
        }
      }
    );
    expect(passed.status).toBe("completed");
    expect(modelCalls).toBe(1);
    expect(passed.cost.actualCostCents).toBe(35);
    expect(passed.sideEffects.operationalWrites).toBe(0);
    expect(passed.budgetState?.calls).toHaveLength(1);
    expect(passed.budgetState?.calls[0]?.status).toBe("settled");
    expect(passed.budgetState?.calls[0]?.actualCost).toBe(35);
  });
});
