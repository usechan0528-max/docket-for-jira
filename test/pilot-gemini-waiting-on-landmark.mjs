// Independent local Playwright check for Waiting On landmark (FIN-UI-001 fix),
// responsive widths (1200/960/768/480/320px), Light/Dark themes, and permission withdrawal.
// Uses built ui/dist and synthetic fixtures only. Zero external network or live Jira.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { resolveSurface } from "../dist/surface.js";

const OUT_PATH = path.resolve("docs/qa/results/pilot-local/waiting-on-landmark-observations.json");
const WIDTHS = [1200, 960, 768, 480, 320];
const THEMES = ["light", "dark"];

let allowProjectAccess = true;
let waitingPayload = [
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
        evidence: [
          {
            quote: "Saw the security and QA updates—looks promising, I'll review the rollback window after my 2 PM sync.",
            authorId: "Priya Nair",
            createdAt: "2026-12-21T13:00:00.000Z",
            relation: "acknowledgement",
          },
        ],
      },
    ],
  },
];

const results = {
  environment: "local_chromium_synthetic",
  liveJiraSiteVerified: false,
  landmarkChecks: [],
  permissionWithdrawal: null,
  pageErrors: [],
};

const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 850 }, colorScheme: "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (err) => results.pageErrors.push(err.message));

  const project = { id: "10420", key: "REL" };
  await page.exposeFunction("lookup", (payload) =>
    resolveSurface(
      {
        moduleKey: "docket-project",
        accountId: "usr-mina",
        cloudId: "cloud-rel",
        installContext: "ari:cloud:jira::site/cloud-rel",
        extension: { project },
      },
      payload,
      {
        project: async () => (allowProjectAccess ? { ...project, canManage: true } : null),
        issue: async () => null,
      }
    )
  );

  await page.exposeFunction("projectCall", (payload) => {
    if (!allowProjectAccess) return { ok: false, code: "NOT_AVAILABLE" };
    if (payload.action === "waitingOn") return { ok: true, data: waitingPayload };
    if (payload.action === "settings.view") {
      return { ok: true, data: { enabled: true, paused: false, version: 1, mode: "automatic", canEdit: true, policyVersion: 1 } };
    }
    return { ok: true, data: [] };
  });

  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if (name !== "invoke") return { ok: false };
        if (args.functionKey === "resolveSurface") return window.lookup(args.payload);
        if (args.functionKey === "project.call") return window.projectCall(args.payload);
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

  await page.goto("https://docket.test/index.html");
  await page.getByRole("button", { name: "Waiting On" }).click();
  await page.getByText("Final release approval for checkout webhook idempotency").waitFor();

  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((mode) => {
      if (mode === "dark") document.documentElement.setAttribute("data-color-mode", "dark");
      else document.documentElement.removeAttribute("data-color-mode");
    }, theme);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 850 });
      await page.waitForTimeout(80);
      const metrics = await page.evaluate(() => {
        const mains = [...document.querySelectorAll("main")];
        const labelled = mains.map((el) => ({
          ariaLabelledBy: el.getAttribute("aria-labelledby"),
          headingText: el.getAttribute("aria-labelledby")
            ? document.getElementById(el.getAttribute("aria-labelledby"))?.textContent?.trim() ?? null
            : null,
        }));
        const overflowPx = document.documentElement.scrollWidth - window.innerWidth;
        return {
          mainCount: mains.length,
          labelled,
          overflowPx,
          focusableCount: document.querySelectorAll(
            'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          ).length,
        };
      });

      assert.ok(metrics.mainCount >= 1, `Expected >=1 <main> landmark on Waiting On (${theme}, ${width}px)`);
      assert.ok(
        metrics.labelled.some((m) => m.headingText === "Waiting On"),
        `Expected <main> labelled by "Waiting On" heading (${theme}, ${width}px), got ${JSON.stringify(metrics.labelled)}`
      );
      assert.ok(metrics.overflowPx <= 0, `Horizontal overflow ${metrics.overflowPx}px at ${width}px (${theme})`);

      results.landmarkChecks.push({ theme, width, ...metrics, pass: true });
    }
  }

  // Permission withdrawal: revoke access and reload; stale REL-101 content must not appear
  allowProjectAccess = false;
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.goto("https://docket.test/index.html");
  await page.waitForTimeout(250);
  const bodyText = await page.locator("body").innerText();
  const leaked = bodyText.includes("REQ-101-APP") || bodyText.includes("checkout webhook idempotency");
  assert.equal(leaked, false, "Revoked project access must not leak prior Waiting On content");
  results.permissionWithdrawal = {
    observedText: bodyText.slice(0, 140).replace(/\s+/g, " "),
    leakedRel101: leaked,
    pass: true,
  };

  assert.equal(results.pageErrors.length, 0, `Unexpected page errors: ${results.pageErrors.join("; ")}`);
} finally {
  await browser.close();
}

await mkdir(path.dirname(OUT_PATH), { recursive: true });
await writeFile(OUT_PATH, JSON.stringify(results, null, 2) + "\n", "utf8");
console.log(
  JSON.stringify(
    {
      ok: true,
      landmarkPairsVerified: results.landmarkChecks.length,
      permissionWithdrawalPassed: results.permissionWithdrawal?.pass === true,
      pageErrors: results.pageErrors.length,
    },
    null,
    2
  )
);
