import fs from "node:fs";
import path from "node:path";

const root = path.resolve("docs/submission-prep/gemini");
const failures = [];
const passes = [];

function check(condition, message) {
  if (condition) passes.push(message);
  else failures.push(message);
}

// 1. Required files check
const requiredFiles = [
  "README.md",
  "01-product-positioning.md",
  "02-devpost-submission.md",
  "03-README-draft.md",
  "04-reviewer-guide.md",
  "05-demo-storyboard.md",
  "06-demo-narration.md",
  "07-screenshot-plan.md",
  "08-technical-architecture.md",
  "09-security-and-privacy.md",
  "10-demo-data-plan.md",
  "11-claims-register.md",
  "claims-register.json",
  "12-submission-checklist.md",
  "13-judge-questions.md",
  "14-documentation-gaps.md",
  "captions/demo-60s.srt",
  "captions/demo-180s.srt",
  "captions/demo-300s.srt",
  "diagrams/01-system-context.mmd",
  "diagrams/02-component-architecture.mmd",
  "diagrams/03-issue-analysis-sequence.mmd",
  "diagrams/04-approval-execution-sequence.mmd",
  "diagrams/05-permission-revocation-flow.mmd",
  "diagrams/06-background-recovery-flow.mmd",
  "diagrams/07-root-budget-flow.mmd",
  "demo-data/users.json",
  "demo-data/projects.json",
  "demo-data/issues.json",
  "demo-data/comments.json",
  "demo-data/expected-results.json",
  "demo-data/demo-sequence.json"
];

for (const rel of requiredFiles) {
  check(fs.existsSync(path.join(root, rel)), `File exists: ${rel}`);
}

// 2. Relative Markdown links check
const mdFiles = requiredFiles.filter((f) => f.endsWith(".md"));
const linkRegex = /\[[^\]]+\]\((\.\/[^)#]+)\)/g;
for (const rel of mdFiles) {
  const fullPath = path.join(root, rel);
  const content = fs.readFileSync(fullPath, "utf8");
  let match;
  while ((match = linkRegex.exec(content)) !== null) {
    const target = match[1];
    const resolved = path.resolve(path.dirname(fullPath), target);
    check(fs.existsSync(resolved), `Link resolves in ${rel} -> ${target}`);
  }
}

// 3. JSON parsing & synthetic cross-reference validation
function readJson(rel) {
  const raw = fs.readFileSync(path.join(root, rel), "utf8");
  return JSON.parse(raw);
}

const usersJson = readJson("demo-data/users.json");
const projectsJson = readJson("demo-data/projects.json");
const issuesJson = readJson("demo-data/issues.json");
const commentsJson = readJson("demo-data/comments.json");
const expectedJson = readJson("demo-data/expected-results.json");
const sequenceJson = readJson("demo-data/demo-sequence.json");
const claimsJson = readJson("claims-register.json");

check(Array.isArray(claimsJson.claims) && claimsJson.claims.length >= 15, `Claims register has ${claimsJson.claims.length} entries`);
const userIds = new Set(usersJson.users.map((u) => u.id));
const projectIds = new Set(projectsJson.projects.map((p) => p.id));
const issueKeys = new Set(issuesJson.issues.map((i) => i.key));
const commentIds = new Set(commentsJson.comments.map((c) => c.id));

check(userIds.size >= 4 && userIds.size <= 6, `Synthetic users count in 4-6 (${userIds.size})`);
check(issueKeys.size >= 8 && issueKeys.size <= 12, `Synthetic issues count in 8-12 (${issueKeys.size})`);

for (const u of usersJson.users) {
  check(u.email.endsWith("@example.invalid"), `Synthetic email uses .invalid domain: ${u.email}`);
}
for (const p of projectsJson.projects) {
  check(userIds.has(p.leadUserId), `Project ${p.key} leadUserId valid: ${p.leadUserId}`);
  for (const r of p.docketSettings.designatedReviewerIds) {
    check(userIds.has(r), `Project ${p.key} reviewer valid: ${r}`);
  }
}
for (const i of issuesJson.issues) {
  check(projectIds.has(i.projectId), `Issue ${i.key} projectId valid`);
  check(userIds.has(i.assigneeId), `Issue ${i.key} assigneeId valid`);
  check(userIds.has(i.reporterId), `Issue ${i.key} reporterId valid`);
  if (i.blockedByIssueKey) {
    check(issueKeys.has(i.blockedByIssueKey), `Issue ${i.key} blockedByIssueKey valid`);
  }
}
for (const c of commentsJson.comments) {
  check(issueKeys.has(c.issueKey), `Comment ${c.id} issueKey valid`);
  check(userIds.has(c.authorId), `Comment ${c.id} authorId valid`);
}
for (const res of expectedJson.baselineSnapshot.issueResults) {
  check(issueKeys.has(res.issueKey), `Expected result issueKey valid: ${res.issueKey}`);
  for (const req of res.requests) {
    check(userIds.has(req.requesterId), `Request ${req.requestId} requesterId valid`);
    check(userIds.has(req.responderId), `Request ${req.requestId} responderId valid`);
    if (req.evidenceCommentId) {
      check(commentIds.has(req.evidenceCommentId), `Request ${req.requestId} evidenceCommentId valid`);
    }
  }
}
for (const step of sequenceJson.steps) {
  check(userIds.has(step.actorUserId), `Sequence ${step.stepId} actorUserId valid`);
  check(issueKeys.has(step.targetIssueKey), `Sequence ${step.stepId} targetIssueKey valid`);
}

// 4. SRT validation
function parseSrtTime(ts) {
  const m = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(ts);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

const srtTargets = [
  { file: "captions/demo-60s.srt", maxSec: 60 },
  { file: "captions/demo-180s.srt", maxSec: 180 },
  { file: "captions/demo-300s.srt", maxSec: 300 }
];

for (const { file, maxSec } of srtTargets) {
  const content = fs.readFileSync(path.join(root, file), "utf8").trim().replace(/\r\n/g, "\n");
  const blocks = content.split(/\n\n+/);
  let prevEnd = 0;
  let seqOk = true;
  let tsOk = true;
  let noOverlap = true;
  let lineLenOk = true;
  let withinMax = true;

  blocks.forEach((block, idx) => {
    const lines = block.split("\n");
    if (Number(lines[0]) !== idx + 1) seqOk = false;
    const parts = (lines[1] || "").split(" --> ");
    const start = parseSrtTime(parts[0]);
    const end = parseSrtTime(parts[1]);
    if (start === null || end === null || end <= start) tsOk = false;
    if (start !== null && start < prevEnd) noOverlap = false;
    if (end !== null && end > maxSec) withinMax = false;
    prevEnd = end ?? prevEnd;
    const textLines = lines.slice(2);
    if (textLines.length === 0 || textLines.length > 2) lineLenOk = false;
    for (const tl of textLines) {
      if (tl.length > 60) lineLenOk = false;
    }
  });

  check(seqOk, `SRT sequential numbering: ${file} (${blocks.length} cues)`);
  check(tsOk, `SRT valid timestamps: ${file}`);
  check(noOverlap, `SRT non-overlapping intervals: ${file}`);
  check(withinMax, `SRT within ${maxSec}s bound: ${file} (ends at ${prevEnd.toFixed(2)}s)`);
  check(lineLenOk, `SRT readable line count/length: ${file}`);
}

// 5. Storyboard duration sums check
const storyboard = fs.readFileSync(path.join(root, "05-demo-storyboard.md"), "utf8");
const sections = storyboard.split(/^## Variant /m).slice(1);
const expectedSums = [60, 180, 300];
sections.forEach((sec, idx) => {
  const durMatches = [...sec.matchAll(/\|\s*`\d{2}:\d{2}`\s*\|\s*`\d{2}:\d{2}`\s*\|\s*(\d+)s\s*\|/g)];
  const total = durMatches.reduce((acc, m) => acc + Number(m[1]), 0);
  check(total === expectedSums[idx], `Storyboard Variant ${idx + 1} duration sum = ${total}s (expected ${expectedSums[idx]}s)`);
});

// 6. Secrets / credential hygiene check
const secretPatterns = [/sk-ant-[a-zA-Z0-9_-]{10,}/, /ATATT[a-zA-Z0-9_-]{10,}/, /Bearer\s+[a-zA-Z0-9._-]{20,}/];
for (const rel of requiredFiles) {
  const raw = fs.readFileSync(path.join(root, rel), "utf8");
  for (const pat of secretPatterns) {
    check(!pat.test(raw), `No secret pattern (${pat}) in ${rel}`);
  }
}

console.log(`Validation passed: ${passes.length} checks, failed: ${failures.length} checks.`);
if (failures.length > 0) {
  console.error("FAILURES:\n - " + failures.join("\n - "));
  process.exit(1);
}
