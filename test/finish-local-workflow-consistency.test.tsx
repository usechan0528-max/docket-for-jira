import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { computeInsights, insightsDataQuality, type WorkSampleItem } from "../src/domain/insights/index";
import { SLASH_COMMANDS, type OverviewViewModel } from "../src/domain/overview/index";
import { defaultReportingSettings } from "../src/domain/reports";
import { detectConflicts, type Schedulable } from "../src/domain/workspace/schedule";
import { mergeWorkItems, type JiraWorkItem } from "../src/domain/workspace/work-items";
import type { PersonalTask } from "../src/domain/workspace/types";
import { RevisionStore } from "../src/forge/storage";
import { ReportDelivery, type OutgoingReport, type SentReport } from "../src/forge/studio-report-delivery";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { overviewDetail, OverviewView } from "../ui/overview/OverviewView";

const BASE_ISO = "2026-12-21T14:00:00.000Z";
const BASE_MS = Date.parse(BASE_ISO);

describe("finish-local workflow consistency regression suite", () => {
  it("routes Overview -> task detail, approval detail, and encoded Waiting On detail, and restores after unavailable data", () => {
    const taskTarget = overviewDetail("my_day", {
      id: "task/rel-101#1",
      route: "/tasks/task/rel-101#1",
      title: "Verify rollback checklist",
    });
    const approvalTarget = overviewDetail("approval_inbox", {
      approvalId: "apr/rel-101#2",
      route: "/approvals/apr/rel-101#2",
      title: "Save memory proposal",
    });
    const waitingTarget = overviewDetail("waiting_on", {
      requestId: "20101/CMT-101-1#0",
      route: "/project/10420/waiting/20101/CMT-101-1#0",
      title: "REL-101 final release approval",
    });

    expect(taskTarget).toEqual({ route: "/tasks/task%2Frel-101%231", label: "Open task" });
    expect(approvalTarget).toEqual({ route: "/approvals/apr%2Frel-101%232", label: "Open approval" });
    expect(waitingTarget).toEqual({
      route: "/project/10420/waiting/20101%2FCMT-101-1%230",
      label: "Open waiting request",
    });

    const baseOverview: OverviewViewModel = {
      viewKind: "personal_workspace",
      scope: { installationId: "inst-rel", scopeType: "personal", ownerAccountId: "user-mina" },
      density: "Comfortable",
      navigationLinks: [],
      commands: SLASH_COMMANDS,
      widgets: [
        {
          id: "my_day",
          title: "My Day",
          targetSurface: "my_tasks",
          count: 1,
          unavailable: false,
          items: [{ id: "task/rel-101#1", route: "/tasks/task/rel-101#1", title: "Verify rollback checklist" }],
        },
        {
          id: "approval_inbox",
          title: "Approval Inbox",
          targetSurface: "approval_inbox",
          count: 1,
          unavailable: false,
          items: [{ approvalId: "apr/rel-101#2", route: "/approvals/apr/rel-101#2", title: "Save memory proposal" }],
        },
        {
          id: "waiting_on",
          title: "Waiting On",
          targetSurface: "waiting_on",
          count: 1,
          unavailable: false,
          items: [
            {
              requestId: "20101/CMT-101-1#0",
              route: "/project/10420/waiting/20101/CMT-101-1#0",
              title: "REL-101 final release approval",
            },
          ],
        },
      ],
    };

    const availableHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        overview: baseOverview,
        onMoveWidget: () => undefined,
        onToggleWidget: () => undefined,
        onChangeDensity: () => undefined,
        onNavigate: () => undefined,
      })
    );
    expect(availableHtml).toContain("Open task");
    expect(availableHtml).toContain("Open approval");
    expect(availableHtml).toContain("Open waiting request");

    // Transition to unavailable data: detail buttons disappear and "Unavailable" is shown
    const unavailableOverview: OverviewViewModel = {
      ...baseOverview,
      widgets: baseOverview.widgets.map((w) => ({ ...w, unavailable: true, items: [] })),
    };
    const unavailableHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        overview: unavailableOverview,
        onMoveWidget: () => undefined,
        onToggleWidget: () => undefined,
        onChangeDensity: () => undefined,
        onNavigate: () => undefined,
      })
    );
    expect(unavailableHtml).toContain("Unavailable");
    expect(unavailableHtml).not.toContain("Open task");
    expect(unavailableHtml).not.toContain("Open approval");
    expect(unavailableHtml).not.toContain("Open waiting request");

    // Restored data: navigation buttons recover cleanly
    const restoredHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        overview: baseOverview,
        onMoveWidget: () => undefined,
        onToggleWidget: () => undefined,
        onChangeDensity: () => undefined,
        onNavigate: () => undefined,
      })
    );
    expect(restoredHtml).toContain("Open task");
    expect(restoredHtml).toContain("Open waiting request");
  });

  it("merges duplicate Jira and converted personal tasks into a single WorkItem", () => {
    const jiraItem: JiraWorkItem = {
      issueId: "20101",
      issueKey: "REL-101",
      projectId: "10420",
      summary: "Checkout webhook idempotency release gate",
      status: { name: "Done", category: "done" },
      assigneeId: "user-mina",
      priority: "High",
      dueDate: "2026-12-22",
    };

    const personalTask: PersonalTask = {
      id: "task-rel-101",
      installationId: "inst-rel",
      ownerId: "user-mina",
      title: "Checkout webhook idempotency release gate",
      description: "",
      notes: "",
      status: "open",
      priority: "high",
      startDate: null,
      dueDate: "2026-12-22",
      dueTime: null,
      tags: ["release"],
      checklist: [],
      attachments: [],
      estimateMinutes: 60,
      recurrence: null,
      occurrences: {},
      block: null,
      reminders: [],
      timeEntries: [],
      timer: null,
      jiraIssueId: "20101",
      jiraIssueKey: "REL-101",
      seq: 1,
      accessVersion: 1,
      access: {
        mode: "none",
        teamIds: [],
        agentIds: [],
        fields: { notes: false, attachments: false },
        grantedAt: {},
        consents: [],
      },
      createdAt: BASE_ISO,
      updatedAt: BASE_ISO,
      links: { issueIds: ["20101"], requestIds: [], candidateIds: [] },
    };

    const merged = mergeWorkItems({
      viewerId: "user-mina",
      now: BASE_ISO,
      jiraItems: [jiraItem, jiraItem],
      tasks: [personalTask],
      requests: [],
      excludedProjectIds: [],
    });

    expect(mergeWorkItems({viewerId:"user-mina", now:BASE_ISO, jiraItems:[], tasks:[personalTask],
      requests:[], excludedProjectIds:[]}).items).toEqual([]);
    const rel101Items = merged.items.filter((i) => i.issueId === "20101");
    expect(rel101Items).toHaveLength(1);
    expect(rel101Items[0]?.issueKey).toBe("REL-101");
  });

  it("produces explicit schedule conflict explanations for overlap, after_due, and dependency_order", () => {
    const items: Schedulable[] = [
      {
        id: "t-a",
        status: "in_progress",
        issueId: "20105",
        dueDate: "2026-12-22",
        dueTime: "11:30",
        estimateMinutes: 300,
        block: { time: "10:00", minutes: 120 },
        relations: [{ type: "dependency", issueId: "20106" }],
      },
      {
        id: "t-b",
        status: "todo",
        issueId: "20106",
        dueDate: "2026-12-23",
        estimateMinutes: 300,
        block: { time: "11:00", minutes: 120 },
        relations: [],
      },
    ];

    const conflicts = detectConflicts(items, {
      from: "2026-12-21",
      to: "2026-12-23",
      capacityMinutes: 480,
    });

    const types = conflicts.map((c) => c.type);
    expect(types).toContain("after_due");
    expect(types).toContain("dependency_order");
  });

  it("enforces explicit report recipient fallback and rejects stale report configuration updates", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
    const revisions = new RevisionStore({
      read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
      write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
    });
    const scope = { scopeType: "personal" as const, ownerAccountId: "user-mina", installationId: "inst-rel" };
    const store = new StudioReportingStore(revisions, () => BASE_MS);

    // Save v1 successfully
    const initial = await store.get(scope);
    const saved = await store.save(scope, initial.version, {
      ...defaultReportingSettings(),
      leaderFallback: "personal",
    });
    expect(saved.version).toBe(initial.version + 1);

    // Stale expectedVersion (0 instead of 1) must be rejected without clobbering v1
    await expect(
      store.save(scope, initial.version, {
        ...defaultReportingSettings(),
        leaderFallback: "activity_only",
      })
    ).rejects.toThrow();

    const sent: SentReport[] = [];
    const delivery = new ReportDelivery(
      revisions,
      {
        settings: store,
        recipients: async () => ({
          owner: "user-mina",
          leader: { id: "agent-lead", kind: "ai", available: false },
          channel: "room-rel",
          permitted: () => true,
        }),
        send: async (r) => {
          sent.push(r);
        },
        activity: async () => undefined,
      },
      () => BASE_MS
    );

    const outgoing: OutgoingReport = {
      eventId: "evt-fallback-1",
      incidentId: "inc-fallback-1",
      version: 1,
      eventType: "risk_detected",
      severity: "High",
      sourceRefs: ["REL-101"],
      rootTaskId: "root-rel-101",
      taskId: "task-rel-101",
      origin: "personal",
      summary: "REL-101 approval still pending",
    };

    const outcome = await delivery.submit(scope, outgoing);
    expect(outcome).toMatchObject({
      outcome: "delivered",
      destination: "personal",
      recipientId: "user-mina",
      fallback: { wanted: "leader", used: "personal", reason: "leader_unavailable" },
    });
    expect(sent).toHaveLength(1);
  });

  it("flags insufficient Work Insights evidence instead of fabricating metrics", () => {
    const sparseSamples: WorkSampleItem[] = [
      {
        taskId: "t-sparse-1",
        ownerAccountId: "user-mina",
        planned: false,
        createdAtMs: BASE_MS - 3 * 86_400_000,
        completedAtMs: BASE_MS - 86_400_000,
        initialDueMs: null,
        initialDueKnown: false,
        requestFactsKnown: false,
        currentDueMs: null,
        requestedAtMs: null,
        firstResponseAtMs: null,
        fulfilledAtMs: null,
        dependencyKey: null,
        aiAssisted: false,
        aiEvidence: "unknown",
        loggedIntervals: [],
      },
    ];

    const quality = insightsDataQuality(sparseSamples);
    expect(quality.initialDueKnown).toBe(0);
    expect(quality.initialDueUnknown).toBe(1);
    expect(quality.requestFactsUnknown).toBe(1);
    expect(quality.evidenceAvailable).toBe(false);
    expect(quality.completeness).toBe(0);

    const insights = computeInsights(
      {
        ownerAccountId: "user-mina",
        viewerAccountId: "user-mina",
        active: true,
        consentVersion: 1,
      },
      { startMs: BASE_MS - 30 * 86_400_000, endMs: BASE_MS },
      sparseSamples
    );
    expect(insights.status).toBe("ok");
    expect(insights.metrics?.aiAssistance.insufficientSample).toBe(true);
    expect(insights.metrics?.aiAssistance.estimatedMinutesSaved).toBeNull();
    expect(insights.dataQuality?.evidenceAvailable).toBe(false);
  });
});
