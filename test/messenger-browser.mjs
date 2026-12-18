import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "vite";
import { chromium } from "playwright-core";

// This test-only entry point and all of its assets stay in memory.
const { output } = await build({
  configFile: false, publicDir: false, logLevel: "error",
  build: {
    write: false,
    rolldownOptions: { input: resolve("test/fixtures/messenger.tsx") }
  }
});
const files = new Map(output.map(asset => ["/" + asset.fileName, asset]));
const entry = output.find(asset => asset.type === "chunk" && asset.isEntry);
const styles = output.filter(asset => asset.fileName.endsWith(".css"))
  .map(asset => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
const html = `<!doctype html><meta charset="utf-8">${styles}
  <div id="root"></div><script type="module" src="/${entry.fileName}"></script>`;

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: "UTC" });
  const actions = [];
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("recordAction", (...args) => { actions.push(args); });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://messenger.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    const file = files.get(url.pathname);
    if (!file) return route.abort();
    return file.type === "chunk"
      ? route.fulfill({ contentType: "text/javascript", body: file.code })
      : route.fulfill({ contentType: "text/css", body: file.source });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const draft = field("Message");
  await page.goto("https://messenger.test/");
  await draft.waitFor();
  const columns = await page.locator(".messenger-grid > *").evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().x));
  assert.equal(columns.length, 3);
  assert.ok(columns[0] < columns[1] && columns[1] < columns[2]);
  assert.equal(await field("Message detail").inputValue(), "Progress");
  await field("Message detail").selectOption("Summary");
  await button("View thread").click();
  await page.getByText("Private evidence").waitFor();
  await button("Reply").click();
  await field("Command").selectOption("/task");
  await field("Mention").selectOption("@QA");
  await field("Attach reference").selectOption("a1");
  await field("Schedule delivery").fill("2099-01-01T12:30");
  await page.getByText("Scheduled commands are delivered as text only.").waitFor();
  await button("Schedule").click();
  await button("Send").waitFor();
  assert.deepEqual(actions[0], ["account-1", "team", {
    type: "send", message: {
      text: "/task @QA", threadId: "m1", quoteId: undefined, sendAt: Date.parse("2099-01-01T12:30Z"),
      refs: [{ id: "a1", kind: "attachment" }]
    }
  }]);
  await draft.fill("/approval hidden module");
  assert.ok(await button("Send").isDisabled());
  await field("Forward to").selectOption("project");
  await button("Review").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Alex/).waitFor();
  await button("Cancel").click();
  assert.equal(actions.length, 1);
  await button("Review").click();
  await button("Forward").click();
  await page.waitForFunction(() => !document.querySelector('fieldset[disabled]'));
  assert.deepEqual(actions[1], ["account-1", "team", {
    type: "forward", messageId: "m1", destinationId: "project", recipients: ["a"], excerpt: "Review requested"
  }]);
  await draft.fill("Draft secret");
  await button("Project room").click();
  assert.equal(await draft.inputValue(), "");
  assert.doesNotMatch(await page.locator("body").textContent(), /Private evidence|Internal report/);
  await draft.fill("Project draft");
  await button("Reconnect").click();
  assert.equal(await draft.inputValue(), "");
  await page.setViewportSize({ width: 320, height: 640 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button("Revoke").click();
  await page.getByText("Select an available conversation.").waitFor();
  assert.equal(await draft.count(), 0);
  assert.doesNotMatch(await page.locator("body").textContent(), /Project room|Private evidence|Internal report/);
  assert.deepEqual(errors, []);
  console.log("Messenger browser checks passed: three columns, thread, scheduling, access, scope reset, narrow layout.");
} finally {
  await browser.close();
}
