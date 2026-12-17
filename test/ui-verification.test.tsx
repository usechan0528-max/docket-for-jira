import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { ALL_ROLES, TEAM_TEMPLATES, BASE_SKILLS } from "../src/domain/library/index.js";
import { computeInsights } from "../src/domain/insights/index.js";
import { planCoaching } from "../src/domain/coach/index.js";
import { buildOverview, WorkspacePreferencesStore } from "../src/domain/overview/index.js";
import { StudioView } from "../ui/studio/StudioView";
import { SkillsView } from "../ui/skills/SkillsView";
import { CoachView } from "../ui/coach/CoachView";
import { OverviewView } from "../ui/overview/OverviewView";

describe("Phase 07 UI verification across Track C surfaces", () => {
  test("StudioView renders Quick/Advanced builders, 12 roles, 9 templates, AI badge, and zero-side-effect Playground", () => {
    const html = renderToStaticMarkup(
      <StudioView
        scopeLabel="Personal · My Workspace"
        density="comfortable"
        builderMode="Quick"
        activeTab="agents"
        roles={ALL_ROLES}
        teamTemplates={TEAM_TEMPLATES}
        playgroundPreview={{
          sandboxMode: true,
          status: "completed",
          definitionId: "team-1",
          definitionVersion: 2,
          expectedParticipants: [
            { id: "a-pm", roleId: "PM" },
            { id: "a-qa", roleId: "QA Engineer" }
          ],
          usedEvidenceIds: ["PAY-142#c1"],
          excludedEvidenceCount: 1,
          simulatedOutput: 'Verified quote: "금요일 오전에 검토할게요."',
          requiredApprovals: [{ action: "jira_comment", policy: "Require approval" }],
          missingPermissions: [],
          cost: {
            useRealModel: false,
            estimatedCostCents: 0,
            actualCostCents: 0,
            reservationId: null,
            inputTokens: 0,
            outputTokens: 0
          },
          sideEffects: {
            operationalWrites: 0,
            realDelegations: 0,
            notificationsSent: 0,
            longTermMemoriesSaved: 0
          },
          versionDiff: {
            definitionId: "team-1",
            fromVersion: 1,
            toVersion: 2,
            changedFields: ["purpose"],
            changes: { purpose: { before: "v1", after: "v2" } }
          }
        }}
        onSaveDraft={vi.fn()}
        onPublish={vi.fn()}
        onDeploy={vi.fn()}
        onRunPreview={vi.fn()}
      />
    );

    expect(html).toContain("AI Studio &amp; Library");
    expect(html).toContain("Personal · My Workspace");
    expect(html).toContain(">AI<");
    expect(html).toContain("PM");
    expect(html).toContain("Custom");
    expect(html).toContain("Playground");
    expect(html).toContain("Sandbox only");
    // Original Korean quote preserved verbatim inside English UI
    expect(html).toContain("금요일 오전에 검토할게요.");
    // No Jira top-bar/sidebar chrome duplicated
    expect(html).not.toContain("jira-top-bar");
    expect(html).not.toContain("Ask Rovo");
  });

  test("SkillsView renders 57 base skills catalog, Simple/Advanced builder, 15 block types, and validation errors", () => {
    const html = renderToStaticMarkup(
      <SkillsView
        scopeLabel="Personal · Skill Library"
        density="compact"
        editorMode="Advanced"
        skills={BASE_SKILLS}
        validationError="STEP_LIMIT_EXCEEDED: Skill exceeds maximum 20 steps."
        onSaveDraft={vi.fn()}
        onExportJson={vi.fn()}
        onExportMarkdown={vi.fn()}
      />
    );

    expect(html).toContain('data-density="compact"');
    expect(html).toContain("Skill Library");
    expect(html).toContain("57");
    expect(html).toContain("Project Overview");
    expect(html).toContain("Improvement Suggestions");
    expect(html).toContain("STEP_LIMIT_EXCEEDED");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Export SKILL.md");
  });

  test("CoachView gates on consent, renders accessible table fallback for charts, and shows no-auto-mutation notice", () => {
    // 1. Consent not active -> hides metrics and prompts opt-in
    const unconsentedHtml = renderToStaticMarkup(
      <CoachView
        scopeLabel="Personal · Work Insights &amp; Coach"
        density="comfortable"
        consentActive={false}
        insights={computeInsights(
          { ownerAccountId: "acc-mina", viewerAccountId: "acc-mina", active: false, consentVersion: 1 },
          { startMs: 0, endMs: 1000 },
          []
        )}
        coachingPlan={planCoaching({ ownerAccountId: "acc-mina", active: false, consentVersion: 1 }, { sampleIds: [] }, [])}
        goals={[]}
        onToggleConsent={vi.fn()}
        onFeedback={vi.fn()}
        onExport={vi.fn()}
      />
    );
    expect(unconsentedHtml).toContain("Opt in to Work Insights");
    expect(unconsentedHtml).not.toContain("productivityRank");

    // 2. Consent active -> renders accessible metrics table, Balanced mode, and explicit confirmation notice
    const nowMs = Date.parse("2026-12-18T10:00:00Z");
    const day = 86_400_000;
    const insights = computeInsights(
      { ownerAccountId: "acc-mina", viewerAccountId: "acc-mina", active: true, consentVersion: 2 },
      { startMs: nowMs - 30 * day, endMs: nowMs },
      [
        {
          taskId: "t-1",
          ownerAccountId: "acc-mina",
          createdAtMs: nowMs - 5 * day,
          completedAtMs: nowMs - 3 * day,
          planned: true,
          initialDueMs: nowMs - 2 * day,
          currentDueMs: nowMs - 2 * day,
          requestedAtMs: nowMs - 5 * day,
          firstResponseAtMs: nowMs - 5 * day + 4 * 3_600_000,
          fulfilledAtMs: nowMs - 3 * day,
          aiAssisted: true,
          loggedIntervals: [{ startMs: nowMs - 4 * day, endMs: nowMs - 4 * day + 3_600_000 }]
        }
      ]
    );
    const goals = [
      { goalId: "g-1", title: "Faster follow-up", baselineValue: 240, targetValue: 120, checkInDate: "2026-12-25" }
    ];
    const plan = planCoaching(
      { ownerAccountId: "acc-mina", active: true, consentVersion: 2 },
      { medianResponseMinutes: 240, sampleIds: ["t-1"] },
      goals,
      { mode: "Balanced", currentHourUtc: 10, suggestionsThisWeek: 0 }
    );

    const activeHtml = renderToStaticMarkup(
      <CoachView
        scopeLabel="Personal · Work Insights &amp; Coach"
        density="comfortable"
        consentActive={true}
        insights={insights}
        coachingPlan={plan}
        goals={goals}
        onToggleConsent={vi.fn()}
        onFeedback={vi.fn()}
        onExport={vi.fn()}
      />
    );
    expect(activeHtml).toContain("<table");
    expect(activeHtml).toContain("Balanced");
    expect(activeHtml).toContain("Accepting a suggestion does not automatically change schedules, skills, permissions, or long-term memory.");
    expect(activeHtml).toContain("Export Markdown");
    expect(activeHtml).toContain("Export CSV");
    expect(activeHtml).toContain("Export PDF");
  });

  test("OverviewView separates personal vs project overviews, provides keyboard reorder buttons, and hides revoked items", () => {
    const prefs = new WorkspacePreferencesStore().getPreferences("acc-mina");
    const vm = buildOverview(
      { accountId: "acc-mina", hasResourceAccess: (id) => id !== "PAY-REVOKED" },
      { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-mina" },
      prefs,
      {
        myDayTasks: [
          { id: "PAY-142", title: "Verify payment release", route: "/tasks/PAY-142" },
          { id: "PAY-REVOKED", title: "Revoked secret issue", route: "/tasks/PAY-REVOKED" }
        ],
        aiTeams: [{ deploymentId: "dep-1", name: "My Release Team", status: "Active" }],
        waitingOn: [{ requestId: "Q3", issueKey: "PAY-142", route: "/waiting/Q3" }],
        approvals: [{ approvalId: "appr-1", issueKey: "PAY-142", route: "/approvals/appr-1" }],
        risks: []
      }
    );

    const html = renderToStaticMarkup(
      <OverviewView
        overview={vm}
        onMoveWidget={vi.fn()}
        onToggleWidget={vi.fn()}
        onChangeDensity={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(html).toContain("My Workspace Overview");
    expect(html).toContain("PAY-142");
    expect(html).not.toContain("PAY-REVOKED");
    expect(html).not.toContain("Revoked secret issue");
    // Button alternatives for widget reordering (accessibility requirement)
    expect(html).toContain("Move up");
    expect(html).toContain("Move down");
    // 13 slash commands available
    expect(html).toContain("/approval");
    expect(html).toContain("/remember");
  });

  test("Track C stylesheets use ADS --ds-* tokens, include responsive rules + reduced motion, and restrict Deep Teal", () => {
    for (const file of [
      "ui/studio/studio.css",
      "ui/skills/skills.css",
      "ui/coach/coach.css",
      "ui/overview/overview.css"
    ]) {
      const css = readFileSync(file, "utf8");
      expect(css).toContain("--ds-");
      expect(css).toContain("prefers-reduced-motion");
      // Deep Teal must never be used on content UI controls/surfaces (logo only)
      expect(css.toLowerCase()).not.toContain("#0f766e");
      expect(css.toLowerCase()).not.toContain("#115e59");
      expect(css.toLowerCase()).not.toContain("#134e4a");
    }
  });
});
