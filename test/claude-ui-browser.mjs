// Local Chrome check for the final Studio, Reporting, Memory and Coach additions.
// The built UI talks to the real studio operations over an in-memory store. Jira is a stub and no model is called.
// Run after `npm run build`: node test/claude-ui-browser.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { RevisionStore } from "../dist/forge/storage.js";
import { liveOperation } from "../dist/forge/studio-live.js";
import { StudioReportingStore } from "../dist/forge/studio-reporting.js";
import { TrackCPersistentHost } from "../dist/forge/track-c-host.js";
import { resolveSurface } from "../dist/surface.js";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
const revisions = new RevisionStore({
  read: async (sql, args) => db.prepare(sql).get(...args),
  write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
});
const scope = { scopeType: "personal", ownerAccountId: "viewer", installationId: "install" };
const actor = { accountId: "viewer", installationId: "install" };
const readable = new Set(["43"]);

// Synthetic work samples: eight items, four open past their due date.
const DAY = 86_400_000;
const now = Date.now();
const samples = Array.from({ length: 8 }, (_, i) => ({ taskId: "t" + i, ownerAccountId: "viewer", createdAtMs: now - (i + 2) * DAY,
  completedAtMs: i < 4 ? null : now - DAY, planned: i % 2 === 0, initialDueMs: now - DAY, currentDueMs: now - DAY / 2,
  aiAssisted: false, loggedIntervals: [] }));
const host = () => new TrackCPersistentHost(revisions, { ports: { taskSnapshot: async () => ({ fingerprint: "f", tasks: [], samples }) } });
const op = (name, fields = {}) => liveOperation(host(), scope, actor, name, fields, async id => readable.has(id), undefined,
  { reporting: new StudioReportingStore(revisions, () => Date.now()) });

const team = await host().saveDefinition(scope, { kind: "team", name: "Release team", roleOrTemplateId: "TEAM-02" });
await host().publishDefinition(scope, team.definitionId, 1);

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const pageErrors = [];
  page.on("pageerror", err => pageErrors.push(err.message));
  const project = { id: "10", key: "KAN" };

  await page.exposeFunction("lookup", payload => resolveSurface(
    { moduleKey: "docket-global", accountId: "viewer", cloudId: "site", installContext: "ari:cloud:jira::site/site",
      extension: { project } },
    payload,
    { project: async () => ({ ...project, canManage: true }), issue: async () => null }
  ));
  await page.exposeFunction("studio", async ({ name, payload }) => {
    const { requestId, idempotencyKey, ...fields } = payload;
    try {
      if (name === "studio.list") return { ok: true, requestId, data: { items: await host().listDefinitions(scope) } };
      if (name === "studio.publish")
        return { ok: true, requestId, data: await host().publishDefinition(scope, fields.definitionId, fields.expectedVersion) };
      const data = await op(name, JSON.parse(JSON.stringify(fields)));
      return { ok: true, requestId, data: data ?? null };
    } catch (error) {
      const text = String(error?.message ?? "");
      return { ok: false, requestId, code: text.startsWith("DUPLICATE_NAME") ? "DUPLICATE_NAME" : "NOT_AVAILABLE" };
    }
  });
  await page.addInitScript(() => {
    window.__bridge = { callBridge: async (name, args) => {
      if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
      if (name === "invoke" && args.functionKey === "studio.call") return window.studio(args.payload);
      if (name === "invoke" && args.functionKey === "workspace.call") return { ok: true, data: { items: [] } };
      if (name === "invoke" && args.functionKey === "approval.call") return { ok: true, data: { items: [], total: 0 } };
      return { ok: false };
    } };
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
    const contentType = url.pathname.endsWith(".js") ? "text/javascript" : url.pathname.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ body: await readFile("ui/dist" + url.pathname), contentType });
  });
  const fits = async label => {
    for (const width of [1200, 768, 480, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const widest = overflow <= 0 ? "" : await page.evaluate(() => [...document.querySelectorAll("body *")]
        .filter(el => el.getBoundingClientRect().right > window.innerWidth + 1 && ![...el.children].some(c => c.getBoundingClientRect().right > window.innerWidth + 1))
        .slice(0, 4).map(el => `${el.tagName.toLowerCase()}#${el.id}.${el.className} "${(el.textContent ?? "").slice(0, 40)}"`).join(" | "));
      assert.ok(overflow <= 0, `${label} overflowed by ${overflow}px at ${width}px: ${widest}`);
    }
    await page.setViewportSize({ width: 1200, height: 850 });
  };
  const open = async name => {
    const back = page.getByRole("button", { name: "Back to workspace" });
    if (await back.count()) await back.click();
    await page.getByRole("heading", { name: "My Workspace" }).waitFor();
    await page.getByRole("button", { name }).click();
  };
  await page.goto("https://docket.test/index.html");
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();

  // --- Studio: groups, export, import ----------------------------------------------------------
  await open("Studio");
  const saved = page.locator("#connected-saved-def");
  await saved.waitFor();
  await saved.selectOption(team.definitionId);
  const squad = page.getByRole("region", { name: "Manage Release team" });
  await squad.getByLabel("Group name").fill("Verification");
  await squad.getByRole("button", { name: "Add group" }).click();
  await squad.getByRole("heading", { name: "Groups (1)" }).waitFor();
  await squad.getByRole("button", { name: /Export/ }).click();
  const exported = await squad.locator("#def-exported").inputValue();
  assert.equal(JSON.parse(exported).schemaVersion, "docket.definition.v1");
  assert.doesNotMatch(exported, /accountId|installationId|viewer/, "An export carries no owner or site identity");

  const importer = page.getByRole("form", { name: "Import a definition" });
  await importer.getByLabel("Exported definition (JSON)").fill(exported);
  await importer.getByRole("button", { name: "Import as draft" }).click();
  await importer.getByRole("alert").waitFor();     // same name: refused with a visible reason
  await importer.getByLabel(/Name \(optional/).fill("Release team (copy)");
  await importer.getByRole("button", { name: "Import as draft" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("#connected-saved-def option")].some(o => o.textContent.includes("Release team (copy)")));
  const copy = (await host().listDefinitions(scope)).find(d => d.name === "Release team (copy)");
  assert.equal(copy.status, "Draft", "An imported definition is never published by the import");
  // Not valid JSON is refused, and nothing is created.
  await importer.getByLabel("Exported definition (JSON)").fill("{\"schemaVersion\":\"other\"}");
  await importer.getByRole("button", { name: "Import as draft" }).click();
  await importer.getByRole("alert").waitFor();
  assert.equal((await host().listDefinitions(scope)).length, 2);
  await fits("Studio definitions");

  // --- Studio: reporting settings ---------------------------------------------------------------
  const reporting = page.getByRole("region", { name: "Reporting", exact: true });
  await reporting.scrollIntoViewIfNeeded();
  await reporting.getByLabel("Do not repeat the same report within (minutes)").fill("45");
  await reporting.getByRole("button", { name: "Save reporting settings" }).click();
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 40; i++) {
      if ((await op("reports.settings.get")).settings.duplicateWindowMinutes === 45) return;
      await page.waitForTimeout(100);
    }
    throw Error("Reporting settings were not saved");
  });
  const trial = reporting.getByRole("form", { name: "Try a report" });
  await trial.getByRole("button", { name: "Show where it goes" }).click();
  await trial.getByRole("status").waitFor();
  await fits("Reporting settings");

  // --- Knowledge & Memory: lifetime, search, history ---------------------------------------------
  await open("Knowledge");
  await page.getByLabel("Project ID for project memory").fill("43");
  await page.getByLabel("Preference to remember").fill("Lead release summaries with three bullets");
  await page.getByRole("button", { name: "Preview memory" }).click();
  await page.getByLabel("Keep an approved memory for").selectOption("7");
  const proposals = page.locator('[aria-label="Pending memory proposals"]');
  await proposals.getByRole("button", { name: "Approve (Project only)" }).click();
  await page.getByText("Approved memory (project_only).").waitFor();
  const kept = (await op("memory.list", { projectId: "43" })).memories[0];
  assert.ok(kept.expiresAtMs > Date.now() + 6 * DAY && kept.expiresAtMs < Date.now() + 8 * DAY, "The chosen lifetime is stored");

  const finder = page.getByRole("region", { name: "Find and review memory" });
  await finder.getByLabel("Search this agent's active memory").fill("bullets");
  await finder.getByRole("button", { name: "Find memory" }).click();
  await finder.getByRole("list", { name: "Memory search results" }).getByText("Lead release summaries with three bullets").waitFor();
  await finder.getByLabel("Search this agent's active memory").fill("nothing like this");
  await finder.getByRole("button", { name: "Find memory" }).click();
  await finder.getByText("No active memory matches.").waitFor();
  await finder.getByRole("button", { name: "Show memory history" }).click();
  await finder.getByRole("list", { name: "Memory history" }).getByText(/Active/).waitFor();
  // Losing the project removes its memory from search and history.
  readable.delete("43");
  await finder.getByRole("button", { name: "Show memory history" }).click();
  await finder.getByText("No memory has been saved for this agent.").waitFor();
  readable.add("43");
  await fits("Knowledge and Memory");

  // --- Coach: opt in, brief, settings, withdrawal --------------------------------------------------
  await open("Coach");
  await page.getByRole("button", { name: "Opt in to Work Insights" }).click();
  const brief = page.getByRole("region", { name: "Coach brief" });
  await brief.getByRole("heading", { name: "What the last 30 days show" }).waitFor();
  await brief.getByText("Based on 8 of your own items.").waitFor();
  await brief.getByRole("list", { name: "Observations" }).getByText("4 of 8 items are open past their current due date.").waitFor();
  await brief.getByText(/Inference · low confidence/).first().waitFor();
  await brief.getByRole("list", { name: "Recommendations" }).getByText("Scheduling", { exact: true }).waitFor();
  assert.equal(await page.getByText(/rank|leaderboard|percentile/i).count(), 0, "Nothing ranks the person");

  const settings = page.getByRole("form", { name: "Coach frequency and quiet hours" });
  await settings.getByLabel("How often the coach may suggest something").selectOption("Custom");
  await settings.getByLabel("Suggestions per week").fill("2");
  await settings.getByLabel("Stay quiet during set hours").check();
  await settings.getByRole("button", { name: "Save coach settings" }).click();
  await page.getByText("Coach settings saved.").waitFor();
  await page.getByText("Mode: Custom (cap 2/week)").waitFor();
  assert.deepEqual((await op("coach.brief")).settings, { mode: "Custom", customWeeklyCap: 2, quietHoursUtc: { startHour: 22, endHour: 7 } });
  await fits("Coach");

  await page.getByRole("button", { name: "Revoke consent", exact: true }).click();
  await page.getByText("removes your goals, coach settings, feedback and pending coach proposals").waitFor();
  await page.getByRole("button", { name: "Revoke now", exact: true }).click();
  await page.getByText(/Consent revoked\. Coaching stopped/).waitFor();
  assert.equal(await page.getByRole("region", { name: "Coach brief" }).count(), 0);
  assert.deepEqual(await op("coach.brief"), { status: "consent_required" });
  await fits("Coach without consent");

  assert.deepEqual(pageErrors, [], "No page errors");
  console.log("claude-ui-browser: all checks passed");
} finally {
  await browser.close();
}
