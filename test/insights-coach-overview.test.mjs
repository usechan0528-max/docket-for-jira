import test from "node:test";
import assert from "node:assert/strict";
import { computeInsights } from "../dist/domain/insights/index.js";
import {
  DEFAULT_COACHING_MODE,
  COACHING_MODES,
  WorkCoachEngine,
  planCoaching,
  exportCoachReport
} from "../dist/domain/coach/index.js";
import {
  SLASH_COMMANDS,
  WorkspacePreferencesStore,
  buildOverview
} from "../dist/domain/overview/index.js";

const DAY_MS = 86_400_000;
const NOW_MS = Date.parse("2026-12-18T10:00:00Z");

test("Work Insights requires explicit owner consent, merges overlapping intervals, separates response vs fulfillment, and suppresses savings on low sample", () => {
  const period = { startMs: NOW_MS - 30 * DAY_MS, endMs: NOW_MS };
  const samples = [
    {
      taskId: "t-1",
      ownerAccountId: "acc-mina",
      createdAtMs: NOW_MS - 10 * DAY_MS,
      completedAtMs: NOW_MS - 8 * DAY_MS,
      planned: true,
      initialDueMs: NOW_MS - 9 * DAY_MS,
      currentDueMs: NOW_MS - 7 * DAY_MS,
      requestedAtMs: NOW_MS - 10 * DAY_MS,
      firstResponseAtMs: NOW_MS - 10 * DAY_MS + 2 * 3_600_000, // 2h response
      fulfilledAtMs: NOW_MS - 10 * DAY_MS + 24 * 3_600_000, // 24h fulfillment
      aiAssisted: true,
      dependencyKey: "dep-payments-api",
      // Two overlapping 60-min intervals: 09:00-10:00 and 09:30-10:30 => union is 90 mins (not 120!)
      loggedIntervals: [
        { startMs: Date.parse("2026-12-10T09:00:00Z"), endMs: Date.parse("2026-12-10T10:00:00Z") },
        { startMs: Date.parse("2026-12-10T09:30:00Z"), endMs: Date.parse("2026-12-10T10:30:00Z") }
      ]
    },
    {
      taskId: "t-2",
      ownerAccountId: "acc-mina",
      createdAtMs: NOW_MS - 5 * DAY_MS,
      completedAtMs: null,
      planned: false,
      initialDueMs: null,
      currentDueMs: null,
      requestedAtMs: NOW_MS - 5 * DAY_MS,
      firstResponseAtMs: null, // unanswered
      fulfilledAtMs: null, // unfulfilled
      aiAssisted: false,
      dependencyKey: "dep-payments-api",
      loggedIntervals: []
    },
    // Previous period sample (35 days ago)
    {
      taskId: "t-prev",
      ownerAccountId: "acc-mina",
      createdAtMs: NOW_MS - 35 * DAY_MS,
      completedAtMs: NOW_MS - 34 * DAY_MS,
      planned: true,
      initialDueMs: NOW_MS - 33 * DAY_MS,
      currentDueMs: NOW_MS - 33 * DAY_MS,
      aiAssisted: false,
      loggedIntervals: []
    }
  ];

  // Denied without consent, after revocation, or for another viewer
  const noConsent = computeInsights(
    { ownerAccountId: "acc-mina", viewerAccountId: "acc-mina", active: false, consentVersion: 1 },
    period,
    samples
  );
  assert.equal(noConsent.status, "consent_required");
  assert.equal(noConsent.metrics, null);

  const wrongViewer = computeInsights(
    { ownerAccountId: "acc-mina", viewerAccountId: "acc-manager", active: true, consentVersion: 1 },
    period,
    samples
  );
  assert.equal(wrongViewer.status, "not_available");
  assert.equal(wrongViewer.metrics, null);

  // Active owner consent computes full comparison
  const ok = computeInsights(
    { ownerAccountId: "acc-mina", viewerAccountId: "acc-mina", active: true, consentVersion: 2 },
    period,
    samples
  );
  assert.equal(ok.status, "ok");
  assert.equal(ok.metrics.currentPeriod.createdCount, 2);
  assert.equal(ok.metrics.currentPeriod.completedCount, 1);
  assert.equal(ok.metrics.currentPeriod.plannedCount, 1);
  assert.equal(ok.metrics.currentPeriod.unplannedCount, 1);
  assert.equal(ok.metrics.previousPeriod.createdCount, 1);
  // Initial due missed (completed -8d > -9d), current due met (-8d <= -7d); t-2 has no due so excluded from denominator
  assert.equal(ok.metrics.currentPeriod.initialDueOnTimeRate, 0);
  assert.equal(ok.metrics.currentPeriod.currentDueOnTimeRate, 1);
  // Overlapping intervals deduplicated to 90 minutes
  assert.equal(ok.metrics.currentPeriod.loggedMinutesUnion, 90);
  // Response vs fulfillment separated + open unanswered count
  assert.equal(ok.metrics.currentPeriod.medianResponseMinutes, 120);
  assert.equal(ok.metrics.currentPeriod.medianFulfillmentMinutes, 1440);
  assert.equal(ok.metrics.currentPeriod.openUnansweredCount, 1);
  // Insufficient AI samples -> no fabricated time savings
  assert.equal(ok.metrics.aiAssistance.insufficientSample, true);
  assert.equal(ok.metrics.aiAssistance.estimatedMinutesSaved, null);
  // Never outputs cross-user rankings or scores
  assert.equal("productivityRank" in ok.metrics, false);
  assert.equal("evaluationScore" in ok.metrics, false);
});

test("Work Coach enforces Balanced <=3/week, quiet hours, zero auto-mutations on accept, selective export, and revocation stop", () => {
  assert.equal(DEFAULT_COACHING_MODE, "Balanced");
  assert.deepEqual(COACHING_MODES, ["On demand", "Light", "Balanced", "Active", "Custom"]);

  const engine = new WorkCoachEngine();
  const consent = { ownerAccountId: "acc-mina", active: true, consentVersion: 1 };
  const goals = [
    { goalId: "g-1", title: "Reduce response wait median", baselineValue: 240, targetValue: 120, checkInDate: "2026-12-25" }
  ];

  // Quiet hours block proactive suggestion
  const quietPlan = planCoaching(
    consent,
    { medianResponseMinutes: 260, sampleIds: ["t-1", "t-2"] },
    goals,
    { mode: "Balanced", currentHourUtc: 23, quietHoursUtc: { startHour: 22, endHour: 7 }, suggestionsThisWeek: 0 }
  );
  assert.equal(quietPlan.deferredByQuietHours, true);
  assert.equal(quietPlan.suggestions.length, 0);

  // Balanced mode caps proactive suggestions at 3 per week
  const capped = planCoaching(
    consent,
    { medianResponseMinutes: 260, sampleIds: ["t-1", "t-2"] },
    goals,
    { mode: "Balanced", currentHourUtc: 10, quietHoursUtc: { startHour: 22, endHour: 7 }, suggestionsThisWeek: 3 }
  );
  assert.equal(capped.cappedByWeeklyLimit, true);
  assert.equal(capped.suggestions.length, 0);

  // Active suggestion accepted -> ZERO automatic schedule, skill, permission, or memory mutations
  const activePlan = planCoaching(
    consent,
    { medianResponseMinutes: 260, sampleIds: ["t-1", "t-2"] },
    goals,
    { mode: "Balanced", currentHourUtc: 10, suggestionsThisWeek: 1 }
  );
  assert.equal(activePlan.suggestions.length, 1);

  const feedbackRes = engine.recordFeedback(consent, activePlan.suggestions[0].suggestionId, "accept");
  assert.equal(feedbackRes.autoMutatedSchedule, false);
  assert.equal(feedbackRes.autoMutatedSkills, false);
  assert.equal(feedbackRes.autoMutatedPermissions, false);
  assert.equal(feedbackRes.autoMutatedLongTermMemory, false);

  // Report export supports Markdown, CSV, and PDF payload without manager auto-sharing
  const report = engine.generateReport(consent, "weekly", activePlan, goals);
  assert.equal(report.autoSharedToManager, false);
  const md = exportCoachReport(report, "markdown");
  const csv = exportCoachReport(report, "csv");
  const pdf = exportCoachReport(report, "pdf");
  assert.match(md, /Weekly Work Coach Report/);
  assert.match(csv, /goalId,title,baselineValue,targetValue/);
  assert.equal(pdf.format, "pdf");

  // Consent revocation stops scheduled reports immediately
  const stoppedSchedules = [];
  engine.registerSchedule("acc-mina", "coach-weekly-1");
  engine.revokeConsent("acc-mina", { onStopSchedule: (id) => stoppedSchedules.push(id) });
  assert.deepEqual(stoppedSchedules, ["coach-weekly-1"]);
});

test("Workspace Overview separates personal vs project views, persists per-account widget prefs, exposes 13 slash commands, and purges revoked items", () => {
  assert.equal(SLASH_COMMANDS.length, 13);

  const prefs = new WorkspacePreferencesStore();
  prefs.savePreferences("acc-mina", {
    density: "Compact",
    widgetOrder: ["my_day", "approval_inbox", "ai_teams", "waiting_on", "top_risks", "work_status"],
    hiddenWidgetIds: ["work_status"]
  });
  prefs.savePreferences("acc-jin", {
    density: "Comfortable",
    widgetOrder: ["waiting_on", "my_day"],
    hiddenWidgetIds: []
  });

  // Per-account isolation
  assert.equal(prefs.getPreferences("acc-mina").density, "Compact");
  assert.equal(prefs.getPreferences("acc-jin").density, "Comfortable");

  const personalOverview = buildOverview(
    { accountId: "acc-mina", hasResourceAccess: (id) => id !== "PAY-REVOKED" },
    { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-mina" },
    prefs.getPreferences("acc-mina"),
    {
      myDayTasks: [
        { id: "PAY-142", title: "Release payment fix", route: "/tasks/PAY-142" },
        { id: "PAY-REVOKED", title: "Secret task", route: "/tasks/PAY-REVOKED" }
      ],
      aiTeams: [{ deploymentId: "dep-1", name: "My Release Team", status: "Active" }],
      waitingOn: [{ requestId: "Q3", issueKey: "PAY-142", route: "/waiting/Q3" }],
      approvals: [{ approvalId: "appr-1", issueKey: "PAY-142", route: "/approvals/appr-1" }],
      risks: [{ riskId: "risk-1", issueKey: "PAY-REVOKED", severity: "High" }]
    }
  );

  assert.equal(personalOverview.viewKind, "personal_workspace");
  assert.equal(personalOverview.density, "Compact");
  // Hidden widget excluded
  assert.equal(personalOverview.widgets.some((w) => w.id === "work_status"), false);
  // Revoked issue purged from items and counts
  const myDay = personalOverview.widgets.find((w) => w.id === "my_day");
  assert.equal(myDay.count, 1);
  assert.equal(myDay.items[0].id, "PAY-142");
  const risks = personalOverview.widgets.find((w) => w.id === "top_risks");
  assert.equal(risks.count, 0);

  // Project AI Team Overview exposes shared coverage, risks, reports, activity (zero personal private tasks)
  const projectOverview = buildOverview(
    { accountId: "acc-mina", hasResourceAccess: () => true },
    { installationId: "inst-1", scopeType: "shared", projectId: "proj-pay" },
    prefs.getPreferences("acc-mina"),
    {
      myDayTasks: [{ id: "priv-1", title: "Personal budget note", route: "/tasks/priv-1" }],
      projectCoverage: { totalAccessible: 25, analyzedCount: 25, staleCount: 0 },
      waitingOn: [{ requestId: "Q3", issueKey: "PAY-142", route: "/project/proj-pay/waiting/Q3" }],
      risks: [{ riskId: "risk-shared-1", issueKey: "PAY-142", severity: "High" }],
      reports: [{ reportId: "rep-1", title: "Weekly Payments Summary" }],
      activities: [{ activityId: "act-1", issueKey: "PAY-142", change: "Approval withdrawn" }]
    }
  );

  assert.equal(projectOverview.viewKind, "project_ai_team");
  assert.equal(projectOverview.widgets.some((w) => w.id === "my_day"), false);
  assert.ok(projectOverview.widgets.some((w) => w.id === "project_coverage"));
  assert.ok(projectOverview.widgets.some((w) => w.id === "risks"));
  assert.ok(projectOverview.widgets.some((w) => w.id === "reports"));
  assert.ok(projectOverview.widgets.some((w) => w.id === "agent_activity"));
});
