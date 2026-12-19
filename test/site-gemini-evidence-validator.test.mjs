import assert from "node:assert/strict";
import test from "node:test";
import { REQUIRED_CASES, validateEvidenceMatrix } from "./site-gemini-evidence-validator.mjs";

function makeBaseMatrix() {
  return {
    schemaVersion: "1.0.0",
    buildSha: "4132158cc69b0465f4b154488be0b79616b31145",
    installations: [
      { siteAlias: "LOCAL-SYNTH", environment: "local_synthetic", buildSha: "4132158" },
      { siteAlias: "SITE-DEV-A", environment: "dev_site", buildSha: "4132158" },
    ],
    cases: [
      ...REQUIRED_CASES.map((id) => ({ id, status: "UNEXECUTED_SITE" })),
      { id: "T09", status: "UNEXECUTED_EXCLUDED", reason: "Excluded for Codegeist 2026" },
    ],
  };
}

test("accepts clean unexecuted matrix with T09 excluded", () => {
  const res = validateEvidenceMatrix(makeBaseMatrix());
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.summary.livePassed, 0);
  assert.equal(res.summary.unexecutedSite, 18);
  assert.equal(res.summary.excluded, 1);
});

test("rejects PASS from local_synthetic site alias and enforces live evidence fields", () => {
  const m = makeBaseMatrix();
  m.cases[0] = {
    id: "M01",
    status: "PASS",
    siteAlias: "LOCAL-SYNTH",
    buildSha: "4132158",
    role: "Jira Admin",
    evidenceRef: "local-log-1",
  };
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("SIMULATED_PASS")));
});

test("keeps PARTIAL_EVIDENCE distinct from live PASS and rejects partial=true on PASS", () => {
  const m = makeBaseMatrix();
  m.cases[0] = {
    id: "M01",
    status: "PARTIAL_EVIDENCE",
    siteAlias: "SITE-DEV-A",
    buildSha: "4132158",
    role: "Jira Admin",
    evidenceRef: "dev-a-install-only",
    missingReason: "Second site install and non-admin denial pending",
  };
  m.cases[1] = {
    id: "M02",
    status: "PASS",
    siteAlias: "SITE-DEV-A",
    buildSha: "4132158",
    role: "Project Admin",
    evidenceRef: "dev-a-m02",
    partial: true,
  };
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, false);
  assert.equal(res.summary.partialEvidence, 1);
  assert.ok(res.errors.some((e) => e.includes("partial=true")));
});

test("rejects T09 if marked PASS or SIMULATED_PASS", () => {
  const m = makeBaseMatrix();
  const t09 = m.cases.find((c) => c.id === "T09");
  t09.status = "SIMULATED_PASS";
  t09.evidenceRef = "should-fail";
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("T09")));
});

test("rejects missing required case and duplicate case ids", () => {
  const m = makeBaseMatrix();
  m.cases = m.cases.filter((c) => c.id !== "T08");
  m.cases.push({ id: "M01", status: "UNEXECUTED_SITE" });
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("Missing required case: T08")));
  assert.ok(res.errors.some((e) => e.includes("Duplicate case id: M01")));
});

test("rejects real Jira URLs, real emails, and secret tokens", () => {
  const m = makeBaseMatrix();
  m.cases[0] = {
    id: "M01",
    status: "PASS",
    siteAlias: "SITE-DEV-A",
    buildSha: "4132158",
    role: "Jira Admin",
    evidenceRef: "https://customer-prod.atlassian.net/browse/PAY-1",
    notes: "contact real.user@company.com with Bearer abcdefghijklmnopqrstuv",
  };
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 3, `Expected >=3 sanitization errors, got ${res.errors.length}`);
});

test("validates complete dev_site PASS separately from SIMULATED_PASS", () => {
  const m = makeBaseMatrix();
  m.cases[0] = {
    id: "M01",
    status: "PASS",
    siteAlias: "SITE-DEV-A",
    buildSha: "4132158",
    role: "Jira Admin",
    evidenceRef: "sanitized/dev-a-m01.png",
  };
  m.cases[1] = {
    id: "M02",
    status: "SIMULATED_PASS",
    siteAlias: "LOCAL-SYNTH",
    evidenceRef: "test/site-gemini-skills-readiness.mjs",
  };
  const res = validateEvidenceMatrix(m);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.summary.livePassed, 1);
  assert.equal(res.summary.simulatedPass, 1);
  assert.equal(res.summary.unexecutedSite, 16);
});
