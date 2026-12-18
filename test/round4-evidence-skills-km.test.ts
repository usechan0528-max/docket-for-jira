import { DatabaseSync } from "node:sqlite";
import { describe, expect, onTestFinished, test } from "vitest";
import { RevisionStore } from "../src/forge/storage.js";
import { RunService } from "../src/forge/worker.js";
import { StudioSkillStore } from "../src/forge/studio-skills.js";
import { StudioKnowledgeMemoryStore } from "../src/forge/studio-knowledge-memory.js";
import { WorkspaceStore } from "../src/forge/workspace-store.js";
import { TrackCPersistentHost } from "../src/forge/track-c-host.js";
import { projectHost, type ProjectHostDeps } from "../src/forge/hosts/project.js";
import { approvalsHost, type ApprovalsHostDeps } from "../src/forge/hosts/approvals.js";
import { personalEvidenceFeed, type EvidenceFeedDeps } from "../src/forge/hosts/evidence-feed.js";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events.js";
import type { Caller } from "../src/forge/hosts/common.js";
import type { LibraryScope } from "../src/domain/library/types.js";
// @ts-expect-error untyped JS fixtures (synthetic data only)
import { at, C1, C2, C3, C4, JIN, MINA, SCRIPT, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";
// @ts-expect-error untyped JS fixtures
import { layer, LIMITS } from "./fixtures/policy-scenario.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";
const OPS = "151";

function setupEvidenceWorld() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });

  const jira = fakeProjectJira(PROJECT);
  jira.add(PAY, { category: "done", sources: [C1, C2, C3] }).add(OPS, { sources: [C4] });
  const clock = fakeClock(at("10:00"));
  const revoked = new Set<string>();
  const brokenProjects = new Set<string>();
  let candidateProjects: string[] = [PROJECT];

  const model = scriptedModel(SCRIPT);
  const reader = {
    listIssues: (p: string, c: string | null) => jira.listIssues(p, c),
    getIssue: (id: string) => jira.getIssue(id)
  };
  const project: ProjectHostDeps = {
    revisions,
    interpreter: model,
    budget: fakeBudget(),
    clock: clock.now,
    jira: () => reader,
    permissions: {
      project: async (account, projectId) => {
        if (brokenProjects.has(projectId)) {
          throw new Error("TRANSIENT_JIRA_ERROR");
        }
        return { browse: true, admin: account === MINA };
      },
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || revoked.has(`${account}:${id}`)) return null;
        return { projectId: issue.projectId, issueKey: id, browse: true };
      }
    }
  };
  const events: ProjectEventDeps = {
    installationId: INSTALL,
    revisions,
    interpreter: model,
    budget: fakeBudget(),
    clock: clock.now,
    backgroundGrant: async () => ({ jira: reader })
  };
  let ids = 0;
  const approvals: ApprovalsHostDeps = {
    revisions,
    access: (caller) => ({ accountId: caller.accountId, current: () => true }),
    ports: {
      clock: { now: () => Date.parse(clock.now()) },
      ids: { next: () => `apr-${++ids}` },
      targets: { currentVersion: async () => "1" },
      permissions: {
        canViewTarget: async () => "granted",
        jiraPermission: async () => "granted",
        isEligibleApprover: async () => true
      },
      policy: {
        load: async () => ({
          policy: {
            layers: [layer("lead", "project", {}, { approvals: { post_comment: { id: "lead", mode: "single", approvers: [JIN] } } })],
            rules: [],
            limits: LIMITS
          },
          usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} }
        })
      }
    } as ApprovalsHostDeps["ports"]
  };

  const callerFor = (accountId: string, projectId?: string): Caller => ({
    installationId: INSTALL,
    accountId,
    cloudId: "cloud-r4",
    moduleKey: projectId ? "docket-project" : "docket-global",
    ...(projectId ? { projectId } : {})
  });
  const feedDeps: EvidenceFeedDeps = {
    project,
    approvals,
    projects: async () => candidateProjects
  };

  const host = new TrackCPersistentHost(revisions, {
    nowMs: () => Date.parse(clock.now()),
    ports: {
      taskSnapshot: async () => ({ tasks: [], samples: [], fingerprint: "tasks-empty" }),
      evidenceSnapshot: async (actor) => {
        const res = await personalEvidenceFeed(feedDeps, callerFor(actor.accountId));
        return res.ok ? res.data : null;
      }
    }
  });

  const enableProject = async () => {
    const view = (await projectHost(project, callerFor(MINA, PROJECT), { action: "settings.view" })) as {
      data: { version: number };
    };
    await projectHost(project, callerFor(MINA, PROJECT), {
      action: "settings.update",
      expectedVersion: view.data.version,
      enabled: true
    });
    await projectEventHandler(events, { type: "reconcile" });
  };

  return {
    revisions,
    host,
    revoked,
    brokenProjects,
    setCandidateProjects: (list: string[]) => {
      candidateProjects = list;
    },
    enableProject
  };
}

describe("Round 4 Track C — B evidence grants (empty vs unavailable vs >50 projects), Skills ledger & Knowledge/Memory", () => {
  test("Overview, Insights and Coach distinguish empty from unavailable, handle partial feeds & >50 projects, and clear derived counts on lost access or consent withdrawal", async () => {
    const world = setupEvidenceWorld();
    const minaScope: LibraryScope = { installationId: INSTALL, scopeType: "personal", ownerAccountId: MINA };
    const minaActor = { installationId: INSTALL, accountId: MINA };

    // 1. Authorized EMPTY feed (0 candidate projects, complete: true) -> count=0 and unavailable is NOT true!
    world.setCandidateProjects([]);
    await world.host.workspaceData.setConsent(minaScope, true);
    const emptyOverview = await world.host.getLiveOverview(minaActor, minaScope);
    const emptyWaiting = emptyOverview.widgets.find((w) => w.id === "waiting_on");
    expect(emptyWaiting?.count).toBe(0);
    expect(emptyWaiting?.unavailable).not.toBe(true);
    const emptyCoach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect(emptyCoach.evidenceSummary).toEqual({ waiting: 0, approvals: 0, risks: 0 });

    // 2. Populated authorized feed from Track B personalEvidenceFeed -> counts visible
    world.setCandidateProjects([PROJECT]);
    await world.enableProject();
    const populatedOverview = await world.host.getLiveOverview(minaActor, minaScope);
    const populatedWaiting = populatedOverview.widgets.find((w) => w.id === "waiting_on");
    expect((populatedWaiting?.count ?? 0) > 0).toBe(true);
    expect(populatedWaiting?.unavailable).not.toBe(true);
    const populatedCoach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect((populatedCoach.evidenceSummary?.waiting ?? 0) > 0).toBe(true);

    // 3. Revoke Mina's access to BOTH issues -> derived counts drop to 0 immediately (no surviving counts!)
    world.revoked.add(`${MINA}:${PAY}`);
    world.revoked.add(`${MINA}:${OPS}`);
    const afterRevokeOverview = await world.host.getLiveOverview(minaActor, minaScope);
    expect(afterRevokeOverview.widgets.find((w) => w.id === "waiting_on")?.count).toBe(0);
    expect(afterRevokeOverview.widgets.find((w) => w.id === "top_risks")?.count).toBe(0);
    const afterRevokeCoach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect(afterRevokeCoach.evidenceSummary).toEqual({ waiting: 0, approvals: 0, risks: 0 });
    world.revoked.clear();

    // 4. Partial feed failure (one project throws) -> unavailable=true, NOT empty!
    world.setCandidateProjects([PROJECT, "99"]);
    world.brokenProjects.add("99");
    const partialOverview = await world.host.getLiveOverview(minaActor, minaScope);
    for (const id of ["waiting_on", "approval_inbox", "top_risks", "work_status"]) {
      expect(partialOverview.widgets.find((w) => w.id === id)).toMatchObject({
        unavailable: true,
        count: 0,
        items: []
      });
    }
    const partialCoach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect(partialCoach.evidenceSummary).toBeNull();
    world.brokenProjects.clear();

    // 5. More than 50 projects (51 projects) -> evidenceFeed returns complete:false -> unavailable=true & null summary!
    world.setCandidateProjects(Array.from({ length: 51 }, (_, i) => String(100 + i)));
    const over50Overview = await world.host.getLiveOverview(minaActor, minaScope);
    for (const id of ["waiting_on", "approval_inbox", "top_risks", "work_status"]) {
      expect(over50Overview.widgets.find((w) => w.id === id)).toMatchObject({
        unavailable: true,
        count: 0,
        items: []
      });
    }
    const over50Coach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect(over50Coach.evidenceSummary).toBeNull();

    // 6. Consent withdrawal hides evidenceSummary, resets Insights to consent_required, and denies exports
    world.setCandidateProjects([PROJECT]);
    await world.host.workspaceData.setConsent(minaScope, false);
    const withdrawnCoach = await world.host.getInsightsAndCoach(minaActor, minaScope);
    expect(withdrawnCoach.consentActive).toBe(false);
    expect(withdrawnCoach.insights.status).toBe("consent_required");
    expect(withdrawnCoach.evidenceSummary).toBeUndefined();
    await expect(world.host.exportCoachReport(minaActor, minaScope, "markdown")).rejects.toThrow();
  });

  test("Skills common ledger stop/resume fencing, Knowledge pinned citation expiry & withdrawal, and Memory removal & rerun without memory", async () => {
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
    const revisions = new RevisionStore({
      read: async (sql, args) => db.prepare(sql).get(...args) as never,
      write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
    });

    let now = Date.parse("2026-12-19T03:00:00.000Z");
    const scope: LibraryScope = { installationId: INSTALL, scopeType: "personal", ownerAccountId: MINA };
    const skills = new StudioSkillStore(revisions, { nowMs: () => now });
    const km = new StudioKnowledgeMemoryStore(revisions, { nowMs: () => now });
    const runs = new RunService(
      revisions,
      INSTALL,
      async () => {},
      async () => null,
      () => now,
      async () => ({ current: () => true })
    );

    // 1. Skills respect common installation ledger stop/resume controls
    const skill = await skills.createSkill(scope, {
      name: "Release Gate Check",
      kind: "Workflow",
      inputs: [],
      outputs: [{ name: "status", type: "text" }],
      steps: [
        { id: "r1", type: "Retrieve", label: "Load public release facts" },
        { id: "r2", type: "Output", label: "Format summary" }
      ]
    });
    await skills.publishSkill(scope, skill.skillId, skill.version);

    const preStop = await runs.safetyStatus();
    await runs.emergencyStop(preStop.stopEpoch);
    const stopped = await skills.runSkillGuarded(scope, {
      skillId: skill.skillId,
      rootTaskId: "root-r4-skill-1",
      runId: "run-r4-stop",
      maxStepCost: 10,
      actualStepCost: 5,
      authorized: true,
      approvalValid: true
    });
    expect(stopped.status).toBe("stopped");
    expect(stopped.executedStepIds).toEqual([]);

    const duringStop = await runs.safetyStatus();
    await runs.resume(duringStop.stopEpoch);
    const resumed = await skills.runSkillGuarded(scope, {
      skillId: skill.skillId,
      rootTaskId: "root-r4-skill-2",
      runId: "run-r4-ok",
      maxStepCost: 10,
      actualStepCost: 5,
      budgetLimits: [
        { scope: "installation", period: "day", cost: 100, calls: 10 },
        { scope: "root:root-r4-skill-2", period: "lifetime", cost: 100, calls: 10 }
      ],
      authorized: true,
      approvalValid: true
    });
    expect(resumed.status).toBe("completed");
    expect(resumed.executedStepIds).toEqual(["r1", "r2"]);

    // 2. Knowledge Pinned citation expiry (rev-1 -> rev-2) and withdrawal invalidates DerivedLedger
    await km.connectDocument(scope, {
      sourceId: "doc-pinned-gate",
      sourceType: "markdown",
      title: "Pinned Release Gate",
      referenceMode: "Pinned",
      revision: "rev-1",
      content: "# Release Gate\nAll billing checks must pass."
    });
    now += 60_000;
    await km.connectDocument(scope, {
      sourceId: "doc-pinned-gate",
      sourceType: "markdown",
      title: "Pinned Release Gate",
      referenceMode: "Pinned",
      revision: "rev-2",
      content: "# Release Gate\nAll billing and rollback checks must pass."
    });
    const staleRes = await km.verifyCitations(
      scope,
      [{ sourceId: "doc-pinned-gate", citedRevision: "rev-1" }],
      { hasSourceAccess: () => true }
    );
    expect(staleRes.staleCount).toBe(1);
    expect(staleRes.items[0]?.status).toBe("stale");

    const wsScope = { installationId: INSTALL, area: "personal" as const, ownerId: MINA };
    const wsStore = new WorkspaceStore(revisions, wsScope);
    await wsStore.put(wsScope, {
      id: "derived-pinned-1",
      kind: "search",
      consumer: { teamId: "team-1", agentId: "agent-pm" },
      inputs: [{ taskId: "task-pinned-1", accessVersion: 1 }],
      value: { hits: 1 }
    });
    const withdrawn = await km.revokeSourceAccess(scope, "doc-pinned-gate", wsStore, "task-pinned-1");
    expect(withdrawn.revokedSourceIds).toEqual(["doc-pinned-gate"]);
    expect(withdrawn.invalidatedDerivedCount).toBe(1);

    const postWithdraw = await km.verifyCitations(
      scope,
      [{ sourceId: "doc-pinned-gate", citedRevision: "rev-2" }],
      { hasSourceAccess: () => true }
    );
    expect(postWithdraw.revokedCount).toBe(1);
    expect(postWithdraw.items[0]?.quote).toBeNull();

    // 3. Memory opt-in, rerun without memory, and permanent removal scrubbing text
    const prop = await km.proposeDirectMemory(scope, {
      agentId: "agent-pm",
      text: "Keep executive release summaries under five bullet points"
    });
    const savedMem = await km.decideMemory(scope, prop.proposalId, {
      decision: "approve",
      memoryScope: "agent_common"
    });
    expect(savedMem).not.toBeNull();
    expect(await km.queryLongTermMemory(scope, { agentId: "agent-pm" })).toHaveLength(1);
    expect(await km.queryLongTermMemory(scope, { agentId: "agent-pm", withoutMemory: true })).toEqual([]);

    await km.deleteMemory(scope, savedMem!.memoryId);
    expect(await km.queryLongTermMemory(scope, { agentId: "agent-pm" })).toEqual([]);
    const auditRec = await km.getMemoryAuditRecord(scope, savedMem!.memoryId);
    expect(auditRec.status).toBe("Deleted");
    expect(auditRec.text).toBeNull();
  });
});
