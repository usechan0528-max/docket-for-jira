import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(process.cwd(), "docs/submission-prep/gemini");
const md = readFileSync(resolve(ROOT, "06-demo-narration.md"), "utf8");

function extract(start, end) {
  const s = md.slice(md.indexOf(start), md.indexOf(end));
  return s
    .split(/\r?\n/)
    .filter(l => {
      const t = l.trim();
      return t && t !== "---" && !t.startsWith("##") && !t.startsWith("**[");
    })
    .join(" ")
    .trim();
}

function fmt(ms) {
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const r = String(Math.floor(ms % 1000)).padStart(3, "0");
  return `${h}:${m}:${s},${r}`;
}

function makeSrt(text, targetMs) {
  const words = text.split(/\s+/).filter(Boolean);
  const cues = [];
  let line = "";
  let lines = [];
  for (const w of words) {
    if ((line ? line.length + 1 + w.length : w.length) <= 52) {
      line = line ? `${line} ${w}` : w;
    } else {
      lines.push(line);
      line = w;
      if (lines.length === 2) {
        cues.push(lines);
        lines = [];
      }
    }
  }
  if (line) lines.push(line);
  if (lines.length) cues.push(lines);

  const totalChars = cues.reduce((a, c) => a + c.join(" ").length, 0);
  const startPad = 500;
  const endPad = 500;
  const gap = 150;
  const usable = targetMs - startPad - endPad - gap * (cues.length - 1);
  let cur = startPad;
  const out = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const dur = Math.max(800, Math.floor(usable * (c.join(" ").length / totalChars)));
    const end = i === cues.length - 1 ? targetMs - endPad : Math.min(targetMs - endPad, cur + dur);
    out.push(`${i + 1}\n${fmt(cur)} --> ${fmt(end)}\n${c.join("\n")}`);
    cur = end + gap;
  }
  return { srt: out.join("\n\n") + "\n", words: words.length, cues: cues.length };
}

for (const v of [
  { f: "captions/demo-60s.srt", s: "## Script 1", e: "## Script 2", ms: 60000 },
  { f: "captions/demo-180s.srt", s: "## Script 2", e: "## Script 3", ms: 180000 },
  { f: "captions/demo-300s.srt", s: "## Script 3", e: "## Recording & Pronunciation Notes", ms: 300000 }
]) {
  const res = makeSrt(extract(v.s, v.e), v.ms);
  writeFileSync(resolve(ROOT, v.f), res.srt, "utf8");
  console.log(`${v.f}: words=${res.words}, cues=${res.cues}`);
}
