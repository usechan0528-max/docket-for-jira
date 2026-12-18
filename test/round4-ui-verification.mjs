import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { resolveSurface } from "../dist/surface.js";
import { buildOverview, DEFAULT_PERSONAL_WIDGET_ORDER } from "../dist/domain/overview/index.js";
import { computeInsights } from "../dist/domain/insights/index.js";
import { planCoaching } from "../dist/domain/coach/index.js";
import { StudioResolverService } from "../dist/forge/studio-resolvers.js";

const LONG_BILINGUAL_INPUT =
  "결제 배포(KAN-1) 전 QA 회귀 검증 및 롤백 시나리오 최종 점검 — Verified billing idempotency, webhook retry backoff, and staging rollback checklist before Friday 09:00 KST cutoff.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const project = { id: "10", key: "KAN" };
  const issue = { id: "15", key: "KAN-1" };
  let admin = true;
  let moduleKey = "docket-global";
  let coachConsent = false;
  let coachAllowed = true;
  let delayResolveMs = 0;
  let delayOverviewMs = 0;
  let overviewEvidenceUnavailable = true;
  const studio = new StudioResolverService();

  await page.exposeFunction("lookup", async (payload) => {
    if (delayResolveMs > 0) await sleep(delayResolveMs);
    return resolveSurface(
      {
        moduleKey,
        accountId: "viewer",
        cloudId: "site",
        installContext: "ari:cloud:jira::site/site",
        extension: { project, issue }
      },
      payload,
      {
        project: async () => ({ ...project, canManage: admin }),
        issue: async () => ({ ...issue, projectId: project.id })
      }
    );
  });

  await page.exposeFunction("studio", async ({ name, payload }) => {
    const reqId = payload.requestId;
    if (name === "overview.get") {
      if (delayOverviewMs > 0) await sleep(delayOverviewMs);
      const base = buildOverview(
        { hasResourceAccess: (id) => id !== "HIDDEN-99" },
        moduleKey === "docket-project"
          ? { scopeType: "shared", installationId: "install", projectId: "10" }
          : { scopeType: "personal", installationId: "install", ownerAccountId: "viewer" },
        { density: "Comfortable", widgetOrder: DEFAULT_PERSONAL_WIDGET_ORDER, hiddenWidgetIds: [] },
        {
          myDayTasks: [{ id: "t1", title: LONG_BILINGUAL_INPUT }],
          aiTeams: [{ name: "Release Review Team", status: "Active" }],
          waitingOn: [],
          approvals: [],
          risks: []
        }
      );
      if (overviewEvidenceUnavailable && moduleKey === "docket-global") {
        return {
          ok: true,
          requestId: reqId,
          data: {
            ...base,
            widgets: base.widgets.map((w) =>
              w.id === "waiting_on" ? { ...w, items: [], count: 0, unavailable: true } : w
            )
          }
        };
      }
      return { ok: true, requestId: reqId, data: base };
    }
    if (name === "studio.channels.status") {
      return {
        ok: true,
        requestId: reqId,
        data: {
          inSync: false,
          stateVersion: 2,
          expectedChannelDirectoryVersion: 2,
          actualChannelDirectoryVersion: 3,
          revocationEpoch: 1,
          recoveryAction: "republish_authoritative_channels"
        }
      };
    }
    if (name === "studio.deployments" || name === "skills.list") {
      return { ok: true, requestId: reqId, data: [] };
    }
    if (name === "knowledge.list") {
      return {
        ok: true,
        requestId: reqId,
        data: [
          {
            sourceId: "doc-kan-1",
            scope: { installationId: "install", scopeType: "personal", ownerAccountId: "viewer" },
            sourceType: "markdown",
            title: "KAN-1 Release Gate",
            referenceMode: "Pinned",
            revision: "rev-1",
            syncStatus: "synced",
            connectedAt: "2026-12-19T00:00:00.000Z",
            updatedAt: "2026-12-19T00:00:00.000Z"
          }
        ]
      };
    }
    if (name === "knowledge.search") {
      return {
        ok: true,
        requestId: reqId,
        data: {
          chunks: [
            {
              chunkId: "doc-kan-1@rev-1#1",
              sourceId: "doc-kan-1",
              sourceTitle: "KAN-1 Release Gate",
              sourceType: "markdown",
              referenceMode: "Pinned",
              revision: "rev-1",
              locator: { section: "Gate" },
              quote: LONG_BILINGUAL_INPUT,
              claimType: "fact",
              untrustedData: true,
              executableInstruction: false,
              containsDirectivePattern: false
            }
          ],
          conflicts: [],
          excludedUnauthorizedCount: 0
        }
      };
    }
    if (name === "knowledge.verifyCitations") {
      return {
        ok: true,
        requestId: reqId,
        data: {
          validCount: 0,
          staleCount: 1,
          revokedCount: 0,
          deniedCount: 0,
          items: [
            {
              sourceId: "doc-kan-1",
              citedRevision: "rev-1",
              currentRevision: "rev-2",
              status: "stale",
              stale: true,
              quote: null
            }
          ]
        }
      };
    }
    if (name === "memory.list") {
      return { ok: true, requestId: reqId, data: { proposals: [], memories: [] } };
    }
    if (name === "insights.get") {
      if (!coachAllowed) return { ok: false, requestId: reqId };
      const nowMs = Date.parse("2026-12-19T03:00:00.000Z");
      const consent = { ownerAccountId: "viewer", active: coachConsent, consentVersion: coachConsent ? 1 : 0 };
      const samples = coachConsent
        ? [
            {
              taskId: "t1",
              ownerAccountId: "viewer",
              createdAtMs: nowMs - 2 * 86400000,
              completedAtMs: nowMs - 86400000,
              planned: true,
              initialDueMs: nowMs,
              currentDueMs: nowMs,
              aiAssisted: true,
              loggedIntervals: [{ startMs: nowMs - 7200000, endMs: nowMs - 3600000 }]
            }
          ]
        : [];
      const insights = computeInsights(
        { ...consent, viewerAccountId: "viewer" },
        { startMs: nowMs - 30 * 86400000, endMs: nowMs },
        samples
      );
      const coachingPlan = planCoaching(consent, { sampleIds: ["t1"], overdueCount: 0 }, []);
      return {
        ok: true,
        requestId: reqId,
        data: {
          consentActive: coachConsent,
          insights,
          coachingPlan,
          goals: [],
          evidenceSummary: coachConsent ? null : undefined
        }
      };
    }
    if (name === "insights.consent") {
      coachConsent = Boolean(payload.active);
      return { ok: true, requestId: reqId, data: { active: coachConsent, version: coachConsent ? 1 : 2 } };
    }
    return studio.invoke(
      name,
      {
        accountId: "viewer",
        cloudId: "site",
        installContext: "ari:cloud:jira::site/site",
        installation: { ari: { installationId: "install" } }
      },
      payload
    );
  });

  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
        if (name === "invoke" && args.functionKey === "studio.call") return window.studio(args.payload);
        if (name === "invoke" && args.functionKey === "project.call") {
          const { action } = args.payload;
          if (action === "settings.view") {
            return { ok: true, data: { enabled: false, paused: false, version: 1, mode: "manual", canEdit: true } };
          }
          if (action === "completionCheck") {
            return { ok: true, data: { label: "0/1 fulfilled", jiraStatus: { name: "Done" }, sections: { waiting: [] } } };
          }
          return { ok: true, data: [] };
        }
        if (name === "invoke" && args.functionKey === "workspace.call") return { ok: true, data: { items: [] } };
        if (name === "invoke" && args.functionKey === "approval.call") return { ok: true, data: { items: [], total: 0 } };
        return { ok: false };
      }
    };
  });

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) {
      return route.abort();
    }
    const body = await readFile("ui/dist" + url.pathname);
    const contentType = url.pathname.endsWith(".js")
      ? "text/javascript"
      : url.pathname.endsWith(".css")
        ? "text/css"
        : "text/html";
    return route.fulfill({ body, contentType });
  });

  const open = () => page.goto("https://docket.test/index.html");
  const button = (name) => page.getByRole("button", { name });
  const checkViewports = async (label) => {
    for (const width of [1200, 960, 768, 480, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} overflowed horizontally by ${overflow}px at ${width}px`);
    }
    await page.setViewportSize({ width: 1200, height: 850 });
  };
  const checkThemes = async (label) => {
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--ds-surface", "#191a20");
      document.documentElement.style.setProperty("--ds-text", "#f1f2f4");
    });
    const darkText = await page.locator(".docket").first().evaluate((el) => getComputedStyle(el).color);
    assert.equal(darkText, "rgb(241, 242, 244)", `${label} dark theme token failed`);
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("--ds-surface");
      document.documentElement.style.removeProperty("--ds-text");
    });
  };

  // 1. Loading state check on Global Page
  moduleKey = "docket-global";
  delayResolveMs = 180;
  const navPromise = open();
  await page.getByRole("status").filter({ hasText: /Checking access/ }).waitFor();
  await navPromise;
  delayResolveMs = 0;
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();
  await checkViewports("jira:globalPage");
  await checkThemes("jira:globalPage");

  // Density Compact/Comfortable + Keyboard dialog Escape focus restoration
  const shell = page.getByRole("main");
  assert.equal(await shell.getAttribute("data-density"), "comfortable");
  await button("Compact view").click();
  assert.equal(await shell.getAttribute("data-density"), "compact");
  await button("Compact view").click();
  assert.equal(await shell.getAttribute("data-density"), "comfortable");

  const detailsBtn = button("About this view");
  await detailsBtn.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await detailsBtn.evaluate((el) => document.activeElement === el), true, "Dialog Escape focus failed");

  // Overview: loading state -> unavailable vs empty distinction + long bilingual text
  delayOverviewMs = 160;
  await button("Overview").click();
  await page.getByRole("status").filter({ hasText: /Loading Overview/ }).waitFor();
  delayOverviewMs = 0;
  await page.getByRole("heading", { name: "My Workspace Overview" }).waitFor();
  await page.getByText("Jira evidence could not be verified. Try again later.").waitFor();
  await page.getByText("No decisions waiting for you.").waitFor();
  await page.getByText(/결제 배포\(KAN-1\)/).waitFor();
  await checkViewports("globalPage/Overview (unavailable + empty + bilingual)");
  await button("Back to workspace").click();

  // Studio: empty deployments + channel drift / interrupted-revocation warning banner
  await button("Studio").click();
  await page.getByText("No teams deployed").waitFor();
  await button("Check channels").click();
  await page.getByText(/Retry any interrupted revocation first/i).waitFor();
  await button("Restore saved channels").waitFor();
  await checkViewports("globalPage/Studio (drift warning)");
  await button("Back to workspace").click();

  // Knowledge: long Korean/English input + search + Verify citations -> Stale citation state!
  await button("Knowledge").click();
  await page.locator("#km-mem-draft").fill(LONG_BILINGUAL_INPUT);
  await page.locator("#km-search").fill("KAN-1");
  await button("Search").click();
  await page.getByText(/결제 배포\(KAN-1\)/).waitFor();
  await button("Verify citations").click();
  await page.getByText("Stale citation. Search again.").waitFor();
  await checkViewports("globalPage/Knowledge (stale citation + long bilingual input)");
  await button("Back to workspace").click();

  // Coach: Opt-in -> Jira evidence unavailable notice + accessible chart table -> Denied clears stale UI
  await button("Coach").click();
  await button("Opt in to Work Insights").click();
  await page.getByText("Jira evidence unavailable.").waitFor();
  const table = page.locator("table.coach-table");
  await table.waitFor();
  assert.ok((await table.locator('thead th[scope="col"]').count()) >= 2);
  assert.ok((await table.locator('tbody th[scope="row"]').count()) >= 1);
  await checkViewports("globalPage/Coach (unavailable + chart table)");
  await button("Back to workspace").click();

  coachAllowed = false;
  await button("Coach").click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator("table.coach-table").count(), 0, "Denied Coach leaked stale table");
  assert.equal(await page.getByText("Jira evidence unavailable.").count(), 0, "Denied Coach leaked evidence banner");
  await button("Back to workspace").click();

  // 2. Project Page
  moduleKey = "docket-project";
  await open();
  await page.getByRole("heading", { name: "Project AI Team" }).waitFor();
  await checkViewports("jira:projectPage");
  await checkThemes("jira:projectPage");

  // 3. Project Settings Page (denied -> admin retry)
  moduleKey = "docket-settings";
  admin = false;
  await open();
  await page.getByRole("alert").waitFor();
  admin = true;
  await button("Try again").click();
  await page.getByRole("heading", { name: "Agent Settings" }).waitFor();
  await checkViewports("jira:projectSettingsPage");
  await checkThemes("jira:projectSettingsPage");

  // 4. Issue Panel (320px narrow check + all 5 widths)
  moduleKey = "docket-issue";
  await open();
  await page.getByRole("heading", { name: "Completion Check" }).waitFor();
  await checkViewports("jira:issuePanel");
  await checkThemes("jira:issuePanel");

  assert.deepEqual(pageErrors, []);
  console.log(
    JSON.stringify({
      environment: "local_bridge_harness_synthetic",
      liveJiraSiteVerified: false,
      t09Status: "excluded_codegeist_2026",
      t09FabricatedParticipants: 0,
      surfaces: ["jira:globalPage", "jira:projectPage", "jira:projectSettingsPage", "jira:issuePanel"],
      widths: [1200, 960, 768, 480, 320],
      themes: ["light", "dark"],
      densities: ["comfortable", "compact"],
      statesVerified: [
        "loading",
        "empty",
        "unavailable",
        "stale_citation",
        "channel_drift_warning",
        "denied_clears_stale_ui",
        "keyboard_escape_focus_restore",
        "long_korean_english_input_and_quote",
        "accessible_chart_table"
      ]
    })
  );
} finally {
  await browser.close();
}
