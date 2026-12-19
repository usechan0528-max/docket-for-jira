import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { RevisionStore, scopeKey } from "../src/forge/storage.js";
import { channelSnapshot } from "../src/forge/channels.js";
import { studioCall } from "../src/forge/studio-host.js";
import {
  StudioDeploymentStore,
  assertNoCrossScopeExchange,
  type StudioDeploymentActor
} from "../src/forge/studio-deployments.js";
import {
  previewReleasePresetInPlayground,
  toStudioReleaseTeamDefinition
} from "../src/domain/playground/releasePresetCompat.js";
import { initialBudget } from "../src/domain/budget.js";
import type { LibraryScope } from "../src/domain/library/types.js";

const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: request }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args)
}));

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({
    ok: true,
    json: async () => ({
      permissions: {
        BROWSE_PROJECTS: { havePermission: true },
        ADMINISTER_PROJECTS: { havePermission: true }
      }
    })
  });
});

const ctx = {
  accountId: "owner",
  cloudId: "site-r4",
  installContext: "ari:cloud:jira::site/site-r4",
  installation: { ari: { installationId: "inst-r4" } },
  extension: { project: { id: "10" } }
};

function setupSqlite() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  return { db, revisions };
}

describe("Round 4 Track C — Studio revocation retry, directory conflict, stale IDs, lost browse grants & PM/QA preset", () => {
  test("interrupted revocation flags pendingRevocationDetected so retry-revocation runs before restore and never revives revoked grants", async () => {
    const { db, revisions } = setupSqlite();
    const personalStorageScope = { area: "personal", ownerId: "owner", installationId: "inst-r4" } as const;
    const personalLibScope: LibraryScope = {
      installationId: "inst-r4",
      scopeType: "personal",
      ownerAccountId: "owner"
    };
    const actor: StudioDeploymentActor = { installationId: "inst-r4", accountId: "owner" };
    const call = (name: string, fields: Record<string, unknown> = {}) =>
      studioCall(revisions, ctx, "personal", { name, payload: { requestId: `req-${name}`, ...fields } });

    expect(
      await call("studio.save", {
        idempotencyKey: "save-1",
        kind: "team",
        templateId: "TEAM-02",
        name: "Release Ops"
      })
    ).toMatchObject({ ok: true });
    expect(
      await call("studio.publish", { definitionId: "team-1", expectedVersion: 1, idempotencyKey: "pub-1" })
    ).toMatchObject({ ok: true });

    const deployed = await call("studio.deploy", { teamDefinitionId: "team-1", projectIds: ["10"] });
    expect(deployed).toMatchObject({ ok: true });
    const { deploymentId, deploymentVersion } = (deployed as { ok: true; data: { deploymentId: string; deploymentVersion: number } }).data;

    // Interrupt studio:deployments:v1 commit during revocation (messenger:deployments already withdrew rooms!)
    db.exec(`CREATE TRIGGER outage BEFORE UPDATE ON docket_state
      WHEN OLD.record_key='${scopeKey(personalStorageScope, "studio:deployments:v1")}'
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);

    expect(await call("studio.revoke", { deploymentId, expectedVersion: deploymentVersion })).toMatchObject({
      ok: false
    });

    // Inspection detects drift AND explicitly warns that a revocation was interrupted
    const store = new StudioDeploymentStore(revisions);
    const recoveryStatus = await store.getChannelRecoveryStatus(actor, personalLibScope);
    expect(recoveryStatus.inSync).toBe(false);
    expect(recoveryStatus.pendingRevocationDetected).toBe(true);
    expect(recoveryStatus.recommendedAction).toBe("retry_interrupted_revocation");
    expect(recoveryStatus.missingAssignmentIds.length).toBe(1);

    // Clear outage -> retry the failed revocation FIRST (do NOT restore channels before retrying!)
    db.exec("DROP TRIGGER outage");
    expect(await call("studio.revoke", { deploymentId, expectedVersion: deploymentVersion })).toMatchObject({
      ok: true
    });

    // Repeated reconciliation after finalized revocation stays empty and NEVER revives the revoked deployment
    for (let i = 0; i < 3; i++) {
      const rec = await call("studio.channels.reconcile");
      expect(rec).toMatchObject({ ok: true, data: { inSync: true } });
    }
    const rooms = await channelSnapshot(revisions, personalStorageScope, actor, async () => true);
    expect(rooms?.rooms).toEqual([]);
  });

  test("rejects stale deployment IDs, version conflicts, and never revives revoked shared participant grants", async () => {
    const { revisions } = setupSqlite();
    const sharedStorageScope = { area: "project", projectId: "10", installationId: "inst-r4" } as const;
    const call = (name: string, fields: Record<string, unknown> = {}) =>
      studioCall(revisions, ctx, "shared", { name, payload: { requestId: `req-${name}`, ...fields } });

    await call("studio.save", {
      idempotencyKey: "s-save",
      kind: "team",
      templateId: "TEAM-02",
      name: "Shared Project Team"
    });
    await call("studio.publish", { definitionId: "team-1", expectedVersion: 1, idempotencyKey: "s-pub" });
    const deployed = await call("studio.deploy", { teamDefinitionId: "team-1", projectIds: ["10"] });
    expect(deployed).toMatchObject({ ok: true });
    const { deploymentId, deploymentVersion } = (deployed as { ok: true; data: { deploymentId: string; deploymentVersion: number } }).data;

    // Grant member access
    const v2 = await call("studio.participants", {
      deploymentId,
      expectedVersion: deploymentVersion,
      humans: [
        { id: "owner", name: "Owner", canSend: true, canPin: true },
        { id: "dev-1", name: "Dev One", canSend: true, canPin: false }
      ]
    });
    expect(v2).toMatchObject({ ok: true });

    // Stale expectedVersion (1 instead of 2) rejected with VERSION_CONFLICT / failure
    expect(
      await call("studio.participants", {
        deploymentId,
        expectedVersion: deploymentVersion,
        humans: [{ id: "owner", name: "Owner", canSend: true, canPin: true }]
      })
    ).toMatchObject({ ok: false });

    // Stale / nonexistent deploymentId rejected
    expect(
      await call("studio.participants", {
        deploymentId: "sdep-nonexistent-999",
        expectedVersion: 1,
        humans: [{ id: "owner", name: "Owner", canSend: true, canPin: true }]
      })
    ).toMatchObject({ ok: false });

    // Revoke dev-1's participant grant cleanly at version 2 -> version 3
    const v3 = await call("studio.participants", {
      deploymentId,
      expectedVersion: 2,
      humans: [{ id: "owner", name: "Owner", canSend: true, canPin: true }]
    });
    expect(v3).toMatchObject({ ok: true });

    // Update leadership at version 3 -> version 4 and run reconcile -> dev-1 MUST stay revoked!
    expect(
      await call("studio.leadership", {
        deploymentId,
        expectedVersion: 3,
        patch: { leaderMode: "user_leader", leaderPreset: "Manager" }
      })
    ).toMatchObject({ ok: true });
    expect(await call("studio.channels.reconcile")).toMatchObject({ ok: true, data: { inSync: true } });

    const devSnap = await channelSnapshot(
      revisions,
      sharedStorageScope,
      { installationId: "inst-r4", accountId: "dev-1" },
      async () => true
    );
    expect(devSnap?.rooms ?? []).toEqual([]);

    // Revoke the deployment itself -> stale deploymentId cannot accept participant or leadership updates afterward
    expect(await call("studio.revoke", { deploymentId, expectedVersion: 4 })).toMatchObject({ ok: true });
    expect(
      await call("studio.participants", {
        deploymentId,
        expectedVersion: 5,
        humans: [{ id: "owner", name: "Owner", canSend: true, canPin: true }]
      })
    ).toMatchObject({ ok: false });
  });

  test("lost project browse grants block repeated channel reconciliation and preserve personal/shared isolation", async () => {
    const { db, revisions } = setupSqlite();
    const personalStorageScope = { area: "personal", ownerId: "owner", installationId: "inst-r4" } as const;
    const call = (name: string, fields: Record<string, unknown> = {}) =>
      studioCall(revisions, ctx, "personal", { name, payload: { requestId: `req-${name}`, ...fields } });

    await call("studio.save", {
      idempotencyKey: "iso-save",
      kind: "team",
      templateId: "TEAM-02",
      name: "Linked Personal Team"
    });
    await call("studio.publish", { definitionId: "team-1", expectedVersion: 1, idempotencyKey: "iso-pub" });
    expect(await call("studio.deploy", { teamDefinitionId: "team-1", projectIds: ["10"] })).toMatchObject({
      ok: true
    });

    // Interrupt a second deployment so directory drifts ahead of studio:deployments:v1
    db.exec(`CREATE TRIGGER outage BEFORE UPDATE ON docket_state
      WHEN OLD.record_key='${scopeKey(personalStorageScope, "studio:deployments:v1")}'
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    expect(await call("studio.deploy", { teamDefinitionId: "team-1", projectIds: ["10"] })).toMatchObject({
      ok: false
    });
    db.exec("DROP TRIGGER outage");

    // Lose BROWSE_PROJECTS on project 10 -> repeated reconcile calls fail closed every time
    request.mockResolvedValue({
      ok: true,
      json: async () => ({ permissions: { BROWSE_PROJECTS: { havePermission: false } } })
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await call("studio.channels.reconcile")).toMatchObject({ ok: false });
      expect(
        await channelSnapshot(
          revisions,
          personalStorageScope,
          { installationId: "inst-r4", accountId: "owner" },
          async () => true
        )
      ).toBeNull();
    }

    // Personal <-> Shared exchange guard blocks auto-delegation & private material transfer
    const pScope: LibraryScope = { installationId: "inst-r4", scopeType: "personal", ownerAccountId: "owner" };
    const sScope: LibraryScope = { installationId: "inst-r4", scopeType: "shared", projectId: "10" };
    expect(assertNoCrossScopeExchange(pScope, sScope, "auto_delegation").allowed).toBe(false);
    expect(assertNoCrossScopeExchange(sScope, pScope, "private_material").allowed).toBe(false);
  });

  test("PM/QA preset holds real-model preview when budget/authority is missing and excludes restricted comments", async () => {
    const scope: LibraryScope = { installationId: "inst-r4", scopeType: "personal", ownerAccountId: "owner" };
    const team = toStudioReleaseTeamDefinition(scope, {
      name: "Release Review Team",
      now: "2026-12-19T03:00:00.000Z"
    });

    // Missing budget (0 cost allowed) holds real-model execution with zero model calls & zero writes
    let modelInvocations = 0;
    const held = await previewReleasePresetInPlayground(
      team,
      {
        prompt: "/review KAN-1",
        estimatedCostCents: 50,
        comments: [
          { commentId: "c-pub", text: "QA verified staging checks", restricted: false },
          { commentId: "c-res", text: "Restricted admin-only token", restricted: true }
        ]
      },
      {
        useRealModel: true,
        budget: {
          state: initialBudget(),
          rootTaskId: "root-r4-hold",
          nowMs: Date.parse("2026-12-19T03:00:00.000Z"),
          limits: [
            { scope: "installation", period: "day", cost: 0, calls: 0 },
            { scope: "root:root-r4-hold", period: "lifetime", cost: 0, calls: 0 }
          ]
        },
        modelPort: {
          async runPreview() {
            modelInvocations += 1;
            return { text: "must not run", actualCostCents: 10, inputTokens: 10, outputTokens: 10 };
          }
        }
      }
    );
    expect(held.status).toBe("budget_held");
    expect(modelInvocations).toBe(0);
    expect(held.sideEffects.operationalWrites).toBe(0);
    expect(held.usedEvidenceIds).toEqual(["c-pub"]);
    expect(JSON.stringify(held)).not.toContain("Restricted admin-only token");
  });
});
