import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage.js";
import { channelSnapshot } from "../src/forge/channels.js";
import { publishTeamChannels } from "../src/forge/team-channels.js";
import {
  StudioDeploymentStore,
  assertNoCrossScopeExchange,
  type ChannelHumanInput,
  type StudioDeploymentActor
} from "../src/forge/studio-deployments.js";
import { studioTeamDirectory } from "../src/forge/studio-feed.js";
import {
  previewReleasePresetInPlayground,
  toReleasePresetConfig,
  toStudioReleaseTeamDefinition
} from "../src/domain/playground/releasePresetCompat.js";
import { RELEASE_REVIEW_PRESET } from "../src/domain/release-team/preset.js";
import { DefinitionLibrary, type LibraryScope, type TeamDefinition } from "../src/domain/library/index.js";
import { initialBudget } from "../src/domain/budget.js";

function createSqliteRevisions(): RevisionStore {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

function makePublishedTeam(scope: LibraryScope, name: string): TeamDefinition {
  const lib = new DefinitionLibrary({ now: () => "2026-12-19T02:00:00.000Z" });
  const draft = lib.createTeamFromTemplate(scope, { templateId: "TEAM-02", name });
  return lib.publishDefinition(scope, draft.definitionId, draft.version) as TeamDefinition;
}

describe("Round 3 Track C — Studio participant grants, channel recovery, isolation & PM/QA compat", () => {
  test("shared deployment participant grants update human access, enforce admin checks, and republish authoritative channels", async () => {
    const revisions = createSqliteRevisions();
    let tick = Date.parse("2026-12-19T02:00:00.000Z");
    const store = new StudioDeploymentStore(revisions, { now: () => new Date((tick += 1000)).toISOString() });

    const sharedScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "shared",
      projectId: "proj-100"
    };
    const admin: StudioDeploymentActor = {
      installationId: "inst-r3",
      accountId: "acc-admin",
      displayName: "Admin Lead",
      canManageProject: true
    };
    const member: StudioDeploymentActor = {
      installationId: "inst-r3",
      accountId: "acc-dev",
      displayName: "Dev Member",
      canManageProject: false
    };

    const team = makePublishedTeam(sharedScope, "Project Ops Team");
    const deployed = await store.deploy(admin, sharedScope, team, {
      humans: [{ id: "acc-admin", name: "Admin Lead", canSend: true, canPin: true }]
    });

    // Non-admin cannot modify shared participant grants
    await expect(
      store.updateParticipants(member, sharedScope, deployed.deployment.deploymentId, deployed.deployment.deploymentVersion, [
        { id: "acc-admin", name: "Admin Lead", canSend: true, canPin: true },
        { id: "acc-dev", name: "Dev Member", canSend: true, canPin: false }
      ])
    ).rejects.toThrow(/administrator|NOT_AVAILABLE/i);

    // Admin grants Dev Member read/send access without pin
    const granted = await store.updateParticipants(
      admin,
      sharedScope,
      deployed.deployment.deploymentId,
      deployed.deployment.deploymentVersion,
      [
        { id: "acc-admin", name: "Admin Lead", canSend: true, canPin: true },
        { id: "acc-dev", name: "Dev Member", canSend: true, canPin: false }
      ]
    );
    expect(granted.record.humans).toHaveLength(2);
    expect(granted.channelDirectoryVersion).toBeGreaterThan(deployed.channelDirectoryVersion);

    // Dev Member now sees the project team channel with canSend=true
    const devSnap = await channelSnapshot(
      revisions,
      { installationId: "inst-r3", area: "project", projectId: "proj-100" },
      { installationId: "inst-r3", accountId: "acc-dev" },
      async () => true
    );
    expect(devSnap).not.toBeNull();
    expect(devSnap!.rooms.length).toBeGreaterThanOrEqual(1);
    expect(devSnap!.rooms[0]?.canSend).toBe(true);

    // Admin revokes Dev Member from participant grants -> Dev Member loses channel immediately
    const revokedGrant = await store.updateParticipants(
      admin,
      sharedScope,
      granted.deployment.deploymentId,
      granted.deployment.deploymentVersion,
      [{ id: "acc-admin", name: "Admin Lead", canSend: true, canPin: true }]
    );
    expect(revokedGrant.record.humans).toHaveLength(1);

    const devSnapAfter = await channelSnapshot(
      revisions,
      { installationId: "inst-r3", area: "project", projectId: "proj-100" },
      { installationId: "inst-r3", accountId: "acc-dev" },
      async () => true
    );
    expect(devSnapAfter?.rooms ?? []).toHaveLength(0);

    // Personal deployment rejects adding non-owner humans
    const personalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-admin"
    };
    const personalTeam = makePublishedTeam(personalScope, "My Private Team");
    const personalDep = await store.deploy(
      { installationId: "inst-r3", accountId: "acc-admin", displayName: "Admin Lead" },
      personalScope,
      personalTeam
    );
    await expect(
      store.updateParticipants(
        { installationId: "inst-r3", accountId: "acc-admin", displayName: "Admin Lead" },
        personalScope,
        personalDep.deployment.deploymentId,
        personalDep.deployment.deploymentVersion,
        [
          { id: "acc-admin", name: "Admin Lead", canSend: true, canPin: true },
          { id: "acc-dev", name: "Dev Member", canSend: true, canPin: false }
        ] as readonly ChannelHumanInput[]
      )
    ).rejects.toThrow(/owning user/i);
  });

  test("detects partial deployment/channel drift and reconciles authoritative channels without reusing revoked assignment IDs", async () => {
    const revisions = createSqliteRevisions();
    let tick = Date.parse("2026-12-19T02:10:00.000Z");
    const store = new StudioDeploymentStore(revisions, { now: () => new Date((tick += 1000)).toISOString() });

    const personalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };
    const actor: StudioDeploymentActor = {
      installationId: "inst-r3",
      accountId: "acc-mina",
      displayName: "Mina"
    };
    const team = makePublishedTeam(personalScope, "Mina Personal Team");
    const deployed = await store.deploy(actor, personalScope, team);

    const cleanStatus = await store.getChannelRecoveryStatus(actor, personalScope);
    expect(cleanStatus.inSync).toBe(true);
    expect(cleanStatus.expectedChannelDirectoryVersion).toBe(cleanStatus.actualChannelDirectoryVersion);
    expect(cleanStatus.authoritativeAssignments).toHaveLength(1);
    expect(cleanStatus.authoritativeAssignments[0]?.assignmentId).toBe(deployed.assignmentId);

    // Simulate a partial failure where messenger:deployments advanced without studio:deployments:v1 updating
    await publishTeamChannels(
      revisions,
      { installationId: "inst-r3", area: "personal", ownerId: "acc-mina" },
      actor,
      deployed.channelDirectoryVersion,
      []
    );

    const drifted = await store.getChannelRecoveryStatus(actor, personalScope);
    expect(drifted.inSync).toBe(false);
    expect(drifted.actualChannelDirectoryVersion).toBe(deployed.channelDirectoryVersion + 1);
    expect(drifted.expectedChannelDirectoryVersion).toBe(deployed.channelDirectoryVersion);
    expect(drifted.recoveryAction).toBe("republish_authoritative_channels");

    // Because versions diverged, studioTeamDirectory fails closed (returns empty) until reconciled!
    const dirBefore = studioTeamDirectory(revisions, actor);
    expect(await dirBefore.personalTeams("inst-r3", "acc-mina")).toEqual([]);

    // Reconcile restores authoritative channels & bumps channelDirectoryVersion cleanly without rotating away active ID
    const reconciled = await store.reconcileChannelDirectory(actor, personalScope);
    expect(reconciled.inSync).toBe(true);
    expect(reconciled.actualChannelDirectoryVersion).toBe(reconciled.expectedChannelDirectoryVersion);
    expect(reconciled.authoritativeAssignments[0]?.assignmentId).toBe(deployed.assignmentId);

    // studioTeamDirectory immediately serves the active team again
    const dirAfter = studioTeamDirectory(revisions, actor);
    const activeTeams = await dirAfter.personalTeams("inst-r3", "acc-mina");
    expect(activeTeams).toHaveLength(1);
    expect(activeTeams[0]?.teamId).toBe(deployed.assignmentId);

    // Revoke & redeploy rotates assignmentId and never reuses the revoked one
    const redeployed = await store.redeploy(actor, personalScope, team, deployed.deployment.deploymentId);
    expect(redeployed.assignmentId).not.toBe(deployed.assignmentId);
    expect(redeployed.assignmentId).not.toMatch(/^dep-\d+$/i);
    const postRedeploy = await store.getChannelRecoveryStatus(actor, personalScope);
    expect(postRedeploy.inSync).toBe(true);
    expect(postRedeploy.authoritativeAssignments.map((a) => a.assignmentId)).toEqual([redeployed.assignmentId]);
  });

  test("private and shared teams never auto-delegate or exchange private material", () => {
    const personalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };
    const sharedScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "shared",
      projectId: "proj-100"
    };
    const otherPersonalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-other"
    };

    const personalToShared = assertNoCrossScopeExchange(personalScope, sharedScope, "auto_delegation");
    expect(personalToShared.allowed).toBe(false);
    expect(personalToShared.code).toBe("CROSS_SCOPE_EXCHANGE_BLOCKED");

    const sharedToPersonal = assertNoCrossScopeExchange(sharedScope, personalScope, "private_material");
    expect(sharedToPersonal.allowed).toBe(false);
    expect(sharedToPersonal.code).toBe("CROSS_SCOPE_EXCHANGE_BLOCKED");

    const crossUserPersonal = assertNoCrossScopeExchange(personalScope, otherPersonalScope, "memory_transfer");
    expect(crossUserPersonal.allowed).toBe(false);

    const samePersonal = assertNoCrossScopeExchange(personalScope, personalScope, "auto_delegation");
    expect(samePersonal.allowed).toBe(true);
  });

  test("PM/QA Release Review preset preserves bidirectional compatibility, zero-write Playground preview, and P17 budget accounting", async () => {
    const revisions = createSqliteRevisions();
    const now = Date.parse("2026-12-19T02:20:00.000Z");
    const store = new StudioDeploymentStore(revisions, { now: () => new Date(now).toISOString() });

    const scope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };
    const actor: StudioDeploymentActor = {
      installationId: "inst-r3",
      accountId: "acc-mina",
      displayName: "Mina"
    };

    const studioTeam = toStudioReleaseTeamDefinition(scope, {
      name: "Release Review Team",
      now: new Date(now).toISOString()
    });
    const roundTripped = toReleasePresetConfig(studioTeam);
    expect(roundTripped.name).toBe("Release Review Team");
    expect(roundTripped.members.map((m) => m.role)).toEqual(RELEASE_REVIEW_PRESET.members.map((m) => m.role));

    // Deploy PM/QA preset and verify leadership change inherits zero pending approvals
    const deployed = await store.deploy(actor, scope, studioTeam, { overrides: { projectIds: ["10001"] } });
    const updated = await store.updateLeadership(
      actor,
      scope,
      deployed.deployment.deploymentId,
      deployed.deployment.deploymentVersion,
      {
        leaderMode: "user_leader",
        leaderAgentId: null,
        leaderPreset: "Manager",
        pendingApprovalIds: ["apr-1", "apr-2"]
      }
    );
    expect(updated.leaderReplacement?.inheritedApprovalIds).toEqual([]);
    expect(updated.leaderReplacement?.revalidationRequiredApprovalIds).toEqual(["apr-1", "apr-2"]);
    expect(updated.leaderReplacement?.autoExecutedCount).toBe(0);

    // Playground preview: excludes restricted comments, zero writes, real-model mode charges P17 budget
    const budgetState = initialBudget();
    const preview = await previewReleasePresetInPlayground(
      studioTeam,
      {
        prompt: "Review release readiness for PAY-42",
        estimatedCostCents: 60,
        comments: [
          { commentId: "c-pub", text: "QA sign-off ready for PAY-42", restricted: false },
          { commentId: "c-sec", text: "Internal secret note do not expose", restricted: true }
        ]
      },
      {
        useRealModel: true,
        modelPort: {
          runPreview: async () => ({
            text: "Release readiness summary based on c-pub.",
            actualCostCents: 25,
            inputTokens: 90,
            outputTokens: 30
          })
        },
        budget: {
          state: budgetState,
          rootTaskId: "root-playground-1",
          nowMs: now,
          limits: [
            { scope: "installation", period: "day", cost: 500, calls: 10 },
            { scope: "root:root-playground-1", period: "lifetime", cost: 500, calls: 4 }
          ]
        }
      }
    );
    expect(preview.sandboxMode).toBe(true);
    expect(preview.readOnlyEnforced).toBe(true);
    expect(preview.sideEffects.operationalWrites).toBe(0);
    expect(preview.sideEffects.realDelegations).toBe(0);
    expect(preview.sideEffects.longTermMemoriesSaved).toBe(0);
    expect(preview.cost.actualCostCents).toBe(25);
    expect(preview.usedEvidenceIds).toEqual(["c-pub"]);
    expect(preview.excludedEvidenceCount).toBe(1);
    expect(JSON.stringify(preview)).not.toContain("Internal secret note");
  });
});
