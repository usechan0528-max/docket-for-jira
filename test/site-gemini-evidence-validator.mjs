// Sanitized build, installation, role, and evidence validator for M01-M10 and T01-T08.
// Keeps T09 excluded and strictly separates partial/simulated evidence from live PASS.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_CASES = [
  "M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M09", "M10",
  "T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08",
];

export const EXCLUDED_CASES = ["T09"];

export const ALLOWED_STATUSES = new Set([
  "PASS",
  "PARTIAL_EVIDENCE",
  "SIMULATED_PASS",
  "UNEXECUTED_SITE",
  "BLOCKED",
  "FAIL",
  "UNEXECUTED_EXCLUDED",
]);

const SECRET_PATTERNS = [
  /https?:\/\/[^\s/]*atlassian\.net/i,
  /[a-zA-Z0-9._%+-]+@(?!example\.invalid\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/,
  /sk-ant-[a-zA-Z0-9_-]{8,}/,
  /ATATT[a-zA-Z0-9_-]{8,}/,
  /Bearer\s+[a-zA-Z0-9._-]{16,}/i,
];

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const SITE_ALIAS_RE = /^[A-Z][A-Z0-9-]{2,31}$/;

function checkSanitized(value, label, errors) {
  if (typeof value !== "string") return;
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(value)) {
      errors.push(`Sanitization violation (${label}): matched forbidden pattern ${pat}`);
    }
  }
}

export function validateEvidenceMatrix(matrix) {
  const errors = [];
  const summary = {
    livePassed: 0,
    partialEvidence: 0,
    simulatedPass: 0,
    unexecutedSite: 0,
    blocked: 0,
    failed: 0,
    excluded: 0,
  };

  if (!matrix || typeof matrix !== "object") {
    return { ok: false, errors: ["Matrix must be a JSON object."], summary };
  }

  if (typeof matrix.buildSha !== "string" || !SHA_RE.test(matrix.buildSha)) {
    errors.push(`Invalid or missing buildSha: ${String(matrix.buildSha)}`);
  }

  if (!Array.isArray(matrix.installations) || matrix.installations.length === 0) {
    errors.push("installations must be a non-empty array of sanitized site aliases.");
  }
  const knownAliases = new Set();
  for (const inst of matrix.installations ?? []) {
    if (!inst || typeof inst !== "object") {
      errors.push("Installation entry must be an object.");
      continue;
    }
    if (typeof inst.siteAlias !== "string" || !SITE_ALIAS_RE.test(inst.siteAlias)) {
      errors.push(`Invalid siteAlias: ${String(inst.siteAlias)}`);
    } else {
      knownAliases.add(inst.siteAlias);
    }
    if (inst.environment !== "local_synthetic" && inst.environment !== "dev_site") {
      errors.push(`Invalid installation environment for ${inst.siteAlias}: ${String(inst.environment)}`);
    }
    if (inst.environment === "dev_site" && (typeof inst.buildSha !== "string" || !SHA_RE.test(inst.buildSha))) {
      errors.push(`dev_site installation ${inst.siteAlias} requires a valid buildSha.`);
    }
    checkSanitized(JSON.stringify(inst), `installation:${inst.siteAlias}`, errors);
  }

  if (!Array.isArray(matrix.cases)) {
    return { ok: false, errors: [...errors, "cases must be an array."], summary };
  }

  const seenIds = new Set();
  for (const entry of matrix.cases) {
    if (!entry || typeof entry !== "object") {
      errors.push("Case entry must be an object.");
      continue;
    }
    const id = entry.id;
    if (typeof id !== "string" || !id.trim()) {
      errors.push("Case entry is missing id.");
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Duplicate case id: ${id}`);
    }
    seenIds.add(id);

    if (!ALLOWED_STATUSES.has(entry.status)) {
      errors.push(`Case ${id} has invalid status: ${String(entry.status)}`);
      continue;
    }

    checkSanitized(JSON.stringify(entry), `case:${id}`, errors);

    if (EXCLUDED_CASES.includes(id)) {
      if (entry.status !== "UNEXECUTED_EXCLUDED") {
        errors.push(`Excluded case ${id} must remain UNEXECUTED_EXCLUDED (got ${entry.status}).`);
      } else {
        summary.excluded++;
      }
      continue;
    }

    if (!REQUIRED_CASES.includes(id)) {
      continue;
    }

    if (entry.status === "PASS") {
      const inst = (matrix.installations ?? []).find((i) => i.siteAlias === entry.siteAlias);
      if (!entry.siteAlias || !knownAliases.has(entry.siteAlias)) {
        errors.push(`Case ${id} PASS requires a declared siteAlias.`);
      } else if (inst?.environment !== "dev_site") {
        errors.push(`Case ${id} cannot be marked PASS from ${entry.siteAlias} (not dev_site). Use SIMULATED_PASS.`);
      }
      if (typeof entry.buildSha !== "string" || !SHA_RE.test(entry.buildSha)) {
        errors.push(`Case ${id} PASS requires a valid buildSha.`);
      }
      if (typeof entry.role !== "string" || !entry.role.trim()) {
        errors.push(`Case ${id} PASS requires a non-empty role.`);
      }
      if (typeof entry.evidenceRef !== "string" || !entry.evidenceRef.trim()) {
        errors.push(`Case ${id} PASS requires a non-empty evidenceRef.`);
      }
      if (entry.partial === true) {
        errors.push(`Case ${id} has partial=true and cannot be marked PASS. Use PARTIAL_EVIDENCE.`);
      }
      summary.livePassed++;
    } else if (entry.status === "PARTIAL_EVIDENCE") {
      if (typeof entry.missingReason !== "string" || !entry.missingReason.trim()) {
        errors.push(`Case ${id} PARTIAL_EVIDENCE requires a missingReason.`);
      }
      summary.partialEvidence++;
    } else if (entry.status === "SIMULATED_PASS") {
      if (typeof entry.evidenceRef !== "string" || !entry.evidenceRef.trim()) {
        errors.push(`Case ${id} SIMULATED_PASS requires an evidenceRef.`);
      }
      summary.simulatedPass++;
    } else if (entry.status === "UNEXECUTED_SITE") {
      summary.unexecutedSite++;
    } else if (entry.status === "BLOCKED") {
      if (typeof entry.blocker !== "string" || !entry.blocker.trim()) {
        errors.push(`Case ${id} BLOCKED requires a blocker description.`);
      }
      summary.blocked++;
    } else if (entry.status === "FAIL") {
      summary.failed++;
    }
  }

  for (const id of REQUIRED_CASES) {
    if (!seenIds.has(id)) {
      errors.push(`Missing required case: ${id}`);
    }
  }
  for (const id of EXCLUDED_CASES) {
    if (!seenIds.has(id)) {
      errors.push(`Missing excluded case record: ${id} (must be explicitly UNEXECUTED_EXCLUDED)`);
    }
  }

  return { ok: errors.length === 0, errors, summary };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const target = process.argv[2] ?? "docs/qa/results/site-local/evidence-template.json";
  const raw = fs.readFileSync(path.resolve(target), "utf8");
  const result = validateEvidenceMatrix(JSON.parse(raw));
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}
