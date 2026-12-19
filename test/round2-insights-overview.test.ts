import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { RevisionStore, schema, type Database } from "../src/forge/storage.js";
import { ApprovalStore } from "../src/forge/approval-store.js";
import {
  MemoryResultStore,
  ProjectReviewService,
  ProjectRuntime,
  type ProjectJiraPort
} from "../src/forge/project/index.js";
import {
  StudioWorkspaceDataStore,
  personalTasksToWorkSamples
} from "../src/forge/studio-workspace-data.js";
import { computeChangeHash } from "../src/domain/approvals/model.js";
import type { ApprovalRecord } from "../src/domain/approvals/types.js";
import type { PersonalTask } from "../src/domain/workspace/types.js";
import type { TeamDeployment } from "../src/domain/deployments/types.js";
import type { MessengerContext, Room } from "../src/domain/messenger.js";
import type { Interpreter, IssueFacts, RequestPolicy } from "../src/domain/requests/types.js";
import type { PersonalLibraryScope, SharedLibraryScope } from "../src/domain/library/types.js";

const INSTALL_ID = "inst-round2-c";
const MINA = "acc-mina";
const ALEX = "acc-alex";
const JIN = "acc-jin";

const MINA_SCOPE: PersonalLibraryScope = {
  installationId: INSTALL_ID,
  scopeType: "personal",
  ownerAccountId: MINA
};

const ALEX_SCOPE: PersonalLibraryScope = {
  installationId: INSTALL_ID,
  scopeType: "personal",
  ownerAccountId: ALEX
};

const PROJECT_SCOPE: SharedLibraryScope = {
  installationId: INSTALL_ID,
  scopeType: "shared",
  projectId: "proj-pay"
};

function createTestRevisions() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const port: Database = {
    read: async (sql, args) =>
      db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  };
  return { db, revisions: new RevisionStore(port) };
}

function makePersonalTask(overrides: Partial<PersonalTask> & { id: string }): PersonalTask {
  return {
    id: overrides.id,
    installationId: overrides.installationId ?? INSTALL_ID,
    ownerId: overrides.ownerId ?? MINA,
    title: overrides.title ?? `Task ${overrides.id}`,
    description: overrides.description ?? "",
    status: overrides.status ?? "open",
    priority: overrides.priority ?? "medium",
    startDate: overrides.startDate ?? null,
    dueDate: overrides.dueDate ?? "2026-12-20",
    dueTime: overrides.dueTime ?? null,
    estimateMinutes: overrides.estimateMinutes ?? 60,
    tags: overrides.tags ?? [],
    checklist: overrides.checklist ?? [],
    recurrence: overrides.recurrence ?? null,
    occurrences: overrides.occurrences ?? {},
    block: overrides.block ?? null,
    notes: overrides.notes ?? "",
    attachments: overrides.attachments ?? [],
    reminders: overrides.reminders ?? [],
    timeEntries: overrides.timeEntries ?? [],
    timer: overrides.timer ?? null,
    access: overrides.access ?? {
      mode: "default_team",
      teamIds: ["team-personal-1"],
      agentIds: [],
      fields: { notes: false, attachments: false },
      grantedAt: { "team-personal-1": "2026-12-01T00:00:00.000Z" },
      consents: []
    },
    accessVersion: overrides.accessVersion ?? 1,
    jiraIssueId: overrides.jiraIssueId ?? null,
    ...(overrides.jiraIssueKey !== undefined ? { jiraIssueKey: overrides.jiraIssueKey } : {}),
    ...(overrides.jiraConversionId !== undefined ? { jiraConversionId: overrides.jiraConversionId } : {}),
    links: overrides.links ?? { issueIds: [], requestIds: [], candidateIds: [] },
    seq: overrides.seq ?? 1,
    createdAt: overrides.createdAt ?? "2026-12-10T09:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T15:00:00.000Z"
  };
}

function makePendingApprovalRecord(input: {
  id: string;
  issueKey: string;
  nowMs: number;
  requesterId?: string;
  projectId?: string;
}): ApprovalRecord {
  const requesterId = input.requesterId ?? MINA;
  const projectId = input.projectId ?? "proj-pay";
  const action = "post_comment" as const;
  const target = { projectId, issueKey: input.issueKey, sourceVersion: "v1" };
  const before = { body: null };
  const after = { body: `Follow-up comment for ${input.issueKey}` };
  const changeHash = computeChangeHash({
    action,
    target,
    sourceVersion: target.sourceVersion,
    before,
    after
  });

  return {
    installationId: INSTALL_ID,
    id: input.id,
    version: 1,
    revision: 1,
    status: "pending",
    requesterId,
    executor: { kind: "ai", userId: requesterId, agentId: "agent-followup" },
    initiatedBy: "ai",
    action,
    target,
    reason: `Post follow-up on ${input.issueKey}`,
    evidence: [{ sourceId: `${input.issueKey}#c1`, revision: "v1" }],
    visibility: "private",
    before,
    after,
    changeHash,
    risk: "medium",
    costEstimate: 5,
    requirements: [
      { id: "req-1", mode: "single", approvers: [requesterId] }
    ],
    approvals: [],
    policyVersion: "policy-1",
    ttlMs: 3_600_000,
    createdAt: input.nowMs,
    expiresAt: input.nowMs + 3_600_000,
    links: { taskId: null, conversationId: null },
    createKey: `${requesterId}|${input.id}`,
    createSignature: `sig-${input.id}`,
    claim: null,
    history: [
      { at: input.nowMs, actorId: requesterId, kind: "created", revision: 1 }
    ]
  };
}

function makeTeamDeployment(overrides: Partial<TeamDeployment> & { deploymentId: string }): TeamDeployment {
  return {
    deploymentId: overrides.deploymentId,
    teamDefinitionId: overrides.teamDefinitionId ?? "team-def-1",
    definitionVersion: overrides.definitionVersion ?? 1,
    deploymentVersion: overrides.deploymentVersion ?? 1,
    scope: overrides.scope ?? MINA_SCOPE,
    status: overrides.status ?? "Active",
    name: overrides.name ?? "Mina Personal Delivery Team",
    leaderMode: overrides.leaderMode ?? "user_leader",
    leaderAgentId: overrides.leaderAgentId ?? null,
    leaderPreset: overrides.leaderPreset ?? "Coordinator",
    members: overrides.members ?? [
      { agentId: "agent-pm", roleId: "PM", groups: [] }
    ],
    groups: overrides.groups ?? [],
    aiMemberCount: overrides.aiMemberCount ?? 1,
    connectedProjectIds: overrides.connectedProjectIds ?? ["proj-pay"],
    filters: overrides.filters ?? {},
    agentOverrides: overrides.agentOverrides ?? {},
    deployedAt: overrides.deployedAt ?? "2026-12-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-01T00:00:00.000Z"
  };
}

async function createLiveProjectReviewService() {
  const nowIso = "2026-12-18T10:00:00.000Z";
  const issues = new Map<string, IssueFacts>([
    [
      "PAY-101",
      {
        installationId: INSTALL_ID,
        projectId: "proj-pay",
        issueId: "PAY-101",
        issueKey: "PAY-101",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [
          {
            id: "C1",
            issueId: "PAY-101",
            kind: "comment",
            revision: "r1",
            authorId: MINA,
            createdAt: "2026-12-18T08:00:00.000Z",
            visibility: "public",
            blocks: [{ kind: "text", text: "@jin please approve release gate for PAY-101" }],
            mentions: [JIN],
            references: []
          }
        ]
      }
    ],
    [
      "PAY-202",
      {
        installationId: INSTALL_ID,
        projectId: "proj-pay",
        issueId: "PAY-202",
        issueKey: "PAY-202",
        status: { name: "Done", category: "done" },
        complete: true,
        sourceVersion: 1,
        sources: [
          {
            id: "C2",
            issueId: "PAY-202",
            kind: "comment",
            revision: "r1",
            authorId: ALEX,
            createdAt: "2026-12-18T09:00:00.000Z",
            visibility: "public",
            blocks: [{ kind: "text", text: "Can someone from QA verify PAY-202?" }],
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
      const source = sources[0];
      if (!source) {
        return { candidates: [], claims: [] };
      }
      if (issueKey === "PAY-101") {
        return {
          candidates: [
            {
              sourceId: source.id,
              revision: source.revision,
              unit: 0,
              quote: "please approve release gate for PAY-101",
              kind: "approval",
              assignment: "single",
              responderIds: [JIN],
              deliverable: "Release gate approval"
            }
          ],
          claims: []
        };
      }
      return {
        candidates: [
          {
            sourceId: source.id,
            revision: source.revision,
            unit: 0,
            quote: "Can someone from QA verify PAY-202?",
            kind: "review",
            assignment: "unknown",
            responderIds: [],
            deliverable: "QA verification"
          }
        ],
        claims: []
      };
    }
  };

  const policy: RequestPolicy = { version: "policy-1" };
  const store = new MemoryResultStore();
  const runtime = new ProjectRuntime({
    installationId: INSTALL_ID,
    projectId: "proj-pay",
    jira,
    store,
    interpreter,
    budget: {
      reserve: () => ({ ok: true, reservationId: "res-1" }),
      settle: () => {},
      release: () => {}
    },
    policy,
    clock: () => nowIso
  });

  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();

  const revokedIssues = new Set<string>();
  const service = new ProjectReviewService({
    runtime,
    clock: () => nowIso,
    reviewers: [ALEX],
    access: {
      canReadIssue: async (viewer, issueId) => !revokedIssues.has(`${viewer}:${issueId}`),
      isProjectAdmin: async (viewer) => viewer === MINA
    }
  });

  return { service, revokedIssues };
}

describe("Round 2 Track C: StudioWorkspaceDataStore (Insights, Coach, Preferences, Live Overviews)", () => {
  test("1. personalTasksToWorkSamples filters deleted/AI-blocked tasks, merges overlapping timeEntries, and enforces persisted insights consent & isolation", async () => {
    const { revisions } = createTestRevisions();
    const nowMs = Date.parse("2026-12-30T12:00:00.000Z");
    const store = new StudioWorkspaceDataStore(revisions, { nowMs: () => nowMs });

    const tasks: PersonalTask[] = [
      // Current 30-day period: completed on time, planned via block, overlapping timeEntries (90m union, not 120m)
      makePersonalTask({
        id: "t-current-1",
        status: "done",
        block: { time: "10:00", minutes: 90 },
        dueDate: "2026-12-15",
        createdAt: "2026-12-10T09:00:00.000Z",
        updatedAt: "2026-12-14T16:00:00.000Z",
        timeEntries: [
          {
            id: "te-1",
            source: "timer",
            start: "2026-12-11T10:00:00.000Z",
            end: "2026-12-11T11:00:00.000Z"
          },
          {
            id: "te-2",
            source: "manual",
            start: "2026-12-11T10:30:00.000Z",
            end: "2026-12-11T11:30:00.000Z"
          }
        ]
      }),
      // Current period: AI access revoked (mode: "none")
      makePersonalTask({
        id: "t-ai-blocked",
        status: "open",
        startDate: "2026-12-12",
        createdAt: "2026-12-12T08:00:00.000Z",
        access: {
          mode: "none",
          teamIds: [],
          agentIds: [],
          fields: { notes: false, attachments: false },
          grantedAt: {},
          consents: []
        },
        timeEntries: [
          {
            id: "te-blocked",
            source: "manual",
            start: "2026-12-12T14:00:00.000Z",
            end: "2026-12-12T16:00:00.000Z"
          }
        ]
      }),
      // Deleted task (must always be excluded)
      makePersonalTask({
        id: "t-deleted",
        status: "deleted",
        createdAt: "2026-12-13T08:00:00.000Z"
      }),
      // Another user's task (must always be excluded)
      makePersonalTask({
        id: "t-other-owner",
        ownerId: ALEX,
        status: "done",
        createdAt: "2026-12-13T08:00:00.000Z"
      }),
      // Previous 30-day period task for 30d comparison
      makePersonalTask({
        id: "t-prev-1",
        status: "done",
        startDate: "2026-11-10",
        dueDate: "2026-11-20",
        createdAt: "2026-11-10T09:00:00.000Z",
        updatedAt: "2026-11-15T09:00:00.000Z",
        timeEntries: [
          {
            id: "te-prev",
            source: "timer",
            start: "2026-11-12T09:00:00.000Z",
            end: "2026-11-12T10:00:00.000Z"
          }
        ]
      })
    ];

    const waitMetrics = {
      "t-current-1": {
        requestedAtMs: Date.parse("2026-12-10T09:00:00.000Z"),
        firstResponseAtMs: Date.parse("2026-12-10T13:00:00.000Z"),
        fulfilledAtMs: Date.parse("2026-12-11T09:00:00.000Z"),
        aiAssisted: true,
        dependencyKey: "qa-signoff"
      }
    };

    // Direct adapter check with requireAiAccess: true
    const aiAllowedSamples = personalTasksToWorkSamples(MINA, tasks, {
      requireAiAccess: true,
      jiraWaitMetricsByTaskId: waitMetrics
    });
    expect(aiAllowedSamples.map((s) => s.taskId)).toEqual(["t-current-1", "t-prev-1"]);
    expect(aiAllowedSamples[0]?.planned).toBe(true);
    expect(aiAllowedSamples[0]?.aiAssisted).toBe(true);
    expect(aiAllowedSamples[0]?.dependencyKey).toBe("qa-signoff");
    expect(aiAllowedSamples[0]?.loggedIntervals).toHaveLength(2);

    // Without requireAiAccess, t-ai-blocked is included, while deleted & other-owner remain excluded
    const allPersonalSamples = personalTasksToWorkSamples(MINA, tasks);
    expect(allPersonalSamples.map((s) => s.taskId)).toEqual(["t-current-1", "t-ai-blocked", "t-prev-1"]);

    const period = {
      startMs: Date.parse("2026-12-01T00:00:00.000Z"),
      endMs: Date.parse("2026-12-30T23:59:59.999Z")
    };

    // Before opt-in: zero data
    const beforeOptIn = await store.computePersistedInsights(MINA_SCOPE, MINA, period, tasks, {
      requireAiAccess: true,
      jiraWaitMetricsByTaskId: waitMetrics
    });
    expect(beforeOptIn).toEqual({
      status: "consent_required",
      consentVersion: 0,
      metrics: null
    });

    // Enable consent
    const optedIn = await store.setConsent(MINA_SCOPE, true);
    expect(optedIn.active).toBe(true);
    expect(optedIn.consentVersion).toBe(1);

    // Different viewer is blocked with not_available and zero data
    const foreignViewer = await store.computePersistedInsights(MINA_SCOPE, ALEX, period, tasks, {
      requireAiAccess: true
    });
    expect(foreignViewer).toEqual({
      status: "not_available",
      consentVersion: 1,
      metrics: null
    });

    // Owner receives 30d comparison with deduplicated overlapping timeEntries (90m union)
    const consented = await store.computePersistedInsights(MINA_SCOPE, MINA, period, tasks, {
      requireAiAccess: true,
      jiraWaitMetricsByTaskId: waitMetrics
    });
    expect(consented.status).toBe("ok");
    expect(consented.consentVersion).toBe(1);
    expect(consented.metrics?.currentPeriod.createdCount).toBe(1);
    expect(consented.metrics?.currentPeriod.completedCount).toBe(1);
    expect(consented.metrics?.currentPeriod.plannedCount).toBe(1);
    expect(consented.metrics?.currentPeriod.initialDueOnTimeRate).toBe(1);
    expect(consented.metrics?.currentPeriod.loggedMinutesUnion).toBe(90);
    expect(consented.metrics?.currentPeriod.medianResponseMinutes).toBe(240);
    expect(consented.metrics?.previousPeriod.createdCount).toBe(1);
    expect(consented.metrics?.previousPeriod.loggedMinutesUnion).toBe(60);

    // Cached insights persist across fresh store instances
    const freshStore = new StudioWorkspaceDataStore(revisions, { nowMs: () => nowMs });
    expect(await freshStore.getCachedInsights(MINA_SCOPE)).toBeNull();
    const snapshot = {tasks, jiraWaitMetricsByTaskId: waitMetrics};
    const cached = await freshStore.getCachedInsights(MINA_SCOPE, snapshot);
    expect(cached?.result.metrics?.currentPeriod.loggedMinutesUnion).toBe(90);
    const revokedTasks = tasks.map(task => task.id==="t-current-1"
      ? {...task, access: {...task.access, mode:"none" as const}} : task);
    expect(await freshStore.getCachedInsights(MINA_SCOPE,{...snapshot,tasks:revokedTasks})).toBeNull();
    const refreshed=await freshStore.computePersistedInsights(MINA_SCOPE, MINA, period, revokedTasks);
    expect(refreshed.metrics?.currentPeriod.createdCount).toBe(0);


    // Revoking consent immediately clears cached insights and blocks further reads
    const revoked = await freshStore.setConsent(MINA_SCOPE, false);
    expect(revoked.active).toBe(false);
    expect(revoked.consentVersion).toBe(2);
    expect(await freshStore.getCachedInsights(MINA_SCOPE)).toBeNull();

    const afterRevoke = await freshStore.computePersistedInsights(MINA_SCOPE, MINA, period, tasks, {
      requireAiAccess: true
    });
    expect(afterRevoke).toEqual({
      status: "consent_required",
      consentVersion: 2,
      metrics: null
    });
  });

  test("2. persisted Coach enforces Balanced <=3/week, quiet hours, zero auto-mutations on accept, safe exports, DM-only delivery, and stops schedules on revocation", async () => {
    const { revisions } = createTestRevisions();
    const fixedNow = Date.parse("2026-12-18T14:00:00.000Z");
    const store = new StudioWorkspaceDataStore(revisions, { nowMs: () => fixedNow });

    await store.setConsent(MINA_SCOPE, true);

    // Default mode is Balanced; configure quiet hours & goals (including formula-injection payload)
    const initialCoach = await store.getCoachState(MINA_SCOPE);
    expect(initialCoach.mode).toBe("Balanced");

    await store.configureCoach(MINA_SCOPE, {
      quietHoursUtc: { startHour: 22, endHour: 7 },
      goals: [
        {
          goalId: "goal-1",
          title: "=SUM(A1:A5) Faster release reviews",
          baselineValue: 240,
          targetValue: 120,
          checkInDate: "2026-12-25"
        },
        {
          goalId: "goal-2",
          title: "+cmd|' /C calc'!A0 Reduce carryover",
          baselineValue: 5,
          targetValue: 2,
          checkInDate: "2026-12-28"
        }
      ]
    });
    await store.registerCoachSchedule(MINA_SCOPE, "sched-coach-daily");
    await store.registerCoachSchedule(MINA_SCOPE, "sched-coach-weekly");

    const baseline = { medianResponseMinutes: 260, overdueCount: 2, sampleIds: ["t-1", "t-2"] };

    // Quiet hours check (23:00 UTC is inside 22..7) — defers and does NOT consume weekly quota
    const quietPlan = await store.planAndRecordCoaching(MINA_SCOPE, baseline, {
      currentHourUtc: 23
    });
    expect(quietPlan.status).toBe("ok");
    expect(quietPlan.deferredByQuietHours).toBe(true);
    expect(quietPlan.suggestions).toHaveLength(0);

    // Balanced mode allows <= 3 proactive suggestions/week across fresh store instances
    const store2 = new StudioWorkspaceDataStore(revisions, { nowMs: () => fixedNow });
    const p1 = await store2.planAndRecordCoaching(MINA_SCOPE, baseline, { currentHourUtc: 14 });
    const p2 = await store2.planAndRecordCoaching(MINA_SCOPE, baseline, { currentHourUtc: 15 });
    const p3 = await store2.planAndRecordCoaching(MINA_SCOPE, baseline, { currentHourUtc: 16 });
    const p4 = await store2.planAndRecordCoaching(MINA_SCOPE, baseline, { currentHourUtc: 17 });

    expect(p1.suggestions).toHaveLength(1);
    expect(p2.suggestions).toHaveLength(1);
    expect(p3.suggestions).toHaveLength(1);
    expect(p4.cappedByWeeklyLimit).toBe(true);
    expect(p4.weeklyCap).toBe(3);
    expect(p4.suggestions).toHaveLength(0);

    // Accepting a suggestion records feedback and NEVER auto-mutates schedules, goals, mode, skills, permissions, or memory
    const beforeAccept = await store2.getCoachState(MINA_SCOPE);
    const suggestionId = p1.suggestions[0]!.suggestionId;
    const feedback = await store2.recordCoachFeedback(MINA_SCOPE, suggestionId, "accept");
    expect(feedback.decision).toBe("accept");
    expect(feedback.autoMutatedSchedule).toBe(false);
    expect(feedback.autoMutatedSkills).toBe(false);
    expect(feedback.autoMutatedPermissions).toBe(false);
    expect(feedback.autoMutatedLongTermMemory).toBe(false);

    const afterAccept = await store2.getCoachState(MINA_SCOPE);
    expect(afterAccept.feedbackLog).toHaveLength(1);
    expect(afterAccept.registeredScheduleIds).toEqual(beforeAccept.registeredScheduleIds);
    expect(afterAccept.mode).toBe(beforeAccept.mode);
    expect(afterAccept.quietHoursUtc).toEqual(beforeAccept.quietHoursUtc);
    expect(afterAccept.goals).toEqual(beforeAccept.goals);

    // Markdown, CSV (formula-safe), and PDF exports
    const mdExport = await store2.exportPersistedCoachReport(MINA_SCOPE, "weekly", "markdown", baseline);
    expect(mdExport.report.autoSharedToManager).toBe(false);
    expect(mdExport.exported).toContain("# Weekly Work Coach Report");
    expect(mdExport.exported).toContain("Faster release reviews");

    const csvExport = await store2.exportPersistedCoachReport(MINA_SCOPE, "weekly", "csv", baseline);
    expect(csvExport.exported).toContain("'=SUM(A1:A5) Faster release reviews");
    expect(csvExport.exported).toContain("'+cmd|' /C calc'!A0 Reduce carryover");
    expect(csvExport.exported).not.toMatch(/,=SUM/);
    expect(csvExport.exported).not.toMatch(/,\+cmd/);

    const pdfExport = await store2.exportPersistedCoachReport(MINA_SCOPE, "monthly", "pdf", baseline);
    expect(pdfExport.exported.format).toBe("pdf");
    expect(pdfExport.exported.title).toBe("Monthly Work Coach Report");
    expect(pdfExport.exported.sections.map((s) => s.heading)).toEqual(["Goals", "Suggestions"]);

    // DM delivery succeeds strictly for owner's personal DM and blocks project/team/foreign rooms
    const dmRoom: Room = {
      id: "room-dm-mina",
      teamId: "team-personal-mina",
      installationId: INSTALL_ID,
      kind: "dm",
      members: [
        { id: MINA, kind: "human", name: "Mina" },
        { id: "agent-coach", kind: "agent", name: "Work Coach" }
      ],
      groups: {},
      messages: []
    };
    const msgCtx: MessengerContext = {
      installationId: INSTALL_ID,
      actorId: MINA,
      roomIds: ["room-dm-mina", "room-proj-pay", "room-team-1", "room-dm-alex"],
      now: fixedNow,
      messageId: "msg-report-1",
      allowedCommands: ["/report"],
      canRead: () => true
    };

    const deliveredDm = store2.deliverPersistedCoachReportToDm(dmRoom, msgCtx, mdExport.report);
    expect(deliveredDm.ok).toBe(true);
    if (deliveredDm.ok) {
      expect(deliveredDm.room.messages).toHaveLength(1);
      expect(deliveredDm.room.messages[0]?.text).toContain("# Weekly Work Coach Report");
    }

    const projectRoom: Room = { ...dmRoom, id: "room-proj-pay", kind: "project" };
    const blockedProject = store2.deliverPersistedCoachReportToDm(
      projectRoom,
      { ...msgCtx, messageId: "msg-report-2" },
      mdExport.report
    );
    expect(blockedProject).toEqual({ ok: false, code: "PERSONAL_DM_ONLY" });

    const teamRoom: Room = { ...dmRoom, id: "room-team-1", kind: "team" };
    const blockedTeam = store2.deliverPersistedCoachReportToDm(
      teamRoom,
      { ...msgCtx, messageId: "msg-report-3" },
      mdExport.report
    );
    expect(blockedTeam).toEqual({ ok: false, code: "PERSONAL_DM_ONLY" });

    const alexDmRoom: Room = {
      ...dmRoom,
      id: "room-dm-alex",
      members: [
        { id: ALEX, kind: "human", name: "Alex" },
        { id: "agent-coach", kind: "agent", name: "Work Coach" }
      ]
    };
    const blockedForeignDm = store2.deliverPersistedCoachReportToDm(
      alexDmRoom,
      { ...msgCtx, actorId: ALEX, messageId: "msg-report-4" },
      mdExport.report
    );
    expect(blockedForeignDm).toEqual({ ok: false, code: "PERSONAL_DM_ONLY" });

    // Revoking consent from a brand-new store instance stops all persisted coaching schedules immediately
    const store3 = new StudioWorkspaceDataStore(revisions, { nowMs: () => fixedNow });
    const stoppedSchedules: string[] = [];
    await store3.setConsent(MINA_SCOPE, false, {
      onStopSchedule: (scheduleId) => stoppedSchedules.push(scheduleId)
    });
    expect(stoppedSchedules).toEqual(["sched-coach-daily", "sched-coach-weekly"]);
    expect((await store3.getCoachState(MINA_SCOPE)).registeredScheduleIds).toEqual([]);

    const afterRevokePlan = await store3.planAndRecordCoaching(MINA_SCOPE, baseline, {
      currentHourUtc: 14
    });
    expect(afterRevokePlan.status).toBe("consent_required");
    expect(afterRevokePlan.suggestions).toHaveLength(0);
  });

  test("3. per-account WorkspacePreferences persist across fresh StudioWorkspaceDataStore instances without leaking between accounts", async () => {
    const { revisions } = createTestRevisions();
    const storeA = new StudioWorkspaceDataStore(revisions);

    const saved = await storeA.savePreferences(MINA_SCOPE, {
      density: "Compact",
      widgetOrder: ["approval_inbox", "my_day", "waiting_on", "ai_teams", "work_status", "top_risks"],
      hiddenWidgetIds: ["top_risks"]
    });
    expect(saved.density).toBe("Compact");
    expect(saved.widgetOrder[0]).toBe("approval_inbox");
    expect(saved.hiddenWidgetIds).toEqual(["top_risks"]);

    // Fresh store instance reads Mina's persisted preferences
    const storeB = new StudioWorkspaceDataStore(revisions);
    const reloadedMina = await storeB.getPreferences(MINA_SCOPE);
    expect(reloadedMina).toEqual(saved);

    // Alex in the same installation stays completely isolated with default preferences
    const alexPrefs = await storeB.getPreferences(ALEX_SCOPE);
    expect(alexPrefs.density).toBe("Comfortable");
    expect(alexPrefs.widgetOrder[0]).toBe("my_day");
    expect(alexPrefs.hiddenWidgetIds).toEqual([]);

    // Same account in a different installation stays completely isolated
    const otherInstallPrefs = await storeB.getPreferences({
      installationId: "inst-other",
      scopeType: "personal",
      ownerAccountId: MINA
    });
    expect(otherInstallPrefs.density).toBe("Comfortable");
    expect(otherInstallPrefs.hiddenWidgetIds).toEqual([]);
  });

  test("4. buildLivePersonalOverview aggregates real PersonalTask/ApprovalStore/teams, purges revoked resources immediately, and buildLiveProjectOverview isolates shared project widgets", async () => {
    const { revisions } = createTestRevisions();
    const nowMs = Date.parse("2026-12-18T10:00:00.000Z");
    const store = new StudioWorkspaceDataStore(revisions, { nowMs: () => nowMs });

    await store.savePreferences(MINA_SCOPE, {
      density: "Compact",
      widgetOrder: ["my_day", "approval_inbox", "ai_teams", "waiting_on", "work_status", "top_risks"],
      hiddenWidgetIds: []
    });

    // Real ApprovalStore backed by the same RevisionStore
    const revokedResources = new Set<string>();
    const approvalStore = new ApprovalStore(
      revisions,
      { installationId: INSTALL_ID, area: "personal", ownerId: MINA },
      {
        accountId: MINA,
        current: (record) => !revokedResources.has(record.target.issueKey ?? record.target.projectId)
      }
    );

    const pendingPay101 = makePendingApprovalRecord({
      id: "appr-1",
      issueKey: "PAY-101",
      nowMs
    });
    const pendingPay202 = makePendingApprovalRecord({
      id: "appr-2",
      issueKey: "PAY-202",
      nowMs
    });
    const completedApproval = makePendingApprovalRecord({
      id: "appr-3",
      issueKey: "PAY-303",
      nowMs
    });

    expect(await approvalStore.write(pendingPay101, 0)).toBe(true);
    expect(await approvalStore.write(pendingPay202, 0)).toBe(true);
    expect(await approvalStore.write(completedApproval, 0)).toBe(true);
    // Transition appr-3 to approved so buildLivePersonalOverview excludes non-pending records
    const approvedRecord: ApprovalRecord = {
      ...completedApproval,
      version: 2,
      status: "approved",
      approvals: [{ requirementId: "req-1", approverId: MINA, revision: 1, at: nowMs + 1000 }],
      history: [
        ...completedApproval.history,
        { at: nowMs + 1000, actorId: MINA, kind: "approved", revision: 1 }
      ]
    };
    expect(await approvalStore.write(approvedRecord, 1)).toBe(true);

    // Real PersonalTask fixtures (including deleted & foreign-owner tasks that must never appear)
    const tasks: PersonalTask[] = [
      makePersonalTask({ id: "task-private-1", title: "Prepare sprint notes", jiraIssueKey: undefined }),
      makePersonalTask({ id: "task-linked-pay101", title: "Follow up PAY-101", jiraIssueId: "PAY-101", jiraIssueKey: "PAY-101" }),
      makePersonalTask({ id: "task-deleted", title: "Deleted draft", status: "deleted" }),
      makePersonalTask({ id: "task-alex", ownerId: ALEX, title: "Alex private note" })
    ];

    // Real TeamDeployment fixtures (only active personal deployments for Mina appear)
    const deployments: TeamDeployment[] = [
      makeTeamDeployment({ deploymentId: "dep-active-personal", status: "Active", scope: MINA_SCOPE }),
      makeTeamDeployment({ deploymentId: "dep-paused-personal", status: "Paused", scope: MINA_SCOPE }),
      makeTeamDeployment({ deploymentId: "dep-shared-project", status: "Active", scope: PROJECT_SCOPE }),
      makeTeamDeployment({ deploymentId: "dep-alex-personal", status: "Active", scope: ALEX_SCOPE })
    ];

    const { service: reviewService, revokedIssues } = await createLiveProjectReviewService();

    const minaViewer = {
      accountId: MINA,
      hasResourceAccess: (resourceId: string) => !revokedResources.has(resourceId)
    };

    // Foreign viewer cannot read Mina's personal overview
    await expect(
      store.buildLivePersonalOverview(
        MINA_SCOPE,
        { accountId: ALEX, hasResourceAccess: () => true },
        { personalTasks: tasks, approvalStore, teamDeployments: deployments }
      )
    ).rejects.toThrow("NOT_AVAILABLE");

    // Live Personal Overview before revocation
    const personalBefore = await store.buildLivePersonalOverview(MINA_SCOPE, minaViewer, {
      personalTasks: tasks,
      teamDeployments: deployments,
      reviewService,
      approvalStore,
      risks: [
        { riskId: "risk-1", issueKey: "PAY-101", severity: "High" },
        { riskId: "risk-2", issueKey: "PAY-202", severity: "Medium" }
      ]
    });

    expect(personalBefore.viewKind).toBe("personal_workspace");
    expect(personalBefore.density).toBe("Compact");
    expect(personalBefore.widgets.map((w) => w.id)).toEqual([
      "my_day",
      "approval_inbox",
      "ai_teams",
      "waiting_on",
      "work_status",
      "top_risks"
    ]);

    const widgetById = (vm: typeof personalBefore, id: string) =>
      vm.widgets.find((w) => w.id === id)!;

    expect(widgetById(personalBefore, "my_day").count).toBe(2);
    expect(widgetById(personalBefore, "approval_inbox").count).toBe(2); // appr-1 & appr-2 (appr-3 is approved)
    expect(widgetById(personalBefore, "ai_teams").count).toBe(1); // only dep-active-personal
    expect(widgetById(personalBefore, "waiting_on").count).toBe(1); // PAY-101 waiting on Jin
    expect(widgetById(personalBefore, "work_status").count).toBe(3); // 2 myDay + 1 waiting
    expect(widgetById(personalBefore, "top_risks").count).toBe(2);

    // Revoke PAY-101 and task-private-1: items and counts drop immediately everywhere
    revokedResources.add("PAY-101");
    revokedResources.add("task-private-1");
    revokedIssues.add(`${MINA}:PAY-101`);

    const personalAfter = await store.buildLivePersonalOverview(MINA_SCOPE, minaViewer, {
      personalTasks: tasks,
      teamDeployments: deployments,
      reviewService,
      approvalStore,
      risks: [
        { riskId: "risk-1", issueKey: "PAY-101", severity: "High" },
        { riskId: "risk-2", issueKey: "PAY-202", severity: "Medium" }
      ]
    });

    expect(widgetById(personalAfter, "my_day").count).toBe(0);
    expect(widgetById(personalAfter, "my_day").items).toEqual([]);
    expect(widgetById(personalAfter, "approval_inbox").count).toBe(1); // only appr-2 (PAY-202)
    expect(widgetById(personalAfter, "waiting_on").count).toBe(0);
    expect(widgetById(personalAfter, "work_status").count).toBe(0);
    expect(widgetById(personalAfter, "top_risks").count).toBe(1);
    expect(JSON.stringify(personalAfter)).not.toContain("PAY-101");
    expect(JSON.stringify(personalAfter)).not.toContain("task-private-1");

    // Live Project Overview pulls strictly from ProjectReviewService and NEVER exposes personal tasks or DMs
    const alexPrefs = await store.getPreferences(ALEX_SCOPE);
    const projectForAlex = await store.buildLiveProjectOverview(
      PROJECT_SCOPE,
      ALEX,
      alexPrefs,
      reviewService
    );

    expect(projectForAlex.viewKind).toBe("project_ai_team");
    expect(projectForAlex.widgets.map((w) => w.id)).toEqual([
      "project_coverage",
      "waiting_on",
      "risks",
      "reports",
      "agent_activity"
    ]);
    expect(widgetById(projectForAlex, "waiting_on").count).toBe(1); // PAY-101
    expect(widgetById(projectForAlex, "risks").count).toBe(1); // PAY-202 needs_review
    expect(widgetById(projectForAlex, "agent_activity").count).toBe(2);
    expect(JSON.stringify(projectForAlex)).not.toContain("Prepare sprint notes");
    expect(JSON.stringify(projectForAlex)).not.toContain("task-private-1");
    expect(JSON.stringify(projectForAlex)).not.toContain("room-dm");

    // Revoking PAY-101 for Alex in ReviewAccessPort immediately purges it from project widgets & counts
    revokedIssues.add(`${ALEX}:PAY-101`);
    const projectForAlexRevoked = await store.buildLiveProjectOverview(
      PROJECT_SCOPE,
      ALEX,
      alexPrefs,
      reviewService
    );
    expect(widgetById(projectForAlexRevoked, "waiting_on").count).toBe(0);
    expect(widgetById(projectForAlexRevoked, "risks").count).toBe(1); // PAY-202 still readable
    expect(widgetById(projectForAlexRevoked, "agent_activity").count).toBe(1);
    expect(JSON.stringify(projectForAlexRevoked)).not.toContain("PAY-101");
  });
});
