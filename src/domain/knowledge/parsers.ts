import type { KnowledgeSectionInput } from "./types.js";

/**
 * Splits Markdown into heading-scoped sections preserving original text and line ranges.
 */
export function parseMarkdownDocument(content: string): readonly KnowledgeSectionInput[] {
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  const sections: KnowledgeSectionInput[] = [];
  let currentHeading = "Document";
  let startLine = 1;
  let buffer: string[] = [];

  const flush = (endLine: number): void => {
    const text = buffer.join("\n").trim();
    if (text.length > 0) {
      sections.push({
        locator: { section: currentHeading, lineRange: [startLine, endLine] },
        text,
        claimType: "fact"
      });
    }
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch && headingMatch[1]) {
      flush(i);
      currentHeading = headingMatch[1].trim();
      startLine = i + 1;
    } else {
      buffer.push(line);
    }
  }
  flush(lines.length);
  return sections;
}

/**
 * Splits plain text into bounded line-range chunks.
 */
export function parseTextDocument(
  content: string,
  linesPerChunk = 20
): readonly KnowledgeSectionInput[] {
  const size = Math.max(1, Math.floor(linesPerChunk));
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  const sections: KnowledgeSectionInput[] = [];

  for (let i = 0; i < lines.length; i += size) {
    const slice = lines.slice(i, i + size);
    const text = slice.join("\n").trim();
    if (!text) continue;
    sections.push({
      locator: { lineRange: [i + 1, Math.min(lines.length, i + size)] },
      text,
      claimType: "fact"
    });
  }
  return sections;
}

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Splits CSV into row-located chunks keyed by header columns without executing formulas.
 */
export function parseCsvDocument(
  content: string,
  sheetName = "CSV"
): readonly KnowledgeSectionInput[] {
  // Keep each row's line number in the original file so citations stay locatable
  // when blank lines are skipped.
  const lines = content
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((text, index) => ({ text, row: index + 1 }))
    .filter((l) => l.text.trim().length > 0);
  if (lines.length < 2) {
    return [];
  }
  const headers = parseCsvRow(lines[0]!.text);
  const sections: KnowledgeSectionInput[] = [];

  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvRow(lines[i]!.text);
    const pairs = headers.map((h, idx) => `${h}: ${row[idx] ?? ""}`).join(" | ");
    sections.push({
      locator: { sheet: sheetName, row: lines[i]!.row },
      text: pairs,
      claimType: "fact"
    });
  }
  return sections;
}

/**
 * Safely parses Confluence storage XHTML into heading-scoped text sections.
 * Strips structured macros, scripts, styles, and raw HTML tags so embedded macros
 * or scripts can never execute or leak into retrieved chunks.
 */
export function parseConfluenceStorage(xhtml: string): readonly KnowledgeSectionInput[] {
  // Remove macros, script blocks, and style blocks completely before text extraction
  const stripped = xhtml
    .replace(/<ac:structured-macro\b[\s\S]*?<\/ac:structured-macro>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "");

  const headingRegex = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  const matches: { heading: string; index: number; endIndex: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(stripped)) !== null) {
    const cleanHeading = (match[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    matches.push({
      heading: cleanHeading || "Section",
      index: match.index,
      endIndex: match.index + match[0].length
    });
  }

  const stripTags = (fragment: string): string =>
    fragment.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  if (matches.length === 0) {
    const text = stripTags(stripped);
    return text ? [{ locator: { section: "Page" }, text, claimType: "fact" }] : [];
  }

  const sections: KnowledgeSectionInput[] = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!;
    const nextStart = matches[i + 1]?.index ?? stripped.length;
    const bodyText = stripTags(stripped.slice(cur.endIndex, nextStart));
    if (bodyText) {
      sections.push({
        locator: { section: cur.heading },
        text: bodyText,
        claimType: "fact"
      });
    }
  }
  return sections;
}
