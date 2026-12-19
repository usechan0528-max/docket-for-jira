// Independent isolated synthetic browser verification for the Round 6.1 Skills
// "Equip on agents" checkbox timing race (test/round61-ui-verification.mjs L183-187).
// Does NOT modify test/round61-ui-verification.mjs or application source.
// Run after `npm run build`: node test/site-gemini-skills-readiness.mjs
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { RevisionStore } from "../dist/forge/storage.js";
import { liveOperation } from "../dist/forge/studio-live.js";
import { TrackCPersistentHost } from "../dist/forge/track-c-host.js";
import { resolveSurface } from "../dist/surface.js";

const OUT_PATH = path.resolve("docs/qa/results/site-local/skills-checkbox-timing.json");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSingleAttempt({ delayMs, waitForReady }) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args),
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
  });
  const scope = { scopeType: "personal", ownerAccountId: "viewer", installationId: "install" };
  const actor = { accountId: "viewer", installationId: "install" };
  const host = () => new TrackCPersistentHost(revisions);
  const op = (name, fields = {}) =>
    liveOperation(host(), scope, actor, name, fields, async () => true);

  const agent1 = await host().saveDefinition(scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await host().publishDefinition(scope, agent1.definitionId, 1);
  const agent2 = await host().saveDefinition(scope, { kind: "agent", name: "Release QA", roleOrTemplateId: "PM" });
  await host().publishDefinition(scope, agent2.definitionId, 1);
  const skill = await op("skills.create", {
    name: "Weekly Release Check",
    kind: "Workflow",
    origin: "manual",
    steps: [
      { id: "s1", type: "Retrieve", label: "Collect permitted Jira evidence" },
      { id: "s2", type: "Output", label: "{{project}} summary as {{format}}" },
    ],
  });
  await op("skills.publish", { skillId: skill.skillId, expectedVersion: skill.version });

  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 850 } });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const project = { id: "10", key: "REL" };
    await page.exposeFunction("lookup", (payload) =>
      resolveSurface(
        {
          moduleKey: "docket-global",
          accountId: "viewer",
          cloudId: "site",
          installContext: "ari:cloud:jira::site/site",
          extension: { project },
        },
        payload,
        { project: async () => ({ ...project, canManage: true }), issue: async () => null }
      )
    );
    await page.exposeFunction("studio", async ({ name, payload }) => {
      const { requestId, idempotencyKey, ...fields } = payload;
      if (name === "skills.agents" && delayMs > 0) {
        await sleep(delayMs);
      }
      try {
        if (name === "studio.list") return { ok: true, requestId, data: { items: await host().listDefinitions(scope) } };
        const data = await op(name, JSON.parse(JSON.stringify(fields)));
        return { ok: true, requestId, data: data ?? null };
      } catch {
        return { ok: false, requestId, code: "NOT_AVAILABLE" };
      }
    });
    await page.addInitScript(() => {
      window.__bridge = {
        callBridge: async (name, args) => {
          if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
          if (name === "invoke" && args.functionKey === "studio.call") return window.studio(args.payload);
          if (name === "invoke" && args.functionKey === "workspace.call") return { ok: true, data: { items: [] } };
          if (name === "invoke" && args.functionKey === "approval.call") return { ok: true, data: { items: [], total: 0 } };
          return { ok: false };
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

    await page.goto("https://docket.test/index.html");
    await page.getByRole("heading", { name: "My Workspace" }).waitFor();

    const startMs = Date.now();
    await page.getByRole("button", { name: "Skills" }).click();
    const equip = page.locator("section", { has: page.getByRole("heading", { name: "Equip on agents" }) });
    await equip.waitFor();
    const boxes = equip.getByRole("checkbox");

    let countAtCheck;
    let passed = false;
    let equippedCount = 0;

    if (waitForReady) {
      await boxes.nth(1).waitFor({ state: "visible" });
      countAtCheck = await boxes.count();
      await boxes.nth(0).check();
      await boxes.nth(1).check();
      await equip.getByRole("button", { name: "Save agents" }).click();
      await page.getByText(/is equipped on \d agent\(s\)\. Equipping does not change any agent permission\./).waitFor();
      equippedCount = (await op("skills.agents")).agents.filter((a) => a.mounted.length === 1).length;
      passed = countAtCheck >= 2 && equippedCount >= 2 && pageErrors.length === 0;
    } else {
      // Mirrors the un-waited check in test/round61-ui-verification.mjs lines 185-187
      countAtCheck = await boxes.count();
      passed = countAtCheck >= 2 && pageErrors.length === 0;
    }

    return {
      delayMs,
      waitForReady,
      elapsedMs: Date.now() - startMs,
      checkboxCountAtAssertion: countAtCheck,
      equippedCount,
      pageErrors: pageErrors.length,
      passed,
    };
  } finally {
    await browser.close();
    db.close();
  }
}

const report = {
  environment: "local_chromium_synthetic_isolated",
  liveJiraSiteVerified: false,
  targetReference: "test/round61-ui-verification.mjs lines 183-187; ui/skills/SkillJourneys.tsx line 158",
  delayedReproRuns: [],
  readinessRegressionRuns: [],
};

// 1. Reproduce the un-waited checkbox count failure deterministically under controlled async delay
for (const delayMs of [0, 150, 300]) {
  report.delayedReproRuns.push(await runSingleAttempt({ delayMs, waitForReady: false }));
}

// 2. Verify readiness-gated regression passes across 5 repeated isolated runs (including 0ms, 150ms, 300ms delays)
for (const delayMs of [0, 0, 150, 300, 300]) {
  const run = await runSingleAttempt({ delayMs, waitForReady: true });
  assert.equal(run.passed, true, `Expected readiness-gated run to pass at delay=${delayMs}ms: ${JSON.stringify(run)}`);
  report.readinessRegressionRuns.push(run);
}

await mkdir(path.dirname(OUT_PATH), { recursive: true });
await writeFile(OUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");

const unwaitedFailures = report.delayedReproRuns.filter((r) => !r.passed).length;
const readinessPasses = report.readinessRegressionRuns.filter((r) => r.passed).length;

console.log(
  JSON.stringify(
    {
      ok: readinessPasses === report.readinessRegressionRuns.length,
      unwaitedRuns: report.delayedReproRuns.length,
      unwaitedFailures,
      readinessRuns: report.readinessRegressionRuns.length,
      readinessPasses,
    },
    null,
    2
  )
);
