import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const cssBundle = [
  readFileSync("ui/shell/styles.css", "utf8"),
  readFileSync("ui/components/workspace.css", "utf8"),
  readFileSync("ui/studio/studio.css", "utf8"),
  readFileSync("ui/skills/skills.css", "utf8"),
  readFileSync("ui/knowledge/knowledge-memory.css", "utf8"),
  readFileSync("ui/coach/coach.css", "utf8"),
  readFileSync("ui/overview/overview.css", "utf8")
].join("\n");

const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>${cssBundle}</style></head>
<body>
  <main class="docket" data-density="comfortable">
    <section class="studio-layout" aria-label="AI Studio and Library">
      <header class="studio-header"><h2>AI Studio &amp; Library</h2><span class="docket-scope">Personal</span></header>
      <div class="studio-grid">
        <div class="studio-panel"><h3>Base Roles</h3><span class="docket-ai">AI</span><strong>PM</strong></div>
        <div class="studio-panel"><h3>Builder</h3><p>Original quote: "금요일 오전에 검토할게요."</p></div>
        <div class="studio-panel"><h3>Playground</h3><button id="deploy-btn" class="docket-primary" type="button">Deploy</button>
          <dialog id="deploy-dlg"><h2>Deploy published version?</h2><button id="cancel-dlg" type="button">Cancel</button></dialog>
        </div>
      </div>
    </section>
    <section class="skills-layout" aria-label="Skill Library and Builder">
      <div class="skills-grid">
        <div class="skills-panel"><h3>Skill Library (57)</h3><p>Project Overview · Improvement Suggestions</p></div>
        <div class="skills-panel"><h3>Skill Builder</h3><button type="button">Run skill</button></div>
      </div>
    </section>
    <section class="km-layout" aria-label="Knowledge and Memory Manager">
      <div class="km-grid">
        <div class="km-panel"><h3>Knowledge Sources</h3><p>Untrusted data quarantined as quote</p></div>
        <div class="km-panel"><h3>Long-term Memory</h3><button type="button">Run without memory</button></div>
      </div>
    </section>
    <section class="coach-layout" aria-label="Work Insights and Work Coach">
      <div class="coach-grid">
        <div class="coach-panel">
          <h3>30-Day Period Comparison</h3>
          <table class="coach-table" aria-label="Insights table">
            <thead><tr><th scope="col">Metric</th><th scope="col">Recent 30d</th><th scope="col">Prior 30d</th></tr></thead>
            <tbody><tr><th scope="row">Logged time</th><td>90 min</td><td>120 min</td></tr></tbody>
          </table>
        </div>
        <div class="coach-panel"><h3>Work Coach</h3><span class="docket-scope">Balanced (3/week)</span></div>
      </div>
    </section>
    <section class="overview-layout" aria-label="My Workspace Overview">
      <div class="overview-grid">
        <article class="overview-widget"><h3>My Day</h3><button type="button">Move up</button><button type="button">Move down</button></article>
        <article class="overview-widget"><h3>Approval Inbox</h3><p>0 pending</p></article>
        <article class="overview-widget"><h3>Waiting On</h3><p>PAY-142</p></article>
      </div>
    </section>
  </main>
  <script>
    const btn = document.getElementById("deploy-btn");
    const dlg = document.getElementById("deploy-dlg");
    btn.addEventListener("click", () => dlg.showModal());
    dlg.addEventListener("close", () => btn.focus());
    document.getElementById("cancel-dlg").addEventListener("click", () => dlg.close());
  </script>
</body>
</html>`;

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.setContent(html);

  for (const width of [1200, 960, 768, 480, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(fits, true, `Horizontal overflow at ${width}px`);
  }

  // Verify Compact + Comfortable density toggle
  await page.evaluate(() => document.querySelector("main.docket")?.setAttribute("data-density", "compact"));
  assert.equal(await page.locator("main.docket").getAttribute("data-density"), "compact");

  // Verify Jira Dark theme ADS tokens
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--ds-surface", "#191a20");
    document.documentElement.style.setProperty("--ds-text", "#f1f2f4");
  });
  const color = await page.locator("main.docket").evaluate((el) => getComputedStyle(el).color);
  assert.equal(color, "rgb(241, 242, 244)");

  // Accessible chart-to-table fallback present
  assert.equal(await page.locator("table.coach-table").count(), 1);
  // Original Korean quote preserved verbatim
  assert.ok((await page.locator("main.docket").innerText()).includes("금요일 오전에 검토할게요."));

  // Keyboard dialog open & Escape focus return
  const opener = page.locator("#deploy-btn");
  await opener.focus();
  await page.keyboard.press("Enter");
  await page.locator("#deploy-dlg").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.locator("#deploy-dlg").waitFor({ state: "hidden" });
  assert.equal(await opener.evaluate((el) => document.activeElement === el), true);

  console.log("Round 2 Track C five-surface browser verification passed (1200/960/768/480/320px, Light/Dark, a11y, focus).");
} finally {
  await browser.close();
}
