// Local-only browser rehearsal, synthetic screenshot capture, and UI/a11y audit.
// Uses built ui/dist + synthetic REL-101 fixtures from docs/submission-prep/gemini/demo-data/.
// No external network, no live Jira, no live models.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { buildOverview } from "../dist/domain/overview/index.js";
import { RevisionStore } from "../dist/forge/storage.js";
import { liveOperation } from "../dist/forge/studio-live.js";
import { StudioReportingStore } from "../dist/forge/studio-reporting.js";
import { TrackCPersistentHost } from "../dist/forge/track-c-host.js";
import { resolveSurface } from "../dist/surface.js";
import { setup, fakeJira, minaCtx, mutation, ok, TEAMS } from "./fixtures/workspace-scenario.mjs";
import { JIRA_ITEMS } from "./fixtures/my-work-scenario.mjs";

const ASSET_DIR = path.resolve("docs/submission-prep/gemini/assets/local-final");
const DEMO_DIR = path.resolve("docs/submission-prep/gemini/demo-data");
await mkdir(ASSET_DIR, { recursive: true });

// Load canonical synthetic demo fixtures
const usersFixture = JSON.parse(await readFile(path.join(DEMO_DIR, "users.json"), "utf8"));
const issuesFixture = JSON.parse(await readFile(path.join(DEMO_DIR, "issues.json"), "utf8"));
const commentsFixture = JSON.parse(await readFile(path.join(DEMO_DIR, "comments.json"), "utf8"));
const expectedFixture = JSON.parse(await readFile(path.join(DEMO_DIR, "expected-results.json"), "utf8"));

const rel101Issue = issuesFixture.issues.find((i) => i.key === "REL-101");
assert.ok(rel101Issue, "REL-101 must exist in demo-data/issues.json");
const cmtSec = commentsFixture.comments.find((c) => c.id === "CMT-101-2");
const cmtQa = commentsFixture.comments.find((c) => c.id === "CMT-101-3");
const cmtAck = commentsFixture.comments.find((c) => c.id === "CMT-101-4");
const cmtRestricted = commentsFixture.comments.find((c) => c.id === "CMT-101-5");
const cmtApprove = commentsFixture.comments.find((c) => c.id === "CMT-101-6");
const cmtWithdraw = commentsFixture.comments.find((c) => c.id === "CMT-101-7");
assert.ok(cmtSec && cmtQa && cmtAck && cmtRestricted && cmtApprove && cmtWithdraw);

// Synthetic REL-101 state machine for rehearsal: "baseline" | "approved" | "withdrawn"
let relPhase = "baseline";
let allowProjectAccess = true;
let forceFailedState = false;
let moduleKey = "docket-issue";

function buildRel101CompletionCheck() {
  const secReq = {
    id: "REQ-101-SEC",
    kind: "deliverable",
    deliverable: "Security review scan report",
    responderIds: ["Alex Rivera"],
    issueKey: "REL-101",
    state: "fulfilled",
    reasons: ["evidence_linked"],
    replyLinked: true,
    evidence: [{ quote: cmtSec.body, authorId: "Alex Rivera", createdAt: cmtSec.createdAt, relation: "fulfillment" }],
  };
  const qaReq = {
    id: "REQ-101-QA",
    kind: "deliverable",
    deliverable: "QA staging regression verification",
    responderIds: ["Jin Kim"],
    issueKey: "REL-101",
    state: "fulfilled",
    reasons: ["evidence_linked"],
    replyLinked: true,
    evidence: [{ quote: cmtQa.body, authorId: "Jin Kim", createdAt: cmtQa.createdAt, relation: "fulfillment" }],
  };
  const appReq =
    relPhase === "baseline"
      ? {
          id: "REQ-101-APP",
          kind: "approval",
          deliverable: "Final release approval",
          responderIds: ["Priya Nair"],
          issueKey: "REL-101",
          due: { date: "2026-12-22", kind: "explicit" },
          bucket: "future",
          state: "waiting",
          reasons: ["acknowledged_not_approved"],
          replyLinked: true,
          evidence: [{ quote: cmtAck.body, authorId: "Priya Nair", createdAt: cmtAck.createdAt, relation: "acknowledgement" }],
        }
      : relPhase === "approved"
        ? {
            id: "REQ-101-APP",
            kind: "approval",
            deliverable: "Final release approval",
            responderIds: ["Priya Nair"],
            issueKey: "REL-101",
            due: { date: "2026-12-22", kind: "explicit" },
            bucket: "future",
            state: "fulfilled",
            reasons: ["explicit_approval"],
            replyLinked: true,
            evidence: [{ quote: cmtApprove.body, authorId: "Priya Nair", createdAt: cmtApprove.createdAt, relation: "fulfillment" }],
          }
        : {
            id: "REQ-101-APP",
            kind: "approval",
            deliverable: "Final release approval",
            responderIds: ["Priya Nair"],
            issueKey: "REL-101",
            due: { date: "2026-12-22", kind: "explicit" },
            bucket: "future",
            state: "needs_review",
            reasons: ["approval_withdrawn"],
            replyLinked: true,
            evidence: [{ quote: cmtWithdraw.body, authorId: "Priya Nair", createdAt: cmtWithdraw.createdAt, relation: "withdrawal" }],
          };

  const label =
    relPhase === "baseline"
      ? "2/3 fulfilled · 1 waiting"
      : relPhase === "approved"
        ? "3/3 fulfilled"
        : "2/3 fulfilled · 1 needs review";

  return {
    label,
    jiraStatus: { name: rel101Issue.jiraStatus },
    sections: {
      waiting: appReq.state === "waiting" ? [appReq] : [],
      needs_review: appReq.state === "needs_review" ? [appReq] : [],
      fulfilled: appReq.state === "fulfilled" ? [secReq, qaReq, appReq] : [secReq, qaReq],
    },
  };
}

function buildRelWaitingOn() {
  if (relPhase === "approved") {
    return [
      {
        accountId: "Sam Chen",
        requests: [
          {
            id: "REQ-104-LOAD",
            kind: "deliverable",
            deliverable: "Attach staging load-test report link (REL-104)",
            responderIds: ["Sam Chen"],
            issueKey: "REL-104",
            due: { date: "2026-12-21", kind: "explicit" },
            bucket: "today",
            state: "waiting",
            reasons: ["missing_evidence"],
            replyLinked: true,
            evidence: [{ quote: "Tests ran fine on my branch.", authorId: "Sam Chen", relation: "acknowledgement" }],
          },
        ],
      },
    ];
  }
  return [
    {
      accountId: "Priya Nair",
      requests: [
        {
          id: "REQ-101-APP",
          kind: "approval",
          deliverable: "Final release approval for checkout webhook idempotency (REL-101)",
          responderIds: ["Priya Nair"],
          issueKey: "REL-101",
          due: { date: "2026-12-22", kind: "explicit" },
          bucket: "future",
          state: "waiting",
          reasons: ["acknowledged_not_approved"],
          replyLinked: true,
          evidence: [{ quote: cmtAck.body, authorId: "Priya Nair", createdAt: cmtAck.createdAt, relation: "acknowledgement" }],
        },
      ],
    },
    {
      accountId: "Sam Chen",
      requests: [
        {
          id: "REQ-104-LOAD",
          kind: "deliverable",
          deliverable: "Attach staging load-test report link (REL-104)",
          responderIds: ["Sam Chen"],
          issueKey: "REL-104",
          due: { date: "2026-12-21", kind: "explicit" },
          bucket: "today",
          state: "waiting",
          reasons: ["missing_evidence"],
          replyLinked: true,
          evidence: [{ quote: "Tests ran fine on my branch.", authorId: "Sam Chen", relation: "acknowledgement" }],
        },
      ],
    },
  ];
}

function buildRelActivity() {
  const rows = [];
  if (relPhase === "withdrawn") {
    rows.push({
      id: "act-rel-3",
      issueId: "20101",
      change: "approval_withdrawn",
      requestId: "REQ-101-APP",
      at: cmtWithdraw.createdAt,
      from: "fulfilled",
      to: "needs_review",
      policyVersion: "v1",
      resultVersion: 3,
      actor: "Priya Nair",
      reason: "Prior approval superseded after staging retry-storm alert (CMT-101-7).",
    });
  }
  if (relPhase === "approved" || relPhase === "withdrawn") {
    rows.push({
      id: "act-rel-2",
      issueId: "20101",
      change: "explicit_approval",
      requestId: "REQ-101-APP",
      at: cmtApprove.createdAt,
      from: "waiting",
      to: "fulfilled",
      policyVersion: "v1",
      resultVersion: 2,
      actor: "Priya Nair",
      reason: "Explicit release approval recorded from CMT-101-6.",
    });
  }
  rows.push({
    id: "act-rel-1",
    issueId: "20101",
    change: "acknowledged_not_approved",
    requestId: "REQ-101-APP",
    at: cmtAck.createdAt,
    from: "waiting",
    to: "waiting",
    policyVersion: "v1",
    resultVersion: 1,
    actor: "Priya Nair",
    reason: "Reply linked as acknowledgment only; explicit approval still required (CMT-101-4).",
  });
  return { items: rows, nextCursor: null, emptyState: null, canClearFilters: false };
}

// Persistent studio + workspace fixtures
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
const revisions = new RevisionStore({
  read: async (sql, args) => db.prepare(sql).get(...args),
  write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
});
const scope = { scopeType: "personal", ownerAccountId: "usr-mina", installationId: "inst-rel" };
const actor = { accountId: "usr-mina", installationId: "inst-rel" };
const host = () => new TrackCPersistentHost(revisions, { ports: { taskSnapshot: async () => ({ fingerprint: "f", tasks: [], samples: [] }) } });
const op = (name, fields = {}) =>
  liveOperation(host(), scope, actor, name, fields, async () => true, undefined, {
    reporting: new StudioReportingStore(revisions, () => Date.now()),
  });
const team = await host().saveDefinition(scope, { kind: "team", name: "Atlas Release Team", roleOrTemplateId: "TEAM-02" });
await host().publishDefinition(scope, team.definitionId, 1);

const { ws } = setup({
  jira: fakeJira(JIRA_ITEMS.slice(0, 1), () => true),
  requests: { requestsFor: async () => ({ items: [], complete: true, verifiedOrigins: [] }) },
});
ok(
  await ws.createTask(
    minaCtx,
    mutation({
      title: "Verify Q4 vendor checklist — 결제 배포 전 비공개 확인 (AI-blocked)",
      dueDate: "2026-12-22",
      estimateMinutes: 45,
    })
  )
);

const observations = {
  rehearsal: [],
  screenshots: [],
  uiChecks: [],
};

const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 850 }, colorScheme: "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const project = { id: "10420", key: "REL" };
  const issue = { id: "20101", key: "REL-101" };

  await page.exposeFunction("lookup", (payload) =>
    resolveSurface(
      {
        moduleKey,
        accountId: "usr-mina",
        cloudId: "cloud-rel",
        installContext: "ari:cloud:jira::site/cloud-rel",
        extension: { project, issue },
      },
      payload,
      {
        project: async () => (allowProjectAccess ? { ...project, canManage: true } : null),
        issue: async () => (allowProjectAccess ? { ...issue, projectId: project.id } : null),
      }
    )
  );

  await page.exposeFunction("projectCall", (payload) => {
    if (!allowProjectAccess || forceFailedState) return { ok: false, code: "NOT_AVAILABLE" };
    const { action } = payload;
    if (action === "completionCheck") return { ok: true, data: buildRel101CompletionCheck() };
    if (action === "waitingOn") return { ok: true, data: buildRelWaitingOn() };
    if (action === "activity") return { ok: true, data: buildRelActivity() };
    if (action === "settings.view") {
      return { ok: true, data: { enabled: true, paused: false, version: 1, mode: "automatic", canEdit: true, policyVersion: 1 } };
    }
    return { ok: true, data: [] };
  });

  await page.exposeFunction("studioCall", async ({ name, payload }) => {
    const { requestId, idempotencyKey, ...fields } = payload;
    if (name === "overview.get") {
      const ov = buildOverview({
        viewKind: "personal_workspace",
        scope,
        density: "Comfortable",
        widgetData: {
          my_day: { count: 1, items: [{ id: "priv-1", route: "/tasks/priv-1", title: "Verify Q4 vendor checklist" }] },
          waiting_on: {
            count: 1,
            items: [{ requestId: "REQ-101-APP", route: "/project/10420/waiting/REQ-101-APP", title: "REL-101 Final release approval (Priya Nair)" }],
          },
          approval_inbox: {
            count: 1,
            items: [{ approvalId: "apr-rel-101", route: "/approvals/apr-rel-101", title: "Follow-up draft for REL-101" }],
          },
          ai_teams: { count: 1, items: [{ title: "Atlas Release Team (Personal · Active)" }] },
        },
      });
      return { ok: true, requestId, data: ov };
    }
    try {
      if (name === "studio.list") return { ok: true, requestId, data: { items: await host().listDefinitions(scope) } };
      if (name === "studio.publish") return { ok: true, requestId, data: await host().publishDefinition(scope, fields.definitionId, fields.expectedVersion) };
      const data = await op(name, JSON.parse(JSON.stringify(fields)));
      return { ok: true, requestId, data: data ?? null };
    } catch {
      return { ok: false, requestId, code: "NOT_AVAILABLE" };
    }
  });

  await page.exposeFunction("workspaceCall", async (payload) => {
    const request = { ...payload, requestId: "finish-browser" };
    if (payload.action === "myTasks") return ws.listMyTasks(minaCtx, request);
    if (payload.action === "list") return ws.listTasks(minaCtx, request);
    if (payload.action === "teams") return { ok: true, data: { items: [{ ...TEAMS[0], name: "Atlas Release Team" }] } };
    if (payload.action === "quickAdd") return ws.quickAdd(minaCtx, request);
    return { ok: true, data: { items: [] } };
  });

  await page.exposeFunction("approvalCall", (payload) => {
    const item = {
      id: "apr-rel-101",
      status: "pending",
      action: "post_comment",
      risk: "medium",
      reason: "Request explicit release approval from Priya Nair on REL-101",
      target: { projectId: "10420", issueKey: "REL-101" },
      expiresAt: Date.now() + 3_600_000,
      requesterId: "Mina Park",
      executor: { kind: "ai", userId: "Mina Park", agentId: "Release PM" },
      visibility: "private",
      costEstimate: 0,
      revision: 1,
      version: 1,
      createdAt: Date.now() - 60_000,
      evidence: [{ sourceId: "CMT-101-4", revision: "1" }],
      claimed: false,
      history: [{ kind: "created", at: Date.now() - 60_000, revision: 1, actorId: "Mina Park" }],
      requirements: [{ id: "default", mode: "single", awaiting: ["Mina Park"], approvedBy: [], satisfied: false }],
      diff: [{ field: "comment", before: null, after: "Hi Priya, security and QA reports are linked on REL-101. Could you confirm explicit release approval?" }],
    };
    if (payload.action === "get") return { ok: true, data: { ...item, targetChanged: false, canDecide: true, canCancel: true } };
    return { ok: true, data: { items: [item], total: 1 } };
  });

  await page.exposeFunction("messengerCall", (args) => {
    if (args.functionKey === "messenger.rooms") {
      return {
        ok: true,
        rooms: [
          {
            id: "room-rel-personal",
            name: "Atlas Release Readiness (Personal)",
            kind: "team",
            scope: "personal",
            members: ["PM", "QA Engineer", "Release Manager"],
            messages: [
              { id: "m1", author: "Mina Park", text: "Check REL-101 completion status before 15:00 UTC cutover." },
              { id: "m2", author: "Release Manager", text: "REL-101 is Done in Jira, with 2/3 fulfilled (Security, QA) and 1 waiting on Priya Nair (CMT-101-4 acknowledgment only)." },
            ],
          },
        ],
      };
    }
    return { ok: true };
  });

  await page.exposeFunction("safetyCall", () => {
    const period = {
      calls: { total: 4, guardian: 0 },
      tokens: { input: 1200, output: 340, unmeasuredCalls: 0 },
      durationMs: 420,
      peakConcurrency: 1,
      held: 0,
      unresolved: 0,
      guardian: { estimated: 0, reserved: 0 },
      cost: { reserved: 0, estimated: 12, confirmed: 12, unmeasuredCalls: 0, unconfirmedCalls: 0 },
    };
    return {
      ok: true,
      data: {
        paused: false,
        version: 1,
        siteStopped: false,
        guardian: "off",
        currency: "USD",
        monthEnd: null,
        periods: { day: period, week: period, month: period },
      },
    };
  });

  await page.exposeFunction("guardianCall", () => ({
    ok: true,
    data: { effective: "off", configured: "off", gated: true, adjustable: true, version: 0, installationVersion: 1, ceiling: "alert", canManageSite: true },
  }));

  await page.exposeFunction("executionControlCall", () => ({
    ok: true,
    data: { stopped: false, stopEpoch: 0, canManage: true, version: 1 },
  }));

  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if (name !== "invoke") return { ok: false };
        if (args.functionKey === "resolveSurface") return window.lookup(args.payload);
        if (args.functionKey === "project.call") return window.projectCall(args.payload);
        if (args.functionKey === "studio.call") return window.studioCall(args.payload);
        if (args.functionKey === "workspace.call") return window.workspaceCall(args.payload);
        if (args.functionKey === "approval.call") return window.approvalCall(args.payload);
        if (["messenger.rooms", "messenger.apply"].includes(args.functionKey)) return window.messengerCall(args);
        if (args.functionKey === "safety.scope") return window.safetyCall(args.payload);
        if (args.functionKey === "guardian.preferences") return window.guardianCall(args.payload);
        if (args.functionKey === "execution.control") return window.executionControlCall(args.payload);
        return { ok: true, data: null };
      },
    };
  });

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) {
      return route.abort();
    }
    const contentType = url.pathname.endsWith(".js")
      ? "text/javascript"
      : url.pathname.endsWith(".css")
        ? "text/css"
        : "text/html";
    return route.fulfill({ body: await readFile("ui/dist" + url.pathname), contentType });
  });

  async function capture(filename, screenName, viewport, theme = "light", fixtureNote = "demo-data/issues.json (REL-101)") {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(250);
    const fullPath = path.join(ASSET_DIR, filename);
    await page.screenshot({ path: fullPath, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    observations.screenshots.push({
      filename,
      screenName,
      viewport: `${viewport.width}x${viewport.height}`,
      theme,
      fixtureNote,
      overflowPx: overflow,
    });
  }

  async function checkViewports(screenName, theme = "light") {
    for (const width of [320, 480, 768, 960, 1200]) {
      await page.setViewportSize({ width, height: 850 });
      await page.waitForTimeout(100);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
        focusableCount: document.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])').length,
        ariaLandmarks: document.querySelectorAll("main, nav, [role='region'], [role='alert'], [role='status']").length,
      }));
      observations.uiChecks.push({
        screen: screenName,
        viewport: `${width}x850`,
        theme,
        ...metrics,
      });
    }
    await page.setViewportSize({ width: 1200, height: 850 });
  }

  // --- 1. Completion Check (REL-101 baseline: Done, 2/3 fulfilled, 1 waiting, CMT-101-5 excluded) ---
  moduleKey = "docket-issue";
  relPhase = "baseline";
  await page.goto("https://docket.test/index.html");
  await page.getByText("2/3 fulfilled").waitFor();
  const baselineText = await page.locator("body").innerText();
  assert.ok(baselineText.includes("Done"), "Jira status Done visible");
  assert.ok(baselineText.includes("Security review scan report"));
  assert.ok(baselineText.includes("QA staging regression verification"));
  assert.ok(baselineText.includes("Final release approval"));
  assert.ok(!baselineText.includes("INTERNAL_ADMIN_NOTE"), "Restricted comment CMT-101-5 must be absent");
  observations.rehearsal.push({ step: "REL-101 Baseline Completion Check", observed: "2/3 fulfilled · 1 waiting; Jira Done; CMT-101-5 absent", pass: true });

  await capture("01-completion-check-rel-101.png", "Completion Check (Narrow Jira Panel)", { width: 420, height: 850 });
  await capture("03-evidence-detail-rel-101.png", "Evidence Detail (REL-101 Expanded Quotes)", { width: 1200, height: 850 });
  await checkViewports("Completion Check (docket-issue)", "light");

  // Dark mode check on Completion Check
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => document.documentElement.setAttribute("data-color-mode", "dark"));
  await checkViewports("Completion Check (docket-issue)", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => document.documentElement.removeAttribute("data-color-mode"));

  // --- 2. Waiting On (docket-project) ---
  moduleKey = "docket-project";
  await page.goto("https://docket.test/index.html");
  await page.getByRole("button", { name: "Waiting On" }).click();
  await page.getByText("Final release approval for checkout webhook idempotency").waitFor();
  observations.rehearsal.push({ step: "Waiting On (Baseline)", observed: "REQ-101-APP listed under Waiting On for Priya Nair", pass: true });
  await capture("02-waiting-on-rel.png", "Waiting On (Project REL)", { width: 1200, height: 850 });
  await checkViewports("Waiting On (docket-project)", "light");

  // --- 3. Transition A (Explicit Approval -> 3/3 fulfilled) ---
  moduleKey = "docket-issue";
  relPhase = "approved";
  await page.goto("https://docket.test/index.html");
  await page.getByText("3/3 fulfilled").waitFor();
  observations.rehearsal.push({ step: "Transition A (Explicit Approval CMT-101-6)", observed: "REL-101 transitioned to 3/3 fulfilled", pass: true });

  // --- 4. Transition B (Withdrawal -> 2/3 fulfilled · 1 needs review) + Agent Activity ---
  relPhase = "withdrawn";
  await page.goto("https://docket.test/index.html");
  await page.getByText("2/3 fulfilled · 1 needs review").waitFor();
  observations.rehearsal.push({ step: "Transition B (Withdrawal CMT-101-7)", observed: "REL-101 transitioned to 2/3 fulfilled · 1 needs review", pass: true });

  moduleKey = "docket-project";
  await page.goto("https://docket.test/index.html");
  await page.getByRole("button", { name: "Agent Activity" }).click();
  await page.getByText("Prior approval superseded after staging retry-storm alert").waitFor();
  observations.rehearsal.push({ step: "Agent Activity Audit Trail", observed: "Top entry shows withdrawal superseding prior approval (v1)", pass: true });
  await capture("04-agent-activity-rel-101.png", "Agent Activity (Approval & Withdrawal History)", { width: 1200, height: 850 });

  // --- 5. Permission Withdrawal & Failed State Check on docket-project ---
  allowProjectAccess = false;
  await page.goto("https://docket.test/index.html");
  await page.waitForTimeout(300);
  const revokedText = await page.locator("body").innerText();
  observations.uiChecks.push({
    screen: "Permission Withdrawal (docket-project)",
    viewport: "1200x850",
    theme: "light",
    observedText: revokedText.slice(0, 140).replace(/\s+/g, " "),
    leakedRel101: revokedText.includes("REQ-101-APP"),
  });
  assert.ok(!revokedText.includes("REQ-101-APP"), "Revoked view must not leak REQ-101-APP");
  allowProjectAccess = true;

  // --- 6. Global Workspace Surfaces (Overview, Messenger, Studio, My Tasks, Approval Inbox, Safety Center) ---
  moduleKey = "docket-global";
  await page.goto("https://docket.test/index.html");
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();

  const openGlobal = async (btnName) => {
    const back = page.getByRole("button", { name: "Back to workspace" });
    if (await back.count()) await back.click();
    await page.getByRole("heading", { name: "My Workspace" }).waitFor();
    await page.getByRole("button", { name: btnName }).click();
    await page.waitForTimeout(300);
  };

  // Overview
  await openGlobal("Overview");
  await capture("05-workspace-overview.png", "Workspace Overview (My Workspace)", { width: 1200, height: 850 });
  await checkViewports("Workspace Overview (docket-global)", "light");

  // Messenger
  await openGlobal("Open Messenger");
  await capture("06-messenger.png", "Messenger (Personal Scope)", { width: 1200, height: 850 });

  // Agent Studio
  await openGlobal("Studio");
  await capture("07-agent-studio.png", "Agent Studio (Atlas Release Team)", { width: 1200, height: 850 });

  // My Tasks (with long Korean + English AI-blocked task)
  await openGlobal("My Tasks");
  await capture("08-my-tasks.png", "My Tasks (Long Bilingual AI-Blocked Task)", { width: 1200, height: 850 });
  await checkViewports("My Tasks (Long Bilingual Input)", "light");

  // Approval Inbox
  await openGlobal("Approval Inbox");
  await capture("09-approval-inbox.png", "Approval Inbox (REL-101 Follow-up Draft)", { width: 1200, height: 850 });

  // Safety Center + Keyboard focus + repeated button check
  await openGlobal("Safety Center");
  await capture("10-safety-center.png", "Safety Center (Usage, Budget & Guardian Gate)", { width: 1200, height: 850 });
  await checkViewports("Safety Center (docket-global)", "light");

  // Keyboard Tab navigation check
  await page.keyboard.press("Tab");
  const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? "NONE");
  observations.uiChecks.push({
    screen: "Keyboard Navigation (Safety Center)",
    viewport: "1200x850",
    theme: "light",
    firstTabFocusTag: activeTag,
    pageErrors: pageErrors.length,
  });

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
} finally {
  await browser.close();
}

await mkdir(path.resolve("docs/qa/results/finish-local"), { recursive: true });
await writeFile(
  path.resolve("docs/qa/results/finish-local/browser-rehearsal-observations.json"),
  JSON.stringify(observations, null, 2) + "\n",
  "utf8"
);
console.log(
  JSON.stringify(
    {
      ok: true,
      rehearsalSteps: observations.rehearsal.length,
      screenshotsCaptured: observations.screenshots.length,
      uiChecksRecorded: observations.uiChecks.length,
    },
    null,
    2
  )
);
