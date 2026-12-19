import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(process.cwd(), "docs/submission-prep/gemini");

function normalize(text) {
  return text
    .replace(/\u2014/g, " — ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^a-zA-Z0-9' -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function countWords(text) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function parseSrt(content) {
  const blocks = content.trim().split(/\r?\n\r?\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.trim().split(/\r?\n/);
    if (lines.length < 3) continue;
    const index = Number(lines[0]);
    const match = lines[1].match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})\s+-->\s+(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
    if (!match) continue;
    const toMs = (h, m, s, ms) => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
    const startMs = toMs(match[1], match[2], match[3], match[4]);
    const endMs = toMs(match[5], match[6], match[7], match[8]);
    const textLines = lines.slice(2);
    cues.push({ index, startMs, endMs, textLines, text: textLines.join(" ") });
  }
  return cues;
}

function extractScriptText(markdown, headingPrefix, nextHeadingPrefix) {
  const start = markdown.indexOf(headingPrefix);
  if (start === -1) throw new Error(`Heading not found: ${headingPrefix}`);
  const end = nextHeadingPrefix ? markdown.indexOf(nextHeadingPrefix, start) : markdown.length;
  const section = markdown.slice(start, end === -1 ? markdown.length : end);
  return section
    .split(/\r?\n/)
    .filter(line => {
      const t = line.trim();
      if (!t || t === "---" || t.startsWith("##") || t.startsWith("**[")) return false;
      return true;
    })
    .join(" ")
    .trim();
}

const narration = readFileSync(resolve(ROOT, "06-demo-narration.md"), "utf8");
const variants = [
  { label: "60s", file: "captions/demo-60s.srt", start: "## Script 1", end: "## Script 2", targetSec: 60 },
  { label: "180s", file: "captions/demo-180s.srt", start: "## Script 2", end: "## Script 3", targetSec: 180 },
  { label: "300s", file: "captions/demo-300s.srt", start: "## Script 3", end: "## Recording & Pronunciation Notes", targetSec: 300 }
];

const report = [];
let hasError = false;

for (const v of variants) {
  const scriptText = extractScriptText(narration, v.start, v.end);
  const srtRaw = readFileSync(resolve(ROOT, v.file), "utf8");
  const cues = parseSrt(srtRaw);
  const srtText = cues.map(c => c.text).join(" ");

  const scriptWords = countWords(scriptText);
  const srtWords = countWords(srtText);
  const scriptNorm = normalize(scriptText);
  const srtNorm = normalize(srtText);
  const exactMatch = scriptNorm === srtNorm;

  let overlaps = 0;
  let longLines = 0;
  for (let i = 0; i < cues.length; i++) {
    if (i > 0 && cues[i].startMs < cues[i - 1].endMs) overlaps++;
    for (const line of cues[i].textLines) {
      if (line.length > 65) longLines++;
    }
  }
  const lastEndMs = cues.length > 0 ? cues[cues.length - 1].endMs : 0;
  const exceedsTarget = lastEndMs > v.targetSec * 1000;

  if (!exactMatch || overlaps > 0 || exceedsTarget || longLines > 0) hasError = true;
  report.push({
    variant: v.label,
    targetSec: v.targetSec,
    scriptWords,
    srtWords,
    effectiveWpm: Number(((scriptWords / v.targetSec) * 60).toFixed(1)),
    cueCount: cues.length,
    lastEndSec: Number((lastEndMs / 1000).toFixed(2)),
    exactTextMatch: exactMatch,
    overlaps,
    longLines,
    exceedsTarget
  });
}

console.log(JSON.stringify({ ok: !hasError, report }, null, 2));
process.exitCode = hasError ? 1 : 0;
