import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { resolveSurface } from "../dist/surface.js";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const project = { id: "10", key: "PAY" };
  const issue = { id: "15", key: "PAY-42" };
  let admin = true;
  let moduleKey = "docket-project";
  await page.exposeFunction("lookup", payload => resolveSurface({
    moduleKey, accountId: "viewer", cloudId: "site", installContext: "ari:cloud:jira::site/site",
    extension: { project, issue }
  }, payload, {
    project: async () => ({ ...project, canManage: admin }),
    issue: async () => ({ ...issue, projectId: project.id })
  }));
  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
      }
    };
  });
  // Serve the production build entirely in memory, without a Forge session.
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname))
      return route.abort();
    const body = await readFile("ui/dist" + url.pathname);
    const contentType = url.pathname.endsWith(".js") ? "text/javascript" :
      url.pathname.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ body, contentType });
  });
  const open = () => page.goto("https://docket.test/index.html");
  const button = name => page.getByRole("button", { name });
  const heading = name => page.getByRole("heading", { name }).waitFor();
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth));
  await open();
  await heading("Project AI Team");
  const shell = page.getByRole("main");
  assert.equal(await shell.getAttribute("data-density"), "comfortable");
  await button("Compact view").click();
  assert.equal(await shell.getAttribute("data-density"), "compact");
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty("--ds-surface", "#191a20");
    style.setProperty("--ds-text", "#f1f2f4");
  });
  assert.equal(await shell.evaluate(node => getComputedStyle(node).color), "rgb(241, 242, 244)");
  const details = button("About this view");
  await details.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await details.evaluate(node => document.activeElement === node));
  await button("Agent Settings").click();
  await heading("Agent Settings");
  admin = false;
  await button("Back to project").click();
  await heading("Project AI Team");
  assert.equal(await button("Agent Settings").count(), 0);
  await page.setViewportSize({ width: 320, height: 480 });
  await fits();
  await page.getByLabel("Issue key").fill("pay-42");
  await button("Open issue check").click();
  await heading("Completion Check");
  const fallback = await page.getByRole("region").innerText();
  await fits();
  // A revalidated context cannot inherit an open issue from the previous context.
  moduleKey = "docket-global";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await heading("My Workspace");
  assert.equal(await page.getByText("PAY-42").count(), 0);
  moduleKey = "docket-issue";
  await open();
  await heading("Completion Check");
  assert.equal(await page.getByRole("region").innerText(), fallback);
  moduleKey = "docket-settings";
  await open();
  await page.getByRole("alert").waitFor();
  admin = true;
  await button("Try again").click();
  await heading("Agent Settings");
  moduleKey = "docket-global";
  await open();
  await heading("My Workspace");
  assert.deepEqual(errors, []);
  console.log("Four entry points, permission changes and narrow panel fallback passed.");
} finally {
  await browser.close();
}
