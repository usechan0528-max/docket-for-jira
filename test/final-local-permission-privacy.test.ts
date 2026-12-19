import { describe, expect, it } from "vitest";
import { authorize, parseIdentity, visiblePage, type AccessContext, type Resource } from "../src/domain/access";
import { MemoryManager } from "../src/domain/memory/memory";
import { advanceRun, initialLedger, type Gate, type Job } from "../src/domain/runs";
import { decideAiAccess, aiTaskView, isNarrowing, teamMayUse } from "../src/domain/workspace/access";
import type { PersonalTask, TeamInfo } from "../src/domain/workspace/types";
import { ProjectRuntime } from "../src/forge/project/runtime";
import { ProjectReviewService } from "../src/forge/project/surfaces";
import { MemoryResultStore } from "../src/forge/project/memory-store";
import { modelSources, shareableSources } from "../src/domain/requests/sources";
import type { AssessedRequest, IssueFacts, RequestPolicy, SourceRecord, BudgetPort, Interpreter } from "../src/domain/requests/types";
import type { ProjectJiraPort } from "../src/forge/project/types";
import { waitingOn } from "../src/domain/requests/views";

const BASE_TIME = "2026-12-17T01:00:00.000Z";
const NOW_MS = Date.parse(BASE_TIME);

const subject = (accountId: string, opts: { cloudId?: string; installationId?: string; deploymentId?: string } = {}) => {
  const cloudId = opts.cloudId ?? "cloud-1";
  const installationId = opts.installationId ?? "inst-1";
  const parsed = parseIdentity({
    accountId,
    cloudId,
    installContext: `ari:cloud:jira::site/${cloudId}`,
    installation: { ari: { installationId } }
  });
  if (!parsed) throw new Error("Failed to construct synthetic identity");
  return opts.deploymentId ? { ...parsed, deploymentId: opts.deploymentId } : parsed;
};

const makeResource = (id: string, overrides: Partial<Resource> = {}): Resource => ({
  id,
  teamId: "team-shared-pay",
  scope: "shared",
  installationId: "inst-1",
  cloudId: "cloud-1",
  projectId: "proj-pay",
  accessVersion: 1,
  fields: ["summary", "status"],
  sources: [`src:${id}`],
  ...overrides
});

const sharedGrants = (readableSources: string[], overrides: Partial<AccessContext> = {}): AccessContext => ({
  projectId: "proj-pay",
  projectMember: true,
  projectAdmin: false,
  allowedActions: ["read"],
  readableSources,
  deployments: [{ deploymentId: "dep-shared-1", teamId: "team-shared-pay", scope: "shared", active: true }],
  ...overrides
});

function createSyntheticProjectHarness(issueIds: string[]) {
  const readable = new Map<string, Set<string>>();
  for (const viewer of ["m", "a", "j"]) {
    readable.set(viewer, new Set(issueIds));
  }
  const factsById = new Map<string, IssueFacts>();
  const labelsById = new Map<string, string[]>();
  const modelInputsSeen: string[] = [];

  for (const [idx, issueId] of issueIds.entries()) {
    const key = `PAY-${100 + idx}`;
    labelsById.set(issueId, []);
    factsById.set(issueId, {
      installationId: "inst-1",
      projectId: "proj-pay",
      issueId,
      issueKey: key,
      status: { name: "In Progress", category: "indeterminate" },
      complete: true,
      sourceVersion: 1,
      sources: [
        {
          id: `${issueId}-c1`,
          issueId,
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: "2026-12-17T00:00:00.000Z",
          visibility: "public",
          blocks: [{ kind: "text", text: "Alex, please share QA result." }],
          mentions: ["a"],
          references: []
        }
      ]
    });
  }

  const jira: ProjectJiraPort = {
    async listIssues() {
      return {
        issues: [...factsById.values()].map(f => ({
          issueId: f.issueId,
          issueKey: f.issueKey,
          projectId: f.projectId,
          statusCategory: f.status.category,
          updatedAt: BASE_TIME,
          labels: labelsById.get(f.issueId) ?? []
        })),
        next: null
      };
    },
    async getIssue(issueId) {
      const facts = factsById.get(issueId);
      if (!facts) return { kind: "unavailable" };
      return { kind: "facts", facts: structuredClone(facts), labels: labelsById.get(issueId) ?? [] };
    }
  };

  const interpreter: Interpreter = {
    role: "project-review",
    modelVersion: "fake-v1",
    async interpret(input) {
      modelInputsSeen.push(JSON.stringify(input.sources));
      return {
        candidates: input.sources.map(s => ({
          sourceId: s.id,
          revision: s.revision,
          unit: 0,
          quote: s.text,
          kind: "answer" as const,
          assignment: "single" as const,
          responderIds: s.mentions.length ? [...s.mentions] : ["a"],
          deliverable: "QA result"
        })),
        claims: []
      };
    }
  };

  let seq = 0;
  const budget: BudgetPort = {
    reserve() { return { ok: true, reservationId: `res-${++seq}` }; },
    settle() { return; },
    release() { return; }
  };

  const policy: RequestPolicy = {
    version: "v1"
  };

  const store = new MemoryResultStore();
  const runtime = new ProjectRuntime({
    installationId: "inst-1",
    projectId: "proj-pay",
    jira,
    store,
    interpreter,
    budget,
    policy,
    clock: () => BASE_TIME
  });
  runtime.enable();

  const access = {
    async canReadIssue(viewerId: string, issueId: string) {
      return readable.get(viewerId)?.has(issueId) ?? false;
    },
    async isProjectAdmin(viewerId: string) {
      return viewerId === "m";
    }
  };

  const service = new ProjectReviewService({
    runtime,
    access,
    clock: () => BASE_TIME,
    reviewers: ["a"]
  });

  return { readable, factsById, modelInputsSeen, runtime, service, store };
}

describe("final-local priority 1: permission and privacy regression", () => {
  it("counts 29 visible issues (never 30) when 1 of 30 issues is revoked in pagination and derived views", async () => {
    const issueIds = Array.from({ length: 30 }, (_, i) => `issue-${i + 1}`);
    const resources = issueIds.map(id => makeResource(id));
    const allSources = issueIds.map(id => `src:${id}`);
    const viewer = subject("a");

    const before = visiblePage(viewer, resources, sharedGrants(allSources), {
      scopeRef: "team-shared-pay",
      cursor: 0,
      limit: 25
    });
    expect(before.total).toBe(30);
    expect(before.items).toHaveLength(25);
    expect(before.nextCursor).toBe(25);

    // Revoke access to issue-30
    const afterSources = allSources.filter(s => s !== "src:issue-30");
    const page1 = visiblePage(viewer, resources, sharedGrants(afterSources), {
      scopeRef: "team-shared-pay",
      cursor: 0,
      limit: 25
    });
    const page2 = visiblePage(viewer, resources, sharedGrants(afterSources), {
      scopeRef: "team-shared-pay",
      cursor: page1.nextCursor ?? 0,
      limit: 25
    });

    expect(page1.total).toBe(29);
    expect(page2.total).toBe(29);
    expect(page1.items.length + page2.items.length).toBe(29);
    expect(page2.nextCursor).toBeNull();
    expect([...page1.items, ...page2.items].some(item => item.id === "issue-30")).toBe(false);

    // Verify ProjectReviewService excludes the revoked issue from derived visible sets, activity, and completionCheck
    const harness = createSyntheticProjectHarness(issueIds);
    await harness.runtime.reconcile();
    await harness.runtime.runPending({ max: 50 });

    const beforeVisible = await harness.service.visibleIssueIds("a");
    expect(beforeVisible.size).toBe(30);

    harness.readable.get("a")!.delete("issue-30");

    const afterVisible = await harness.service.visibleIssueIds("a");
    expect(afterVisible.size).toBe(29);
    expect(afterVisible.has("issue-30")).toBe(false);

    const revokedDetail = await harness.service.completionCheck("a", "issue-30");
    expect(revokedDetail).toEqual({ ok: false, code: "NOT_AVAILABLE" });

    const allActivityRows: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await harness.service.activity("a", { cursor });
      allActivityRows.push(...page.items.map(r => r.issueId));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(allActivityRows.includes("issue-30")).toBe(false);
  });

  it("excludes restricted and app-authored comments from shared model inputs", () => {
    const restrictedSecret = "RESTRICTED-CANARY-TOKEN-9941";
    const sources: SourceRecord[] = [
      {
        id: "c-public",
        issueId: "issue-1",
        kind: "comment",
        revision: "1",
        authorId: "m",
        createdAt: "2026-12-17T00:00:00.000Z",
        visibility: "public",
        blocks: [{ kind: "text", text: "Alex, please confirm QA." }],
        mentions: ["a"],
        references: []
      },
      {
        id: "c-restricted",
        issueId: "issue-1",
        kind: "comment",
        revision: "1",
        authorId: "m",
        createdAt: "2026-12-17T00:01:00.000Z",
        visibility: "restricted",
        blocks: [{ kind: "text", text: `Jin, approve release. ${restrictedSecret}` }],
        mentions: ["j"],
        references: []
      },
      {
        id: "c-app",
        issueId: "issue-1",
        kind: "comment",
        revision: "1",
        authorId: "app",
        createdAt: "2026-12-17T00:03:00.000Z",
        visibility: "public",
        appAuthored: { dispatchId: "disp-1" },
        blocks: [{ kind: "text", text: "Reminder posted by app." }],
        mentions: [],
        references: []
      }
    ];
    const facts: IssueFacts = {
      installationId: "inst-1",
      projectId: "proj-pay",
      issueId: "issue-1",
      issueKey: "PAY-142",
      status: { name: "In Progress", category: "indeterminate" },
      complete: true,
      sourceVersion: 1,
      sources
    };

    const shared = shareableSources(facts);
    const forModel = modelSources(shared);
    expect(shared.map(s => s.id)).toEqual(["c-public", "c-app"]);
    expect(forModel.map(s => s.id)).toEqual(["c-public"]);
    expect(JSON.stringify(forModel)).not.toContain(restrictedSecret);
  });

  it("invalidates cached detail links and decisions when issue access is revoked", async () => {
    const harness = createSyntheticProjectHarness(["issue-1", "issue-2"]);
    await harness.runtime.reconcile();
    await harness.runtime.runPending({ max: 10 });

    const firstPage = await harness.service.activity("a");
    const detailRow = firstPage.items.find(r => r.issueId === "issue-1");
    expect(detailRow).toBeDefined();

    const before = await harness.service.activityDetail("a", detailRow!.id);
    expect(before.ok).toBe(true);

    // Revoke access to issue-1
    harness.readable.get("a")!.delete("issue-1");

    const after = await harness.service.activityDetail("a", detailRow!.id);
    expect(after).toEqual({ ok: false, code: "NOT_AVAILABLE" });
    expect(await harness.service.completionCheck("a", "issue-1")).toEqual({ ok: false, code: "NOT_AVAILABLE" });
    expect(await harness.service.decisions("a", detailRow!.requestId)).toEqual([]);
  });

  it("blocks cross-account, cross-project, cross-cloud, and cross-installation switching", () => {
    const resource = makeResource("res-1", {
      installationId: "inst-1",
      cloudId: "cloud-1",
      projectId: "proj-pay"
    });
    const grants = sharedGrants(["src:res-1"]);

    expect(authorize(subject("a"), "read", resource, grants)).toBe(true);
    expect(authorize(subject("a", { cloudId: "cloud-2" }), "read", resource, grants)).toBe(false);
    expect(authorize(subject("a", { installationId: "inst-2" }), "read", resource, grants)).toBe(false);
    expect(authorize(subject("a"), "read", resource, { ...grants, projectId: "proj-other" })).toBe(false);
    expect(authorize(subject("a"), "read", resource, { ...grants, projectMember: false })).toBe(false);
    expect(authorize(subject("a"), "manage", resource, { ...grants, projectAdmin: false })).toBe(false);
  });

  it("enforces personal vs shared team isolation and forbids cross-scope delegation", () => {
    const personalRes = makeResource("pt-1", {
      teamId: "team-personal-m",
      scope: "personal",
      ownerId: "m",
      projectId: undefined,
      sources: ["src:pt-1"]
    });
    const crossDelegationContext: AccessContext = {
      projectId: undefined,
      projectMember: false,
      projectAdmin: false,
      allowedActions: ["read", "delegate"],
      readableSources: ["src:pt-1"],
      deployments: [
        { deploymentId: "dep-personal", teamId: "team-personal-m", scope: "personal", active: true },
        { deploymentId: "dep-shared", teamId: "team-shared-pay", scope: "shared", active: true }
      ],
      targetDeploymentId: "dep-shared",
      consent: { resourceId: "pt-1", accessVersion: 1, deployments: ["dep-personal"], fields: ["summary", "status"] }
    };

    expect(authorize(subject("m", { deploymentId: "dep-personal" }), "delegate", personalRes, crossDelegationContext)).toBe(false);
    expect(authorize(subject("a"), "read", personalRes, crossDelegationContext)).toBe(false);
  });

  it("blocks AI access on personal tasks with mode=none, late-joining members, and stale accessVersion grants", () => {
    const team: TeamInfo = {
      teamId: "team-personal-m",
      scope: "personal",
      ownerId: "m",
      installationId: "inst-1",
      active: true,
      members: [
        { agentId: "agent-old", role: "leader", joinedAt: "2026-12-01T00:00:00.000Z" },
        { agentId: "agent-new", role: "member", joinedAt: "2026-12-18T00:00:00.000Z" }
      ]
    };

    const blockedTask: Pick<PersonalTask, "ownerId" | "installationId" | "status" | "access"> = {
      ownerId: "m",
      installationId: "inst-1",
      status: "open",
      access: {
        mode: "none",
        teamIds: [],
        agentIds: [],
        grantedAt: {},
        consents: [],
        fields: { notes: false, attachments: false }
      }
    };
    expect(decideAiAccess(blockedTask, { teamId: team.teamId, agentId: "agent-old" }, team)).toEqual({
      allowed: false,
      reason: "no_ai_access"
    });
    expect(teamMayUse(blockedTask, team)).toBe(false);

    const grantedTask: Pick<PersonalTask, "ownerId" | "installationId" | "status" | "access"> = {
      ownerId: "m",
      installationId: "inst-1",
      status: "open",
      access: {
        mode: "default_team",
        teamIds: [team.teamId],
        agentIds: [],
        grantedAt: { [team.teamId]: "2026-12-10T00:00:00.000Z" },
        consents: [],
        fields: { notes: false, attachments: false }
      }
    };
    expect(decideAiAccess(grantedTask, { teamId: team.teamId, agentId: "agent-old" }, team)).toEqual({
      allowed: true,
      reason: "allowed"
    });
    expect(decideAiAccess(grantedTask, { teamId: team.teamId, agentId: "agent-old" }, team, "notes")).toEqual({
      allowed: false,
      reason: "field_protected"
    });
    expect(decideAiAccess(grantedTask, { teamId: team.teamId, agentId: "agent-new" }, team)).toEqual({
      allowed: false,
      reason: "consent_required"
    });

    expect(isNarrowing(
      { ...grantedTask.access, fields: { notes: true, attachments: false } },
      grantedTask.access
    )).toBe(true);
    expect(isNarrowing(grantedTask.access, blockedTask.access)).toBe(true);

    // Role restoration with bumped accessVersion rejects stale cached consent
    const restoredPersonal = makeResource("pt-restore", {
      teamId: "team-personal-m",
      scope: "personal",
      ownerId: "m",
      projectId: undefined,
      accessVersion: 2,
      fields: ["title"],
      sources: ["src:pt-restore"]
    });
    const staleConsent: AccessContext = {
      projectMember: false,
      projectAdmin: false,
      allowedActions: ["read"],
      readableSources: ["src:pt-restore"],
      deployments: [{ deploymentId: "dep-personal", teamId: "team-personal-m", scope: "personal", active: true }],
      consent: { resourceId: "pt-restore", accessVersion: 1, deployments: ["dep-personal"], fields: ["title"] }
    };
    expect(authorize(subject("m", { deploymentId: "dep-personal" }), "read", restoredPersonal, staleConsent)).toBe(false);

    const fullTask: PersonalTask = {
      id: "pt-1",
      ownerId: "m",
      installationId: "inst-1",
      accessVersion: 1,
      title: "Private task",
      description: "Public task summary",
      status: "open",
      priority: "medium",
      startDate: null,
      dueDate: null,
      dueTime: null,
      tags: [],
      checklist: [],
      estimateMinutes: null,
      recurrence: null,
      occurrences: {},
      block: null,
      notes: "PRIVATE-NOTES-SECRET",
      attachments: [{ id: "att-1", name: "secret.pdf", objectKey: "obj/att-1" }],
      reminders: [],
      timeEntries: [],
      timer: null,
      jiraIssueId: null,
      links: { issueIds: [], requestIds: [], candidateIds: [] },
      seq: 0,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
      access: grantedTask.access
    };
    const projected = aiTaskView(fullTask);
    expect(projected.notes).toBeUndefined();
    expect(projected.attachments).toBeUndefined();
    expect(JSON.stringify(projected)).not.toContain("PRIVATE-NOTES-SECRET");
  });

  it("isolates cross-project memory and strips identifiers from agent_common scope", () => {
    const manager = new MemoryManager({ nowMs: () => NOW_MS });
    const payScope = { installationId: "inst-1", scopeType: "shared" as const, projectId: "proj-pay" };
    const authScope = { installationId: "inst-1", scopeType: "shared" as const, projectId: "proj-auth" };

    const propPay = manager.proposeDirectMemory(payScope, {
      agentId: "agent-qa",
      text: "Always require staging link for release verification."
    });
    manager.decideMemory(payScope, propPay.proposalId, {
      decision: "approve",
      memoryScope: "project_only",
      projectId: "proj-pay"
    });

    expect(manager.queryLongTermMemory(payScope, { agentId: "agent-qa", projectId: "proj-pay" })).toHaveLength(1);
    expect(manager.queryLongTermMemory(payScope, { agentId: "agent-qa", projectId: "proj-auth" })).toHaveLength(0);
    expect(manager.queryLongTermMemory(authScope, { agentId: "agent-qa", projectId: "proj-auth" })).toHaveLength(0);

    const dirtyProp = manager.proposeDirectMemory(payScope, {
      agentId: "agent-qa",
      text: "Check PAY-142 with mina@example.com before shipping."
    });
    expect(() => manager.decideMemory(payScope, dirtyProp.proposalId, {
      decision: "approve",
      memoryScope: "agent_common"
    })).toThrow(/cannot contain project IDs/i);
  });

  it("fails closed when access is withdrawn mid-run and prevents committing output", () => {
    const job: Job = {
      rootTaskId: "root-priv-1",
      taskId: "root-priv-1",
      runId: "run-1",
      agentRunId: "ar-1",
      skillRunId: "sr-1",
      teamId: "team-1",
      callId: "call-1",
      action: "analyze",
      target: "agent-1",
      inputVersion: "v1",
      path: ["agent-1"],
      sourceRefs: ["issue-1"],
      deadline: NOW_MS + 60_000,
      stopEpoch: 0,
      kind: "model"
    };
    const baseGate: Gate = {
      userId: "m",
      now: NOW_MS,
      authorized: true,
      approvalValid: true,
      inputVersion: "v1",
      limits: [
        { scope: "installation", period: "day", calls: 10, cost: 10_000 },
        { scope: "root:root-priv-1", period: "lifetime", calls: 10, cost: 10_000 }
      ],
      maxCost: 100
    };

    let ledger = initialLedger();
    ledger = advanceRun(ledger, { type: "enqueue", job }, baseGate);
    ledger = advanceRun(ledger, { type: "start", callId: "call-1" }, baseGate);

    // Cancel fails closed when unauthorized
    expect(() =>
      advanceRun(ledger, { type: "cancel", callId: "call-1" }, { ...baseGate, authorized: false })
    ).toThrow(/NOT_AVAILABLE/);

    // Finishing after access withdrawal marks the job failed without storing output
    const finished = advanceRun(
      ledger,
      {
        type: "finish",
        callId: "call-1",
        cost: 10,
        result: {
          conclusion: "Should not commit",
          uncertainty: "Access withdrawn",
          nextAction: "None",
          sourceIds: ["issue-1"]
        }
      },
      { ...baseGate, authorized: false }
    );
    expect(finished.jobs[0]?.phase).toBe("failed");
    expect(finished.jobs[0]?.result).toBeUndefined();
  });

  it("keeps hidden requests personal in waitingOn without altering team view", () => {
    const req: AssessedRequest = {
      id: "issue-1/C1#2",
      issueId: "issue-1",
      sourceId: "C1",
      unit: 2,
      requesterId: "m",
      responderIds: ["j"],
      assignment: "single",
      kind: "approval",
      deliverable: "Release approval",
      requestedAt: BASE_TIME,
      due: null,
      state: "waiting",
      reasons: ["promised"],
      risks: [],
      replyLinked: true,
      outcome: null,
      fulfilledBy: null,
      promisedDate: "2026-12-18",
      evidence: []
    };

    const minaHidden = waitingOn([req], "m", "others", { now: BASE_TIME, hiddenRequestIds: ["issue-1/C1#2"] });
    const teamView = waitingOn([req], "a", "team", { now: BASE_TIME, hiddenRequestIds: ["issue-1/C1#2"] });
    expect(minaHidden).toHaveLength(0);
    expect(teamView).toHaveLength(1);
    expect(teamView[0]?.accountId).toBe("j");
  });
});
