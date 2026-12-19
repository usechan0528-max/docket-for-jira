// Local Chrome check for the Round 6.1 Studio, Memory and Skills journeys.
// The built UI talks to the real studio operations over an in-memory store. Jira is a stub and no model is called.
// Run after `npm run build`: node test/round61-ui-verification.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { RevisionStore } from "../dist/forge/storage.js";
import { liveOperation } from "../dist/forge/studio-live.js";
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
const host = () => new TrackCPersistentHost(revisions);
const readable = new Set(["43"]);

// Seed: one published team, one published agent, one published skill.
const team = await host().saveDefinition(scope, { kind: "team", name: "Release team", roleOrTemplateId: "TEAM-02" });
await host().publishDefinition(scope, team.definitionId, 1);
const agent = await host().saveDefinition(scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
await host().publishDefinition(scope, agent.definitionId, 1);
const op = (name, fields = {}) => liveOperation(host(), scope, actor, name, fields, async id => readable.has(id));
const skill = await op("skills.create", { name: "Weekly Release Check", kind: "Workflow", origin: "manual", steps: [
  { id: "s1", type: "Retrieve", label: "Collect permitted Jira evidence" },
  { id: "s2", type: "Output", label: "{{project}} summary as {{format}}" }] });
await op("skills.publish", { skillId: skill.skillId, expectedVersion: skill.version });

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const pageErrors = [];
  page.on("pageerror", err => pageErrors.push(err.message));
  const project = { id: "10", key: "KAN" };
  const calls = [];

  await page.exposeFunction("lookup", payload => resolveSurface(
    { moduleKey: "docket-global", accountId: "viewer", cloudId: "site", installContext: "ari:cloud:jira::site/site",
      extension: { project } },
    payload,
    { project: async () => ({ ...project, canManage: true }), issue: async () => null }
  ));
  await page.exposeFunction("studio", async ({ name, payload }) => {
    // Exercise the loading state before the agent checkboxes arrive.
    if (name === "skills.agents") await new Promise(resolve => setTimeout(resolve, 150));
    const { requestId, idempotencyKey, ...fields } = payload;
    calls.push(name);
    try {
      if (name === "studio.list") return { ok: true, requestId, data: { items: await host().listDefinitions(scope) } };
      if (name === "studio.publish")
        return { ok: true, requestId, data: await host().publishDefinition(scope, fields.definitionId, fields.expectedVersion) };
      const data = await op(name, JSON.parse(JSON.stringify(fields)));
      return { ok: true, requestId, data: data ?? null };
    } catch {
      return { ok: false, requestId, code: "NOT_AVAILABLE" };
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
      assert.ok(overflow <= 0, `${label} overflowed by ${overflow}px at ${width}px`);
    }
    await page.setViewportSize({ width: 1200, height: 850 });
  };
  const confirm = async (trigger, confirmLabel, within = page) => {
    await within.getByRole("button", { name: trigger, exact: true }).click();
    await page.getByRole("button", { name: confirmLabel, exact: true }).click();
  };

  const open = async name => {
    const back = page.getByRole("button", { name: "Back to workspace" });
    if (await back.count()) await back.click();
    await page.getByRole("heading", { name: "My Workspace" }).waitFor();
    await page.getByRole("button", { name }).click();
  };
  await page.goto("https://docket.test/index.html");
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();

  // --- Studio: edit an agent, compare and restore versions -------------------------------------
  await open("Studio");
  const saved = page.locator("#connected-saved-def");
  await saved.waitFor();
  await saved.selectOption(agent.definitionId);
  const manage = page.getByRole("region", { name: "Manage Release PM" });
  await manage.getByText("Agent · v1 · Active").waitFor();
  await manage.getByLabel("Instructions").fill("Lead with release risks.");
  await manage.getByRole("button", { name: "Save as draft v2" }).click();
  await page.getByText('Saved "Release PM" as draft v2. Publish it to use it.').waitFor();
  await manage.getByText("Agent · v2 · Draft · v1 is published").waitFor();
  await manage.getByRole("button", { name: "Compare versions" }).click();
  await manage.getByText("v2 · Draft · changed: instructions").waitFor();
  await manage.getByRole("button", { name: "Restore v1" }).click();
  await page.getByText("Restored v1 as draft v3.").waitFor();
  assert.notEqual(await manage.getByLabel("Instructions").inputValue(), "Lead with release risks.");

  // A copy starts unpublished and a duplicate name is refused with a visible reason.
  await manage.getByLabel("Name for a copy").fill("release pm");
  await manage.getByRole("button", { name: "Duplicate" }).click();
  await manage.getByRole("alert").getByText(/Not saved/).waitFor();
  await manage.getByLabel("Name for a copy").fill("Release PM (EU)");
  await manage.getByRole("button", { name: "Duplicate" }).click();
  await page.getByText('Created "Release PM (EU)" as an unpublished copy.').waitFor();

  // --- Studio: place an agent in the team, then remove the AI leader ----------------------------
  await saved.selectOption(team.definitionId);
  const squad = page.getByRole("region", { name: "Manage Release team" });
  await squad.getByLabel("Add a published agent").selectOption(agent.definitionId);
  await squad.getByRole("button", { name: "Place in team" }).click();
  await page.getByText("Agent placed. Publish and redeploy to apply it.").waitFor();
  await squad.getByText("Team · v2 · Draft · v1 is published").waitFor();
  // The unpublished copy is not offered.
  assert.equal(await squad.locator("#def-place option", { hasText: "Release PM (EU)" }).count(), 0);
  const leaderRow = squad.locator("li", { hasText: "AI leader" });
  await confirm("Remove", "Remove member", leaderRow);
  await page.getByText("Member removed. The AI leader left, so you lead this team until you name a new leader.").waitFor();
  assert.equal(await squad.locator("li", { hasText: "AI leader" }).count(), 0);
  // An agent placed in a team cannot be removed.
  await saved.selectOption(agent.definitionId);
  await confirm("Remove agent", "Remove permanently", manage);
  await manage.getByRole("alert").getByText(/Not saved/).waitFor();
  assert.equal((await host().listDefinitions(scope)).some(d => d.definitionId === agent.definitionId), true);
  await fits("Studio");

  // --- Knowledge & Memory: propose, approve for one project, disable, re-enable -------------------
  await open("Knowledge");
  await page.getByLabel("Preference to remember").fill("Lead release summaries with three bullets");
  await page.getByRole("button", { name: "Preview memory" }).click();
  const proposals = page.locator('[aria-label="Pending memory proposals"]');
  await proposals.getByText("You asked PM agent to remember this").waitFor();
  assert.equal(await proposals.getByRole("button", { name: "Approve (Project only)" }).isDisabled(), true,
    "Project approval needs a project first");
  await page.getByLabel("Project ID for project memory").fill("43");
  await proposals.getByText("Save this preference for project 43 only?").waitFor();
  await proposals.getByRole("button", { name: "Approve (Project only)" }).click();
  await page.getByText("Approved memory (project_only).").waitFor();
  const memories = page.getByRole("list", { name: "Approved memories" });
  await memories.getByText("Approved · v1").waitFor();
  await memories.getByRole("button", { name: "Disable", exact: true }).click();
  await memories.getByText("Disabled memory").waitFor();
  await memories.getByRole("button", { name: "Re-enable" }).click();
  await page.getByText("Memory re-enabled.").waitFor();
  await memories.getByText("Lead release summaries with three bullets").waitFor();
  await memories.getByText("Re-enabled · v1").waitFor();

  // Agent-common is a separate, confirmed choice and refuses identifiers.
  await page.getByLabel("Preference to remember").fill("For PAY-142 ping mina@example.com first");
  await page.getByRole("button", { name: "Preview memory" }).click();
  await confirm("Approve (Agent common)", "Save for all projects", proposals);
  await page.getByText(/Not saved\. Agent-common memory cannot contain names, issue keys, links, IDs or quoted source text/).waitFor();
  assert.equal((await op("memory.list", {})).memories.length, 0, "Nothing was saved as agent-common memory");
  // Losing the project hides the project memory on the next load.
  readable.delete("43");
  await page.getByRole("button", { name: "Load memories" }).click();
  await page.getByText("Docket is unavailable. Check your access and try again.").waitFor();
  assert.equal(await page.getByText("Lead release summaries with three bullets").count(), 0);
  readable.add("43");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByLabel("Preference to remember").waitFor();
  await fits("Knowledge and Memory");

  // --- Skills: equip the published skill on two agents -----------------------------------------
  await open("Skills");
  const equip = page.locator("section", { has: page.getByRole("heading", { name: "Equip on agents" }) });
  const boxes = equip.getByRole("checkbox");
  await boxes.nth(1).waitFor({ state: "visible" });
  assert.ok(await boxes.count() >= 2, "Both saved agents are offered");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await equip.getByRole("button", { name: "Save agents" }).click();
  await page.getByText(/is equipped on \d agent\(s\)\. Equipping does not change any agent permission\./).waitFor();
  const mounted = (await op("skills.agents")).agents.filter(a => a.mounted.length === 1);
  assert.ok(mounted.length >= 2, "The skill is equipped on two agents");
  await page.getByRole("region", { name: "Share or delete a skill" }).waitFor();
  await fits("Skills");

  for (const name of ["studio.edit", "studio.versions", "studio.restore", "studio.duplicate", "studio.members", "studio.remove",
    "memory.agents", "memory.enable", "skills.mount"]) assert.ok(calls.includes(name), `${name} was not exercised`);
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ check: "round61-studio-memory-skills-ui", environment: "local_bridge_harness_synthetic", passed: true }));
} finally {
  await browser.close();
}
