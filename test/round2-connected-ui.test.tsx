import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { DefinitionLibrary } from "../src/domain/library/index.js";
import { computeInsights } from "../src/domain/insights/index.js";
import { planCoaching } from "../src/domain/coach/index.js";
import { buildOverview, WorkspacePreferencesStore } from "../src/domain/overview/index.js";
import { evaluateT09Usability, auditFourEntryPoints } from "../src/domain/verification/usabilityProtocol.js";
import { ConnectedStudio } from "../ui/studio/ConnectedStudio";
import { ConnectedSkills } from "../ui/skills/ConnectedSkills";
import { ConnectedKnowledgeMemory } from "../ui/knowledge/ConnectedKnowledgeMemory";
import { ConnectedCoach } from "../ui/coach/ConnectedCoach";
import { ConnectedOverview } from "../ui/overview/ConnectedOverview";
import { TrackCWorkspace } from "../ui/studio/TrackCWorkspace";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

const noopClient = new Proxy({} as TrackCBridgeClient, {
  get: () => vi.fn(async () => ({}))
});

describe("Round 2 connected Track C UI views (live controls replacing previews)", () => {
  test("ConnectedStudio enables Deploy, Advanced, Leadership, Consent, Revocation, and PM-QA Release Review preset", () => {
    const lib = new DefinitionLibrary();
    const scope = { installationId: "inst-1", scopeType: "personal" as const, ownerAccountId: "acc-mina" };
    const team = lib.createTeamFromTemplate(scope, { templateId: "TEAM-01", name: "Personal Productivity" });
    const pub = lib.publishDefinition(scope, team.definitionId, team.version);

    const html = renderToStaticMarkup(
      <ConnectedStudio
        scope="personal"
        density="comfortable"
        client={noopClient}
        initialDefinitions={[pub]}
        initialDeployments={[
          {
            deploymentId: "asgn-personal-1",
            teamDefinitionId: pub.definitionId,
            definitionVersion: 1,
            deploymentVersion: 1,
            scope,
            status: "Active",
            name: "Personal Productivity",
            leaderMode: "user_leader",
            leaderAgentId: null,
            leaderPreset: "Manager",
            members: [
              { agentId: "a-pa", roleId: "Personal Assistant", isHuman: false, groups: [] },
              { agentId: "a-wc", roleId: "Work Coach", isHuman: false, groups: [], requiresConsent: true }
            ],
            groups: [],
            aiMemberCount: 2,
            connectedProjectIds: ["proj-pay"],
            filters: {},
            agentOverrides: {},
            deployedAt: "2026-12-19T00:00:00Z",
            updatedAt: "2026-12-19T00:00:00Z"
          }
        ]}
      />
    );

    expect(html).toContain("Confirm deploy");
    expect(html).toContain("Advanced");
    expect(html).toContain("Save leadership");
    expect(html).toContain("Grant Work Coach consent");
    expect(html).toContain("Revoke deployment");
    expect(html).not.toContain("Deployment is unavailable");
  });

  test("ConnectedSkills renders live Builder, Run skill, Publish, and JSON/SKILL.md import-export without preview lock", () => {
    const html = renderToStaticMarkup(
      <ConnectedSkills
        density="compact"
        client={noopClient}
        initialSkills={[
          {
            skillId: "sk-1",
            name: "Weekly Release Audit",
            kind: "Workflow",
            inputs: [],
            outputs: [{ name: "out", type: "text" }],
            steps: [{ id: "s1", type: "Analyze", label: "Check QA links" }],
            scope: { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-mina" },
            version: 1,
            publishedVersion: 1,
            status: "Active",
            createdAt: "2026-12-19T00:00:00Z",
            updatedAt: "2026-12-19T00:00:00Z"
          }
        ]}
      />
    );

    expect(html).toContain("Save draft");
    expect(html).toContain("Run skill");
    expect(html).toContain("Export SKILL.md");
    expect(html).toContain("Import SKILL.md");
    expect(html).not.toContain("Preview only");
    expect(html).not.toContain("<fieldset disabled");
  });

  test("ConnectedKnowledgeMemory, ConnectedCoach, and ConnectedOverview render active live forms without disabled preview fieldsets", () => {
    const kmHtml = renderToStaticMarkup(
      <ConnectedKnowledgeMemory
        scope="personal"
        density="comfortable"
        client={noopClient}
        initialSources={[]}
        initialProposals={[]}
        initialMemories={[]}
      />
    );
    expect(kmHtml).toMatch(/<option[^>]*value="confluence"[^>]*disabled[^>]*>Confluence page/);
    expect(kmHtml).toContain("Connect source");
    expect(kmHtml).toContain("Propose Long-Term Memory (/remember)");
    expect(kmHtml).not.toContain("<fieldset disabled");

    const nowMs = Date.parse("2026-12-19T01:00:00Z");
    const day = 86_400_000;
    const insights = computeInsights(
      { ownerAccountId: "acc-mina", viewerAccountId: "acc-mina", active: true, consentVersion: 1 },
      { startMs: nowMs - 30 * day, endMs: nowMs },
      []
    );
    const coachHtml = renderToStaticMarkup(
      <ConnectedCoach
        density="comfortable"
        client={noopClient}
        initialState={{
          consentActive: true,
          insights,
          coachingPlan: planCoaching({ ownerAccountId: "acc-mina", active: true, consentVersion: 1 }, { sampleIds: [] }, []),
          goals: []
        }}
      />
    );
    expect(coachHtml).toContain("Coaching mode");
    expect(coachHtml).toContain("Export Markdown");
    expect(coachHtml).not.toContain("<fieldset disabled");

    const prefs = new WorkspacePreferencesStore().getPreferences("acc-mina");
    const vm = buildOverview(
      { accountId: "acc-mina", hasResourceAccess: () => true },
      { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-mina" },
      prefs,
      {}
    );
    const ovHtml = renderToStaticMarkup(
      <ConnectedOverview scope="personal" client={noopClient} initialOverview={vm} onNavigate={vi.fn()} />
    );
    expect(ovHtml).toContain("My Workspace Overview");
    expect(ovHtml).toContain("Move up");
    expect(ovHtml).not.toContain("Preview only");

    // Shared scope isolates personal-only Skills & Coach views cleanly
    const sharedCoach = renderToStaticMarkup(
      <TrackCWorkspace scope="shared" density="comfortable" page="Coach" client={noopClient} />
    );
    expect(sharedCoach).toContain("Personal workspace feature");
  });

  test("Phase 07 usability protocol tracks T09 honestly and audits all four Jira entry points + read-only fallback", () => {
    expect(evaluateT09Usability([]).status).toBe("not_measured");

    const localOnly = evaluateT09Usability(
      Array.from({ length: 5 }, (_, i) => ({
        participantId: `p-${i}`,
        identifiedUnapprovedItem: true,
        identifiedResponder: true,
        elapsedSeconds: 18,
        environment: "local_browser_harness" as const
      }))
    );
    // Local browser harness NEVER marks live Jira T09 as passed
    expect(localOnly.status).toBe("below_target");

    const livePass = evaluateT09Usability(
      Array.from({ length: 5 }, (_, i) => ({
        participantId: `live-${i}`,
        identifiedUnapprovedItem: i < 4,
        identifiedResponder: i < 4,
        elapsedSeconds: 22,
        environment: "live_jira" as const
      }))
    );
    expect(livePass.status).toBe("passed");

    const epAudit = auditFourEntryPoints([
      {
        entryPoint: "jira:globalPage",
        title: "My Workspace",
        lightThemeVerified: true,
        darkThemeVerified: true,
        viewportsVerified: [1200, 960, 768, 480],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:projectPage",
        title: "Project AI Team",
        lightThemeVerified: true,
        darkThemeVerified: true,
        viewportsVerified: [1200, 960, 768, 480],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:projectSettingsPage",
        title: "Agent Settings",
        lightThemeVerified: true,
        darkThemeVerified: true,
        viewportsVerified: [1200, 960, 768, 480],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:issuePanel",
        title: "Completion Check",
        lightThemeVerified: true,
        darkThemeVerified: true,
        viewportsVerified: [320],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "project_fallback_readonly",
        title: "Project Issue Fallback",
        lightThemeVerified: true,
        darkThemeVerified: true,
        viewportsVerified: [1200, 960, 768, 480, 320],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      }
    ]);
    expect(epAudit.allEntryPointsCovered).toBe(true);
    expect(epAudit.failures).toEqual([]);
  });
});
