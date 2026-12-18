import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage.js";
import { RunService } from "../src/forge/worker.js";
import { StudioSkillStore } from "../src/forge/studio-skills.js";
import { StudioKnowledgeMemoryStore } from "../src/forge/studio-knowledge-memory.js";
import { WorkspaceStore } from "../src/forge/workspace-store.js";
import { workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace.js";
import { studioFeedPorts, studioTeamDirectory } from "../src/forge/studio-feed.js";
import { TrackCPersistentHost } from "../src/forge/track-c-host.js";
import {
  MemoryResultStore,
  ProjectReviewService,
  ProjectRuntime,
  type ProjectJiraPort
} from "../src/forge/project/index.js";
import type { Interpreter, IssueFacts } from "../src/domain/requests/types.js";
import { DEFAULT_PERSONAL_WIDGET_ORDER } from "../src/domain/overview/index.js";
import type { LibraryScope, TeamDefinition } from "../src/domain/library/types.js";

function createSqliteRevisions(): RevisionStore {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  return new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
}

const minaCtx = {
  accountId: "acc-mina",
  cloudId: "site-r3",
  installContext: "ari:cloud:jira::site/site-r3",
  installation: { ari: { installationId: "inst-r3" } }
};

describe("Round 3 Track C — Skills guarded runtime, Knowledge/Memory citations & B-fed Insights/Coach/Overview", () => {
  test("Skills bind to Track A unified installation ledger (stop/resume, budget cap, denied authority, no duplicate runs)", async () => {
    const revisions = createSqliteRevisions();
    let now = Date.parse("2026-12-19T02:30:00.000Z");
    const skillStore = new StudioSkillStore(revisions, { nowMs: () => now });
    const runs = new RunService(
      revisions,
      "inst-r3",
      async () => {},
      async () => null,
      () => now,
      async () => ({ current: () => true })
    );

    const scope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };

    const draft = await skillStore.createSkill(scope, {
      name: "Release Gate Audit",
      kind: "Workflow",
      inputs: [],
      outputs: [{ name: "report", type: "text" }],
      steps: [
        { id: "s1", type: "Retrieve", label: "Load public release facts" },
        { id: "s2", type: "Analyze", label: "Check QA links" },
        { id: "s3", type: "Output", label: "Emit cited summary" }
      ]
    });
    await skillStore.publishSkill(scope, draft.skillId, draft.version);

    // 1. Track A emergency stop halts skill execution on the shared installation ledger
    const statusBefore = await runs.safetyStatus();
    await runs.emergencyStop(statusBefore.stopEpoch);

    const stoppedRun = await skillStore.runSkillGuarded(scope, {
      skillId: draft.skillId,
      rootTaskId: "root-stop-1",
      runId: "run-stop-1",
      maxStepCost: 10,
      actualStepCost: 5,
      authorized: true,
      approvalValid: true
    });
    expect(stoppedRun.status).toBe("stopped");
    expect(stoppedRun.executedStepIds).toEqual([]);

    // 2. Track A resume allows execution within shared budget limits
    const statusStopped = await runs.safetyStatus();
    await runs.resume(statusStopped.stopEpoch);

    const okRun = await skillStore.runSkillGuarded(scope, {
      skillId: draft.skillId,
      rootTaskId: "root-ok-1",
      runId: "run-ok-1",
      maxStepCost: 10,
      actualStepCost: 5,
      budgetLimits: [
        { scope: "installation", period: "day", cost: 100, calls: 10 },
        { scope: "root:root-ok-1", period: "lifetime", cost: 100, calls: 10 }
      ],
      authorized: true,
      approvalValid: true
    });
    expect(okRun.status).toBe("completed");
    expect(okRun.executedStepIds).toEqual(["s1", "s2", "s3"]);

    // 3. Duplicate runId is rejected without appending steps
    const dupRun = await skillStore.runSkillGuarded(scope, {
      skillId: draft.skillId,
      rootTaskId: "root-ok-1",
      runId: "run-ok-1",
      maxStepCost: 10,
      actualStepCost: 5,
      authorized: true,
      approvalValid: true
    });
    expect(dupRun.status).toBe("blocked");
    expect(dupRun.executedStepIds).toEqual([]);

    // 4. Denied authority fails closed without executing steps
    const deniedRun = await skillStore.runSkillGuarded(scope, {
      skillId: draft.skillId,
      rootTaskId: "root-denied-1",
      runId: "run-denied-1",
      maxStepCost: 10,
      actualStepCost: 5,
      authorized: false,
      approvalValid: true
    });
    expect(deniedRun.status).toBe("blocked");
    expect(deniedRun.executedStepIds).toEqual([]);

    // 5. Budget cap exhaustion blocks execution cleanly
    const budgetBlocked = await skillStore.runSkillGuarded(scope, {
      skillId: draft.skillId,
      rootTaskId: "root-budget-1",
      runId: "run-budget-1",
      maxStepCost: 200,
      actualStepCost: 150,
      budgetLimits: [
        { scope: "installation", period: "day", cost: 50, calls: 10 },
        { scope: "root:root-budget-1", period: "lifetime", cost: 50, calls: 10 }
      ],
      authorized: true,
      approvalValid: true
    });
    expect(budgetBlocked.status).toBe("budget_held");
    expect(budgetBlocked.executedStepIds).toEqual([]);
  });

  test("Knowledge excludes restricted comments, flags stale citations, purges Pinned chunks + DerivedLedger on revoke, and hides denied sources", async () => {
    const revisions = createSqliteRevisions();
    let now = Date.parse("2026-12-19T02:35:00.000Z");
    const km = new StudioKnowledgeMemoryStore(revisions, { nowMs: () => now });
    const personalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };

    // Connect Jira issue with public Korean/English comments AND restricted comments
    const connected = await km.connectJiraIssueEvidence(personalScope, {
      projectId: "10001",
      issueKey: "PAY-42",
      summary: "Payment release gate",
      description: "Verify billing migration before Friday.",
      revision: "rev-1",
      referenceMode: "Pinned",
      comments: [
        { commentId: "c-pub", body: "금요일 오전에 QA 확인 완료했습니다.", visibility: "public" },
        { commentId: "c-sec-1", body: "Confidential admin-only salary note", visibility: "restricted" },
        {
          commentId: "c-sec-2",
          body: "Role-restricted legal hold",
          visibility: { type: "role", value: "Administrators" }
        }
      ]
    });
    expect(connected.excludedRestrictedCommentIds).toEqual(["c-sec-1", "c-sec-2"]);

    // Search returns public Korean quote and NEVER restricted comments
    const search = await km.searchKnowledge(personalScope, {
      keywords: ["QA", "금요일"],
      hasSourceAccess: () => true
    });
    expect(search.chunks.some((c) => c.quote.includes("금요일 오전에 QA 확인 완료했습니다."))).toBe(true);
    expect(JSON.stringify(search)).not.toContain("Confidential admin-only");
    expect(JSON.stringify(search)).not.toContain("legal hold");

    const issueSourceId = connected.sources.find((s) => s.sourceType === "jira_issue")!.sourceId;
    const commentSourceId = connected.sources.find((s) => s.sourceType === "jira_comment")!.sourceId;

    // Valid citation at rev-1
    const validCheck = await km.verifyCitations(
      personalScope,
      [{ sourceId: commentSourceId, citedRevision: "rev-1" }],
      { hasSourceAccess: () => true }
    );
    expect(validCheck.validCount).toBe(1);
    expect(validCheck.staleCount).toBe(0);
    expect(validCheck.items[0]?.status).toBe("valid");
    expect(validCheck.items[0]?.quote).toContain("금요일 오전에 QA 확인 완료했습니다.");

    // Source updates to rev-2 -> rev-1 citation is now flagged stale!
    now += 60_000;
    await km.connectJiraIssueEvidence(personalScope, {
      projectId: "10001",
      issueKey: "PAY-42",
      summary: "Payment release gate (updated)",
      description: "Updated billing checklist.",
      revision: "rev-2",
      referenceMode: "Pinned",
      comments: [{ commentId: "c-pub", body: "QA 재검토 완료 — v2", visibility: "public" }]
    });

    const staleCheck = await km.verifyCitations(
      personalScope,
      [{ sourceId: commentSourceId, citedRevision: "rev-1" }],
      { hasSourceAccess: () => true }
    );
    expect(staleCheck.staleCount).toBe(1);
    expect(staleCheck.items[0]?.status).toBe("stale");
    expect(staleCheck.items[0]?.citedRevision).toBe("rev-1");
    expect(staleCheck.items[0]?.currentRevision).toBe("rev-2");

    // Denied access hides sources, search chunks, and scrubs citation quote completely
    const deniedList = await km.listAccessibleSources(personalScope, () => false);
    expect(deniedList).toEqual([]);
    const deniedSearch = await km.searchKnowledge(personalScope, {
      keywords: ["QA"],
      hasSourceAccess: () => false
    });
    expect(deniedSearch.chunks).toEqual([]);
    const deniedCitation = await km.verifyCitations(
      personalScope,
      [{ sourceId: commentSourceId, citedRevision: "rev-2" }],
      { hasSourceAccess: () => false }
    );
    expect(deniedCitation.deniedCount).toBe(1);
    expect(deniedCitation.items[0]?.status).toBe("denied");
    expect(deniedCitation.items[0]?.quote).toBeNull();

    // Revoking source access purges Pinned chunks AND invalidates Track B DerivedLedger (WorkspaceStore)
    const wsScope = { installationId: "inst-r3", area: "personal" as const, ownerId: "acc-mina" };
    const wsStore = new WorkspaceStore(revisions, wsScope);
    await wsStore.put(wsScope, {
      id: "derived-pay-42",
      kind: "search",
      consumer: { teamId: "team-personal-1", agentId: "agent-pm" },
      inputs: [{ taskId: "task-pay-42", accessVersion: 1 }],
      value: { count: 1 }
    });

    const revoked = await km.revokeSourceAccess(personalScope, issueSourceId, wsStore, "task-pay-42");
    expect(revoked.revokedSourceIds).toContain(commentSourceId);
    expect(revoked.invalidatedDerivedCount).toBe(1);

    const revokedCitation = await km.verifyCitations(
      personalScope,
      [{ sourceId: commentSourceId, citedRevision: "rev-2" }],
      { hasSourceAccess: () => true }
    );
    expect(revokedCitation.revokedCount).toBe(1);
    expect(revokedCitation.items[0]?.status).toBe("revoked");
    expect(revokedCitation.items[0]?.quote).toBeNull();
  });

  test("Memory enforces opt-in, agent_common identifier stripping, personal/shared isolation, permanent delete, and withoutMemory rerun", async () => {
    const revisions = createSqliteRevisions();
    const now = Date.parse("2026-12-19T02:40:00.000Z");
    const km = new StudioKnowledgeMemoryStore(revisions, { nowMs: () => now });
    const personalScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "personal",
      ownerAccountId: "acc-mina"
    };
    const sharedScope: LibraryScope = {
      installationId: "inst-r3",
      scopeType: "shared",
      projectId: "10001"
    };

    // Unapproved proposal is never returned in active long-term memory
    const prop1 = await km.proposeDirectMemory(personalScope, {
      agentId: "agent-pm",
      text: "Lead release summaries with 3 crisp evidence bullets"
    });
    expect(await km.queryLongTermMemory(personalScope, { agentId: "agent-pm" })).toEqual([]);

    // agent_common rejects Jira issue keys / emails / account IDs
    const dirtyProp = await km.proposeDirectMemory(personalScope, {
      agentId: "agent-pm",
      text: "Always escalate PAY-42 to alice@example.com"
    });
    await expect(
      km.decideMemory(personalScope, dirtyProp.proposalId, {
        decision: "approve",
        memoryScope: "agent_common"
      })
    ).rejects.toThrow(/identifier|agent_common|COMMON_MEMORY/i);

    // Approve clean memory -> returned normally, excluded when withoutMemory=true
    const saved = await km.decideMemory(personalScope, prop1.proposalId, {
      decision: "approve",
      memoryScope: "agent_common"
    });
    expect(saved).not.toBeNull();
    expect(await km.queryLongTermMemory(personalScope, { agentId: "agent-pm" })).toHaveLength(1);
    expect(
      await km.queryLongTermMemory(personalScope, { agentId: "agent-pm", withoutMemory: true })
    ).toEqual([]);

    // Personal -> Shared memory transfer is blocked
    await expect(
      km.attemptCrossBoundaryTransfer(personalScope, sharedScope, saved!.memoryId)
    ).rejects.toThrow();

    // Permanent delete purges entry so it can never be queried again
    await km.deleteMemory(personalScope, saved!.memoryId);
    expect(await km.queryLongTermMemory(personalScope, { agentId: "agent-pm" })).toEqual([]);
  });

  test("Track B task feed & ProjectReviewService power Insights, Coach, and both Overview scopes while stripping inaccessible summaries and counts", async () => {
    const revisions = createSqliteRevisions();
    const now = Date.parse("2026-12-19T02:45:00.000Z");
    const nowIso = new Date(now).toISOString();

    // 1. Set up Track B ProjectRuntime + ProjectReviewService with 2 issues (PAY-42 accessible, PAY-99 denied)
    const issues = new Map<string, IssueFacts>([
      [
        "PAY-42",
        {
          installationId: "inst-r3",
          projectId: "10001",
          issueId: "PAY-42",
          issueKey: "PAY-42",
          status: { name: "In Review", category: "indeterminate" },
          complete: true,
          sourceVersion: 1,
          sources: [
            {
              id: "C1",
              issueId: "PAY-42",
              kind: "comment",
              revision: "r1",
              authorId: "acc-mina",
              createdAt: nowIso,
              visibility: "public",
              blocks: [{ kind: "text", text: "@acc-qa please approve QA sign-off for PAY-42" }],
              mentions: ["acc-qa"],
              references: []
            }
          ]
        }
      ],
      [
        "PAY-99",
        {
          installationId: "inst-r3",
          projectId: "10001",
          issueId: "PAY-99",
          issueKey: "PAY-99",
          status: { name: "Blocked", category: "indeterminate" },
          complete: true,
          sourceVersion: 1,
          sources: [
            {
              id: "C2",
              issueId: "PAY-99",
              kind: "comment",
              revision: "r1",
              authorId: "acc-exec",
              createdAt: nowIso,
              visibility: "public",
              blocks: [{ kind: "text", text: "Secret executive M&A approval needed for PAY-99" }],
              mentions: [],
              references: []
            }
          ]
        }
      ]
    ]);
    const jira: ProjectJiraPort = {
      listIssues: async () => ({
        issues: [...issues.values()].map((f) => ({
          issueId: f.issueId,
          issueKey: f.issueKey,
          projectId: f.projectId,
          statusCategory: f.status.category,
          updatedAt: nowIso,
          labels: []
        })),
        next: null
      }),
      getIssue: async (issueId) => {
        const facts = issues.get(issueId);
        return facts ? { kind: "facts", facts, labels: [] } : { kind: "unavailable" };
      }
    };
    const interpreter: Interpreter = {
      role: "project-request-interpreter",
      modelVersion: "fake-v1",
      interpret: async ({ issueKey, sources }) => {
        const src = sources[0];
        if (!src) return { candidates: [], claims: [] };
        return {
          candidates: [
            {
              sourceId: src.id,
              revision: src.revision,
              unit: 0,
              quote: issueKey === "PAY-42" ? "please approve QA sign-off" : "Secret executive M&A approval",
              kind: "approval",
              assignment: issueKey === "PAY-42" ? "single" : "unknown",
              responderIds: issueKey === "PAY-42" ? ["acc-qa"] : [],
              deliverable: issueKey === "PAY-42" ? "QA sign-off" : "Secret executive M&A risk"
            }
          ],
          claims: []
        };
      }
    };
    const runtime = new ProjectRuntime({
      installationId: "inst-r3",
      projectId: "10001",
      jira,
      store: new MemoryResultStore(),
      interpreter,
      budget: {
        reserve: () => ({ ok: true, reservationId: "res-r3" }),
        settle: () => {},
        release: () => {}
      },
      policy: { version: "policy-r3" },
      clock: () => nowIso
    });
    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();

    const reviewService = new ProjectReviewService({
      runtime,
      clock: () => nowIso,
      reviewers: ["acc-qa"],
      access: {
        canReadIssue: async (_actor, issueId) => issueId === "PAY-42",
        isProjectAdmin: async (actor) => actor === "acc-mina"
      }
    });

    // 2. Wire TrackCPersistentHost with Track B studioFeedPorts + reviewService
    const host = new TrackCPersistentHost(revisions, {
      nowMs: () => now,
      ports: {
        ...studioFeedPorts(revisions, minaCtx),
        isProjectMember: async () => true,
        reviewService
      }
    });

    const personal = (await host.resolveCaller(minaCtx, "personal"))!;
    const shared = (await host.resolveCaller(minaCtx, "shared", "10001"))!;
    if (personal.scope.scopeType !== "personal" || shared.scope.scopeType !== "shared") {
      throw new Error("Expected personal and shared scopes");
    }

    // Deploy personal team & share a Track B personal task with private notes
    const teamDraft = await host.saveDefinition(personal.scope, {
      kind: "team",
      roleOrTemplateId: "TEAM-02",
      name: "Mina Personal Team",
      goal: "Track my release tasks"
    });
    const teamPub = await host.publishDefinition(personal.scope, teamDraft.definitionId, teamDraft.version);
    const dep = await host.deployments.deploy(personal.actor, personal.scope, teamPub as TeamDefinition, {
      overrides: { projectIds: [] }
    });

    const directory = studioTeamDirectory(revisions, personal.actor);
    const wsDeps: WorkspaceHostDeps = {
      revisions,
      directory,
      clock: { now: () => new Date(now).toISOString() },
      runs: { async stopTask() {} },
      jira: () => ({ async workItems() { return { items: [], complete: true }; }, async canRead() { return false; } }),
      requests: { async requestsFor() { return []; } }
    };
    const wsCaller = { ...personal.actor, cloudId: minaCtx.cloudId, moduleKey: "docket-global" };
    const created = (await workspaceHost(wsDeps, wsCaller, {
      action: "create",
      idempotencyKey: "r3-task-1",
      input: { title: "Prepare Friday billing dry-run", notes: "PRIVATE_SALARY_NOTE_DO_NOT_LEAK" }
    })) as { ok: true; data: { id: string; version: number } };
    const sharedTask = (await workspaceHost(wsDeps, wsCaller, {
      action: "setAccess",
      expectedVersion: created.data.version,
      idempotencyKey: "r3-task-2",
      input: { taskId: created.data.id, mode: "teams", teamIds: [dep.assignmentId] }
    })) as { ok: true; data: { id: string; version: number } };

    // Personal Overview sees 1 task, NEVER private notes
    const personalOv = await host.getLiveOverview(personal.actor, personal.scope);
    expect(personalOv.viewKind).toBe("personal_workspace");
    expect(personalOv.widgets.find((w) => w.id === "my_day")?.count).toBe(1);
    expect(JSON.stringify(personalOv)).not.toContain("PRIVATE_SALARY_NOTE_DO_NOT_LEAK");

    // Opt-in Insights + Coach see 1 task, NEVER private notes
    await host.workspaceData.setConsent(personal.scope, true);
    const coachData = await host.getInsightsAndCoach(personal.actor, personal.scope);
    expect(coachData.insights.status).toBe("ok");
    expect(coachData.insights.metrics?.currentPeriod.createdCount).toBe(1);
    expect(JSON.stringify(coachData)).not.toContain("PRIVATE_SALARY_NOTE_DO_NOT_LEAK");

    // Project Shared Overview NEVER includes personal tasks OR inaccessible PAY-99 risks/reports!
    const projectOv = await host.workspaceData.buildLiveProjectOverview(
      shared.scope,
      shared.actor.accountId,
      {
        density: "Comfortable",
        widgetOrder: DEFAULT_PERSONAL_WIDGET_ORDER,
        hiddenWidgetIds: []
      },
      reviewService
    );
    expect(projectOv.viewKind).toBe("project_ai_team");
    const projectJson = JSON.stringify(projectOv);
    expect(projectJson).not.toContain("Prepare Friday billing dry-run");
    expect(projectJson).not.toContain("PRIVATE_SALARY_NOTE_DO_NOT_LEAK");
    expect(projectJson).not.toContain("PAY-99");
    expect(projectJson).not.toContain("Secret executive M&A risk");

    // Deleting the personal task removes it immediately from Personal Overview & Insights
    const deleted = await workspaceHost(wsDeps, wsCaller, {
      action: "command",
      taskId: created.data.id,
      expectedVersion: sharedTask.data.version,
      idempotencyKey: "r3-task-3",
      command: { type: "delete" }
    });
    expect(deleted).toMatchObject({ ok: true });
    const personalOvAfterDelete = await host.getLiveOverview(personal.actor, personal.scope);
    expect(personalOvAfterDelete.widgets.find((w) => w.id === "my_day")?.count).toBe(0);
    const coachAfterDelete = await host.getInsightsAndCoach(personal.actor, personal.scope);
    expect(coachAfterDelete.insights.metrics?.currentPeriod.createdCount).toBe(0);
  });
});
