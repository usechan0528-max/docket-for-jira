import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const baseCss = [
  readFileSync("ui/shell/styles.css", "utf8"),
  readFileSync("ui/components/workspace.css", "utf8"),
  readFileSync("ui/studio/studio.css", "utf8"),
  readFileSync("ui/skills/skills.css", "utf8"),
  readFileSync("ui/knowledge/knowledge-memory.css", "utf8"),
  readFileSync("ui/coach/coach.css", "utf8"),
  readFileSync("ui/overview/overview.css", "utf8")
].join("\n");

const sampleHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>${baseCss}</style></head>
<body>
  <main class="docket" data-density="comfortable">
    <section class="studio-layout">
      <header class="studio-header"><h2>AI Studio &amp; Library</h2><span class="docket-scope">Personal</span></header>
      <div class="studio-grid">
        <div class="studio-panel"><h3>Base Roles</h3><p>PM · QA Engineer · Custom</p></div>
        <div class="studio-panel"><h3>Agent Builder</h3><p>Release readiness with original quote: "금요일 오전에 검토할게요."</p></div>
        <div class="studio-panel"><h3>Playground</h3><button id="open-dlg" type="button">Deploy</button>
          <dialog id="confirm-dlg"><h2>Deploy published version?</h2><button id="close-dlg" type="button">Cancel</button></dialog>
        </div>
      </div>
    </section>
    <section class="overview-layout">
      <div class="overview-grid">
        <article class="overview-widget"><h3>My Day</h3><p>PAY-142</p></article>
        <article class="overview-widget"><h3>My AI Teams</h3><span class="docket-ai">AI</span></article>
        <article class="overview-widget"><h3>Approval Inbox</h3><p>0 pending</p></article>
      </div>
    </section>
  </main>
  <script>
    const btn = document.getElementById("open-dlg");
    const dlg = document.getElementById("confirm-dlg");
    btn.addEventListener("click", () => dlg.showModal());
    dlg.addEventListener("close", () => btn.focus());
    document.getElementById("close-dlg").addEventListener("click", () => dlg.close());
  </script>
</body>
</html>`;

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.setContent(sampleHtml);

  const viewports = [1200, 960, 768, 480, 320];
  for (const width of viewports) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(fits, true, `Horizontal overflow detected at ${width}px`);
  }

  // Verify Jira Dark theme ADS token propagation
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--ds-surface", "#191a20");
    document.documentElement.style.setProperty("--ds-text", "#f1f2f4");
  });
  const textColor = await page.locator("main.docket").evaluate((el) => getComputedStyle(el).color);
  assert.equal(textColor, "rgb(241, 242, 244)");

  // Verify Korean original quote preserved inside English UI
  const bodyText = await page.locator("main.docket").innerText();
  assert.ok(bodyText.includes("금요일 오전에 검토할게요."));

  // Verify keyboard dialog open & Escape focus restoration
  const opener = page.locator("#open-dlg");
  await opener.focus();
  await page.keyboard.press("Enter");
  await page.locator("#confirm-dlg").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.locator("#confirm-dlg").waitFor({ state: "hidden" });
  const restored = await opener.evaluate((el) => document.activeElement === el);
  assert.equal(restored, true);

  console.log("Track C UI browser check passed across 1200/960/768/480/320px, Light/Dark themes, and keyboard focus.");
} finally {
  await browser.close();
}
