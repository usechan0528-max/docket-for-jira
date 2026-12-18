import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage.js";
import { channelSnapshot } from "../src/forge/channels.js";
import { TrackCPersistentHost } from "../src/forge/track-c-host.js";
import type { TeamDefinition } from "../src/domain/library/types.js";

function createSqliteRevisions() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const minaCtx = {
  accountId: "acc-mina",
  cloudId: "site-1",
  installContext: "ari:cloud:jira::site/site-1",
  installation: { ari: { installationId: "inst-1" } }
};

describe("TrackCPersistentHost unified Round 2 persistence and channel/UI integration", () => {
  test("persists definitions, PM-QA release preset preview, deployments -> publishTeamChannels, skills, knowledge/memory, and live overview across host restarts", async () => {
    const revisions = createSqliteRevisions();
    let now = Date.parse("2026-12-19T01:00:00Z");
    const host1 = new TrackCPersistentHost(revisions, {
      nowMs: () => now,
      ports: {
        isProjectMember: async () => true,
        isProjectAdmin: async (acc) => acc === "acc-mina",
        hasResourceAccess: (_acc, resId) => resId !== "task-revoked",
        loadPersonalTasks: async () => [
          {
            id: "task-1",
            installationId: "inst-1",
            ownerId: "acc-mina",
            title: "Verify Friday payment release",
            description: "",
            status: "open",
            priority: "high",
            startDate: "2026-12-19",
            dueDate: "2026-12-19",
            dueTime: null,
            estimateMinutes: 60,
            tags: [],
            checklist: [],
            recurrence: null,
            occurrences: {},
            block: null,
            notes: "",
            attachments: [],
            reminders: [],
            timeEntries: [],
            timer: null,
            access: { mode: "none", teamIds: [], agentIds: [], fields: { notes: false, attachments: false }, grantedAt: {}, consents: [] },
            accessVersion: 1,
            jiraIssueId: null,
            links: { issueIds: [], requestIds: [], candidateIds: [] },
            seq: 1,
            createdAt: "2026-12-18T09:00:00Z",
            updatedAt: "2026-12-18T09:00:00Z"
          },
          {
            id: "task-revoked",
            installationId: "inst-1",
            ownerId: "acc-mina",
            title: "Revoked secret task",
            description: "",
            status: "open",
            priority: "low",
            startDate: null,
            dueDate: null,
            dueTime: null,
            estimateMinutes: null,
            tags: [],
            checklist: [],
            recurrence: null,
            occurrences: {},
            block: null,
            notes: "",
            attachments: [],
            reminders: [],
            timeEntries: [],
            timer: null,
            access: { mode: "none", teamIds: [], agentIds: [], fields: { notes: false, attachments: false }, grantedAt: {}, consents: [] },
            accessVersion: 1,
            jiraIssueId: null,
            links: { issueIds: [], requestIds: [], candidateIds: [] },
            seq: 2,
            createdAt: "2026-12-18T09:00:00Z",
            updatedAt: "2026-12-18T09:00:00Z"
          }
        ]
      }
    });

    const caller = await host1.resolveCaller(minaCtx, "personal");
    expect(caller).not.toBeNull();
    const { scope, actor } = caller!;
    if (scope.scopeType !== "personal") {
      throw new Error("Expected personal scope");
    }

    // 1. Save & publish PM-QA Release Review Preset team + preview in Playground (read-only)
    const draft = await host1.saveDefinition(scope, {
      kind: "team",
      roleOrTemplateId: "release-review-preset",
      name: "My Release Review Team",
      goal: "Check release readiness"
    });
    const published = await host1.publishDefinition(scope, draft.definitionId, draft.version);
    const preview = await host1.previewDefinition(scope, published.definitionId, "Are we ready to release?");
    expect(preview.sandboxMode).toBe(true);
    expect(preview.sideEffects.operationalWrites).toBe(0);

    // 2. Deploy team -> publishes channels directly to Track A's RevisionStore channel directory!
    const deployed = await host1.deployments.deploy(actor, scope, published as TeamDefinition, {
      overrides: { projectIds: ["proj-pay"] }
    });
    expect(deployed.assignmentId).not.toMatch(/^dep-\d+$/i);
    const snapBeforeRevoke = await channelSnapshot(
      revisions,
      { installationId: "inst-1", area: "personal", ownerId: "acc-mina" },
      { installationId: "inst-1", accountId: "acc-mina" },
      async () => true
    );
    expect(snapBeforeRevoke).not.toBeNull();
    expect(snapBeforeRevoke!.rooms.length).toBeGreaterThanOrEqual(1);

    // 3. Connect Knowledge, create Skill, set Insights consent, save Overview preferences
    await host1.connectKnowledgeText(scope, {
      title: "Release Policy",
      sourceType: "markdown",
      referenceMode: "Pinned",
      content: "# Gate\nRequire QA link."
    });
    const skill = await host1.skills.createSkill(scope, {
      name: "Release Gate Check",
      kind: "Instruction",
      inputs: [],
      outputs: [{ name: "summary", type: "text" }],
      steps: [{ id: "s1", type: "Analyze", label: "Check QA links" }]
    });
    await host1.skills.publishSkill(scope, skill.skillId, skill.version);
    await host1.workspaceData.setConsent(scope, true);
    await host1.workspaceData.savePreferences(scope, { density: "Compact" });

    // 4. Restart host (fresh instance on same SQLite RevisionStore) -> verify EVERYTHING persisted!
    now += 1000;
    const host2 = new TrackCPersistentHost(revisions, {
      nowMs: () => now,
      ports: {
        hasResourceAccess: (_acc, resId) => resId !== "task-revoked",
        loadPersonalTasks: async () => []
      }
    });
    expect(await host2.listDefinitions(scope)).toHaveLength(1);
    expect(await host2.deployments.listDeployments(actor, scope)).toHaveLength(1);
    expect(await host2.skills.listSkills(scope)).toHaveLength(1);
    expect(await host2.knowledgeMemory.listSources(scope)).toHaveLength(1);
    expect((await host2.workspaceData.getConsent(scope)).active).toBe(true);

    // Live overview uses persisted Compact density and excludes revoked task
    const overview = await host1.getLiveOverview(actor, scope);
    expect(overview.density).toBe("Compact");
    const myDay = overview.widgets.find((w) => w.id === "my_day");
    expect(myDay?.count).toBe(1);

    // 5. Revoke deployment -> withdraws channels immediately!
    await host2.deployments.revokeDeployment(
      actor,
      scope,
      deployed.deployment.deploymentId,
      deployed.deployment.deploymentVersion
    );
    const snapAfterRevoke = await channelSnapshot(
      revisions,
      { installationId: "inst-1", area: "personal", ownerId: "acc-mina" },
      { installationId: "inst-1", accountId: "acc-mina" },
      async () => true
    );
    expect(snapAfterRevoke).not.toBeNull();
    expect(snapAfterRevoke!.rooms).toHaveLength(0);
  });
});
