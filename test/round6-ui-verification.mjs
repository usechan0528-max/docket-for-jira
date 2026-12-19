// Local Chrome check for Knowledge file intake. Synthetic data and a stubbed bridge only.
// Run after `npm run build`: node test/round6-ui-verification.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { chromium } from "playwright-core";
import { stage } from "../scripts/forge-package.mjs";
import { resolveSurface } from "../dist/surface.js";

function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const raw = Buffer.from(value), data = deflateRawSync(raw), file = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(file.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(file.length, 28); dir.writeUInt32LE(offset, 42);
    local.push(head, file, data); central.push(dir, file);
    offset += 30 + file.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const xlsx = zip({
  "xl/workbook.xml": `<workbook><sheets><sheet name="Gates" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData>` +
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Gate</t></is></c><c r="B1" t="inlineStr"><is><t>Owner</t></is></c></row>` +
    `<row r="4"><c r="A4" t="inlineStr"><is><t>QA 보고서 링크 확인</t></is></c><c r="B4" t="inlineStr"><is><t>Mina</t></is></c></row>` +
    `</sheetData></worksheet>`
});
const docx = zip({
  "word/document.xml": `<w:document><w:body>` +
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Release gate</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>Require the QA report link.</w:t></w:r></w:p></w:body></w:document>`
});

const browser = await chromium.launch({ channel: "chrome" });
try {
  const bundle = stage(false,true);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const pageErrors = [];
  page.on("pageerror", err => pageErrors.push(err.message));
  const connects = [];
  const project = { id: "10", key: "KAN" };

  await page.exposeFunction("lookup", payload => resolveSurface(
    { moduleKey: "docket-global", accountId: "viewer", cloudId: "site", installContext: "ari:cloud:jira::site/site",
      extension: { project } },
    payload,
    { project: async () => ({ ...project, canManage: true }), issue: async () => null }
  ));
  await page.exposeFunction("studio", async ({ name, payload }) => {
    const { requestId, ...fields } = payload;
    if (name === "knowledge.list") return { ok: true, requestId, data: [] };
    if (name === "memory.list") return { ok: true, requestId, data: { proposals: [], memories: [], disabled: [] } };
    if (name === "knowledge.connect") {
      connects.push(fields);
      return { ok: true, requestId, data: {
        sourceId: "doc-" + connects.length, sourceType: fields.sourceType, title: fields.title ?? "Linked page",
        referenceMode: fields.referenceMode, revision: "rev-1", syncStatus: "synced",
        scope: { installationId: "install", scopeType: "personal", ownerAccountId: "viewer" },
        connectedAt: "2026-12-19T00:00:00.000Z", updatedAt: "2026-12-19T00:00:00.000Z"
      } };
    }
    return { ok: false, requestId };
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
  let blockWorker = false;
  const workers = [];
  const external = [];
  page.on("worker", worker => workers.push(worker.url()));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test") external.push(url.origin);
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
    if (blockWorker && url.pathname.includes("pdf.worker")) return route.abort();
    const contentType = /\.m?js$/.test(url.pathname) ? "text/javascript" : url.pathname.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ body: await readFile(bundle + "/ui/dist" + url.pathname), contentType,
      headers: { "Content-Security-Policy": "script-src 'self'; worker-src 'self'; connect-src 'none'" } });
  });

  await page.goto("https://docket.test/index.html");
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();
  await page.getByRole("button", { name: "Knowledge" }).click();
  const picker = page.locator("#km-file");
  const content = page.locator("#km-content");
  const pick = async (type, name, buffer) => {
    await page.locator("#km-type").selectOption(type);
    await picker.setInputFiles({ name, mimeType: "application/octet-stream", buffer });
  };

  // The picker is labelled, keyboard reachable and limited to the selected type.
  await page.getByLabel("Load from a local file").waitFor();
  assert.equal(await picker.getAttribute("accept"), ".md,.markdown");
  await page.locator("#km-type").selectOption("excel");
  assert.equal(await picker.getAttribute("accept"), ".xlsx,.json");

  // XLSX is inflated by the browser and cited by sheet and original row. Nothing is sent yet.
  await pick("excel", "gates.xlsx", xlsx);
  await page.getByText(/Loaded "gates\.xlsx" as 1 cited section\(s\)/).waitFor();
  assert.deepEqual(JSON.parse(await content.inputValue()),
    [{ text: "Gate: QA 보고서 링크 확인 | Owner: Mina", locator: { sheet: "Gates", row: 4 } }]);
  assert.equal(await page.locator("#km-title").inputValue(), "gates");
  assert.equal(connects.length, 0, "A file must not be sent before the user connects it");

  await page.getByRole("button", { name: "Connect source" }).click();
  await page.getByText('Connected "gates" (Live).').waitFor();
  assert.equal(connects.length, 1);
  assert.deepEqual(Object.keys(connects[0]).sort(), ["content", "referenceMode", "sourceType", "title"]);
  assert.equal(connects[0].sourceType, "excel");

  // DOCX is split by heading.
  await pick("docx", "plan.docx", docx);
  await page.getByText(/Loaded "plan\.docx" as 1 cited section\(s\)/).waitFor();
  assert.deepEqual(JSON.parse(await content.inputValue()),
    [{ text: "Require the QA report link.", locator: { section: "Release gate" } }]);

  // A rejected file clears the picker and the earlier file content, explains the reason and leaves nothing to connect.
  await pick("docx", "broken.docx", Buffer.from("PK not an archive"));
  await page.getByText(/Could not load "broken\.docx"\. This file is not a valid document archive\./).waitFor();
  assert.equal(await content.inputValue(), "");
  assert.equal(await picker.evaluate(el => el.files.length), 0);
  assert.equal(await page.getByRole("button", { name: "Connect source" }).isDisabled(), true);
  // Generate a real three-page PDF locally. The blank middle page must not renumber the last citation.
  await page.locator("#km-type").selectOption("pdf");
  assert.equal(await picker.getAttribute("accept"), ".pdf,.json");
  assert.equal(workers.length, 0);
  const fixture = await browser.newPage();
  await fixture.setContent("<p>First gate</p><div style='break-before:page;height:10px'></div><p style='break-before:page'>Final gate</p>");
  const pdfBytes = await fixture.pdf();
  await pick("pdf", "review.pdf", pdfBytes);
  await page.getByText(/Loaded "review.pdf" as 2 cited section/).waitFor();
  assert.deepEqual(JSON.parse(await content.inputValue()), [
    { text: "First gate", locator: { page: 1 } }, { text: "Final gate", locator: { page: 3 } }
  ]);
  assert.equal(workers.length, 1);
  assert.equal(new URL(workers[0]).origin, "https://docket.test");
  assert.equal(connects.length, 1);
  const preview = await content.inputValue();
  await page.getByRole("button", { name: "Connect source" }).click();
  await page.getByText('Connected "review" (Live).').waitFor();
  assert.equal(connects[1].sourceType, "pdf");
  assert.equal(connects[1].content, preview);
  assert.deepEqual(Object.keys(connects[1]).sort(), ["content", "referenceMode", "sourceType", "title"]);
  await fixture.setContent("<div style='border:1px solid black;height:100px'></div>");
  await pick("pdf", "scan.pdf", await fixture.pdf());
  await fixture.close();
  await page.getByText(/No selectable text was found/).waitFor();
  assert.equal(await content.inputValue(), "");
  await pick("pdf", "broken.pdf", Buffer.from("%PDF-1.7"));
  await page.getByText(/Could not read this PDF/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Connect source" }).isDisabled(), true);
  blockWorker = true;
  await pick("pdf", "blocked.pdf", pdfBytes);
  await page.getByText(/Could not load "blocked.pdf". Could not read this PDF/).waitFor();
  assert.equal(await content.inputValue(), "");
  await pick("pdf", "review.json", Buffer.from(preview));
  await page.getByText(/Loaded "review.json" as 2 cited section/).waitFor();
  assert.deepEqual(JSON.parse(await content.inputValue()), JSON.parse(preview));
  assert.deepEqual(external, []);
  await pick("txt", "big.txt", Buffer.from("a".repeat(200_000)));
  await page.getByText(/Could not load "big\.txt"\. This file is too large\./).waitFor();
  assert.equal(connects.length, 2);

  await page.locator("#km-type").selectOption("confluence");
  const reference = page.getByPlaceholder("Confluence page ID");
  await reference.fill("PAY-1");
  assert.equal(await reference.evaluate(el=>el.checkValidity()),false);
  await reference.fill("123");
  await page.getByRole("button", {name:"Connect source"}).click();
  await page.getByText('Connected "Linked page" (Live).').waitFor();
  assert.deepEqual(connects[2],{sourceType:"confluence",referenceMode:"Live",reference:"123"});

  // The form stays within narrow panels.
  for (const width of [1200, 768, 480, 320]) {
    await page.setViewportSize({ width, height: 850 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `Knowledge intake overflowed by ${overflow}px at ${width}px`);
  }
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ check: "round6-knowledge-intake-ui", environment: "local_bridge_harness_synthetic", passed: true }));
} finally {
  await browser.close();
}
