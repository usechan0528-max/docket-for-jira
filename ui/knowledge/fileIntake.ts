import { z } from "zod";
import { PdfRejected, pdfPageSections, type OpenPdf } from "./pdfText";

// Local file intake for Knowledge sources (P10). Files are read in the browser only.
// Nothing is uploaded until the user reviews the extracted text and submits the form.
// File content is untrusted data: formulas, macros, links and entities are never evaluated.

export type IntakeSourceType = "markdown" | "txt" | "csv" | "user_authored" | "pdf" | "docx" | "excel";
export type IntakeResult =
  | { readonly ok: true; readonly title: string; readonly content: string; readonly sections: number | null }
  | { readonly ok: false; readonly reason: string };

export const INTAKE_ACCEPT: Readonly<Record<IntakeSourceType, string>> = {
  markdown: ".md,.markdown",
  txt: ".txt",
  csv: ".csv",
  user_authored: ".md,.markdown,.txt",
  pdf: ".json",
  docx: ".docx,.json",
  excel: ".xlsx,.json"
};

// Mirrors the knowledge.connect contract so oversized input fails before it is sent.
const MAX_CONTENT_CHARS = 40_000;
const MAX_SECTIONS = 500;
const MAX_TEXT_BYTES = 160_000;
const MAX_ARCHIVE_BYTES = 5_000_000;
const MAX_INFLATED_BYTES = 8_000_000;
const MAX_ENTRIES = 2_000;
const MAX_SHEETS = 50;

type Section = { text: string; locator: { page?: number; section?: string; sheet?: string; row?: number } };

const label = z.string().trim().min(1).max(255);
const positive = z.number().int().positive();
const extracted = z.array(z.strictObject({
  text: z.string().trim().min(1),
  locator: z.strictObject({ sheet: label.optional(), row: positive.optional(), page: positive.optional(), section: label.optional() })
})).min(1).max(MAX_SECTIONS);

class Rejected extends Error {}
function reject(reason: string): never {
  throw new Rejected(reason);
}

function decode(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return reject("This file is not UTF-8 text.");
  }
  return text.includes("\0") ? reject("This file contains binary data.") : text;
}

function located(type: IntakeSourceType, sections: readonly Section[]): string {
  if (sections.length === 0) reject("No readable text was found in this file.");
  if (sections.length > MAX_SECTIONS) reject(`This file has more than ${MAX_SECTIONS} sections. Split it and connect each part.`);
  for (const { locator } of sections) {
    const complete = type === "pdf" ? locator.page : type === "excel" ? locator.sheet && locator.row : locator.section;
    if (!complete) reject(type === "pdf" ? "Every section needs a page number."
      : type === "excel" ? "Every section needs a sheet and row." : "Every section needs a section name.");
  }
  const content = JSON.stringify(sections);
  if (content.length > MAX_CONTENT_CHARS) reject("The extracted text is too large. Split the file and connect each part.");
  return content;
}

// Reads named XML parts from a ZIP container. The inflate budget is shared by all
// parts and counts the bytes actually produced, never the size the archive declares.
function openArchive(bytes: Uint8Array): (name: string | undefined) => Promise<string | null> {
  const malformed = () => reject("This file is not a valid document archive.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || view.getUint32(0, true) !== 0x04034b50) malformed();
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) malformed();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0 || count > MAX_ENTRIES) malformed();
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) malformed();
    if (view.getUint16(at + 8, true) & 1) reject("Encrypted documents are not supported.");
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }

  let budget = MAX_INFLATED_BYTES;
  const spend = (length: number) => {
    budget -= length;
    if (budget < 0) reject("This document is too large.");
  };
  return async name => {
    const entry = name === undefined ? undefined : entries.get(name);
    if (!entry) return null;
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) malformed();
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    if (start + entry.size > bytes.length) malformed();
    const data = bytes.slice(start, start + entry.size);
    let text = "";
    if (entry.method === 0) {
      spend(data.length);
      text = decode(data);
    } else if (entry.method === 8) {
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          spend(value.length);
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        if (error instanceof Rejected) throw error;
        malformed();
      }
    } else {
      reject("This document uses an unsupported compression method.");
    }
    // Entities are never expanded, so declarations are refused outright.
    if (text.includes("\0") || /<!DOCTYPE|<!ENTITY/i.test(text)) reject("This document contains unsupported content.");
    return text;
  };
}

function unescapeXml(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()] ?? "";
    const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? unescapeXml(match[1] ?? "") : undefined;
}

// Non-nested elements in document order. Splitting on the closing tag keeps the scan
// linear for hostile input, and tag patterns never cross a "<".
function elements(xml: string, name: string): { attributes: string; inner: string }[] {
  const open = new RegExp(`<${name}(\\s[^<>]*)?>`, "g");
  const found: { attributes: string; inner: string }[] = [];
  for (const piece of xml.split(`</${name}>`).slice(0, -1)) {
    let last: RegExpExecArray | undefined;
    for (const match of piece.matchAll(open)) if (!match[0].endsWith("/>")) last = match;
    if (last) found.push({ attributes: last[1] ?? "", inner: piece.slice(last.index + last[0].length) });
  }
  return found;
}

const textRuns = (fragment: string, tag: string) =>
  [...fragment.matchAll(new RegExp(`<${tag}(?:\\s[^<>]*)?>([^<]*)</${tag}>`, "g"))].map(match => unescapeXml(match[1] ?? "")).join("");

async function docxSections(bytes: Uint8Array): Promise<Section[]> {
  const xml = await openArchive(bytes)("word/document.xml");
  if (xml === null) reject("This file is not a Word document.");
  const sections: Section[] = [];
  let heading = "Document";
  let body: string[] = [];
  const flush = () => {
    if (body.length) sections.push({ text: body.join("\n"), locator: { section: heading } });
    body = [];
  };
  // One piece per paragraph. Table cells and text boxes contribute their paragraphs in order.
  for (const paragraph of xml.split("</w:p>")) {
    let text = "";
    for (const run of paragraph.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<w:(?:tab|br|cr)\b[^<>]*\/>/g))
      text += run[1] === undefined ? " " : unescapeXml(run[1]);
    text = text.trim();
    if (!text) continue;
    if (/<w:pStyle\s[^<>]*w:val="(?:Heading\s?[1-9]|Title)"|<w:outlineLvl\s/i.test(paragraph)) {
      flush();
      heading = text.slice(0, 255).trim();
    } else {
      body.push(text);
    }
  }
  flush();
  return sections;
}

function columnOrder(column: string): number {
  let order = 0;
  for (const letter of column) order = order * 26 + letter.charCodeAt(0) - 64;
  return order;
}

async function xlsxSections(bytes: Uint8Array): Promise<Section[]> {
  const part = openArchive(bytes);
  const workbook = await part("xl/workbook.xml");
  const relations = await part("xl/_rels/workbook.xml.rels");
  if (workbook === null || relations === null) reject("This file is not an Excel workbook.");
  const targets = new Map<string, string>();
  for (const [tag] of relations.matchAll(/<Relationship\s[^<>]*>/g)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    // Only parts inside this archive are read. External targets are never followed.
    if (id && target && attribute(tag, "TargetMode") !== "External" && !target.includes(".."))
      targets.set(id, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  }
  // Phonetic guides repeat the text in another script and are not part of the cell value.
  const plain = (fragment: string) =>
    textRuns(fragment.split("</rPh>").map(piece => piece.split("<rPh")[0] ?? "").join(""), "t");
  const shared = elements(((await part("xl/sharedStrings.xml")) ?? "").replace(/<si\s*\/>/g, "<si></si>"), "si")
    .map(item => plain(item.inner));

  const sections: Section[] = [];
  const sheets = [...workbook.matchAll(/<sheet\s[^<>]*>/g)];
  if (sheets.length > MAX_SHEETS) reject(`This workbook has more than ${MAX_SHEETS} sheets.`);
  for (const [tag] of sheets) {
    const sheet = attribute(tag, "name")?.trim().slice(0, 255);
    const xml = await part(targets.get(attribute(tag, "r:id") ?? ""));
    if (!sheet || xml === null) continue;
    let headers: Map<string, string> | undefined;
    let previous = 0;
    for (const { attributes, inner } of elements(xml, "row")) {
      const row = Number(attribute(attributes, "r") ?? previous + 1);
      if (!Number.isSafeInteger(row) || row <= previous) reject("This workbook has invalid row numbers.");
      previous = row;
      const cells = new Map<string, string>();
      let index = 0;
      for (const cell of elements(inner, "c")) {
        index += 1;
        const column = /^[A-Z]{1,3}/.exec(attribute(cell.attributes, "r") ?? "")?.[0] ?? `#${index}`;
        const type = attribute(cell.attributes, "t");
        // Cached values only. Formula text is dropped and never evaluated.
        const raw = textRuns(cell.inner, "v");
        const value = (type === "inlineStr" ? plain(cell.inner) : type === "s" ? shared[Number(raw)] ?? "" : raw).trim();
        if (value) cells.set(column, value);
      }
      if (cells.size === 0) continue;
      if (!headers) { headers = cells; continue; }
      const text = [...cells].sort(([a], [b]) => columnOrder(a) - columnOrder(b))
        .map(([column, value]) => `${headers!.get(column) ?? column}: ${value}`).join(" | ");
      sections.push({ text, locator: { sheet, row } });
      if (sections.length > MAX_SECTIONS) reject(`This workbook has more than ${MAX_SECTIONS} rows. Split it and connect each part.`);
    }
  }
  return sections;
}

export interface IntakeOptions {
  /** PDF parser shipped by the bundle. Without it, .pdf files are refused and nothing is guessed. */
  readonly openPdf?: OpenPdf;
}

/** File types the picker offers. PDF files are offered only when a parser is available. */
export function intakeAccept(sourceType: IntakeSourceType, options: IntakeOptions = {}): string {
  return sourceType === "pdf" && options.openPdf ? ".pdf," + INTAKE_ACCEPT.pdf : INTAKE_ACCEPT[sourceType];
}

export async function readKnowledgeFile(
  file: Pick<File, "name" | "size" | "arrayBuffer">,
  sourceType: IntakeSourceType,
  options: IntakeOptions = {}
): Promise<IntakeResult> {
  try {
    const dot = file.name.lastIndexOf(".");
    const extension = dot > 0 ? file.name.slice(dot).toLowerCase() : "";
    const title = (dot > 0 ? file.name.slice(0, dot) : file.name).trim().slice(0, 255) || "Untitled";
    const native = sourceType === "pdf" && extension === ".pdf";
    if (native && !options.openPdf)
      reject("PDF text extraction is not available here. Upload the extracted sections as a .json file with page numbers.");
    if (!native && !INTAKE_ACCEPT[sourceType]?.split(",").includes(extension))
      reject(`Unsupported file for this type. Use ${(INTAKE_ACCEPT[sourceType] ?? "a supported type").replaceAll(",", ", ")}.`);
    const archive = native || extension === ".docx" || extension === ".xlsx";
    if (file.size === 0) reject("This file is empty.");
    if (file.size > (archive ? MAX_ARCHIVE_BYTES : MAX_TEXT_BYTES)) reject("This file is too large.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (native) {
      let sections: Section[];
      try {
        sections = await pdfPageSections(bytes, options.openPdf!);
      } catch (error) {
        reject(error instanceof PdfRejected ? error.message : "Could not read this PDF.");
      }
      return { ok: true, title, content: located(sourceType, sections), sections: sections.length };
    }
    if (archive) {
      const sections = extension === ".docx" ? await docxSections(bytes) : await xlsxSections(bytes);
      return { ok: true, title, content: located(sourceType, sections), sections: sections.length };
    }
    const text = decode(bytes);
    if (extension === ".json") {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { reject("This file is not valid JSON."); }
      const sections = extracted.safeParse(parsed);
      if (!sections.success) reject("Sections must be a list of { text, locator } with page, section, or sheet and row.");
      return { ok: true, title, content: located(sourceType, sections.data), sections: sections.data.length };
    }
    if (!text.trim()) reject("This file is empty.");
    if (text.length > MAX_CONTENT_CHARS)
      reject(`This file is longer than ${MAX_CONTENT_CHARS.toLocaleString("en-US")} characters. Split it and connect each part.`);
    return { ok: true, title, content: text, sections: null };
  } catch (error) {
    return { ok: false, reason: error instanceof Rejected ? error.message : "Could not read this file." };
  }
}
