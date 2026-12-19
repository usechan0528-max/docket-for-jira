// Page-level PDF text extraction (P10). The parser itself is injected so this module carries
// no dependency: it accepts the document interface of pdf.js (`getDocument(...).promise`).
// Extracted text is untrusted reference data. Links, scripts, forms and annotations are never read.

export interface PdfTextItem { readonly str?: string; readonly hasEOL?: boolean }
export interface PdfPage {
  getTextContent(): Promise<{ readonly items: readonly PdfTextItem[] }>;
  cleanup?(): unknown;
}
export interface PdfDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  destroy?(): Promise<unknown> | unknown;
}
export type OpenPdf = (data: Uint8Array) => Promise<PdfDocument>;
export type PdfSection = { text: string; locator: { page: number } };

export class PdfRejected extends Error {}

export const MAX_PDF_PAGES = 500;
const MAX_PDF_CHARS = 40_000;

let registered: OpenPdf | undefined;
/** Called once by the bundle entry that ships a PDF parser. Without it, PDF files are refused. */
export function registerPdfParser(open: OpenPdf | undefined): void {
  registered = open;
}
export function registeredPdfParser(): OpenPdf | undefined {
  return registered;
}

export function isPdf(bytes: Uint8Array): boolean {
  // "%PDF-" within the first kilobyte, as readers accept a short preamble.
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 4 < head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true;
  }
  return false;
}

function pageText(items: readonly PdfTextItem[]): string {
  let text = "";
  for (const item of items) {
    if (typeof item.str === "string") text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

/** One section per page that has selectable text, cited by its 1-based page number. */
export async function pdfPageSections(bytes: Uint8Array, open: OpenPdf): Promise<PdfSection[]> {
  if (!isPdf(bytes)) throw new PdfRejected("This file is not a PDF.");
  let document: PdfDocument | undefined;
  try {
    try {
      // The parser may transfer the buffer to a worker, so it gets its own copy.
      document = await open(bytes.slice());
    } catch (error) {
      throw new PdfRejected(error instanceof Error && error.name === "PasswordException"
        ? "Password-protected PDFs are not supported." : "Could not read this PDF.");
    }
    const pages = document.numPages;
    if (!Number.isSafeInteger(pages) || pages < 1) throw new PdfRejected("Could not read this PDF.");
    if (pages > MAX_PDF_PAGES)
      throw new PdfRejected(`This PDF has more than ${MAX_PDF_PAGES} pages. Split it and connect each part.`);
    const sections: PdfSection[] = [];
    let total = 0;
    for (let number = 1; number <= pages; number++) {
      let text: string;
      try {
        const page = await document.getPage(number);
        text = pageText((await page.getTextContent()).items);
        page.cleanup?.();
      } catch {
        throw new PdfRejected("Could not read this PDF.");
      }
      if (!text) continue;
      total += text.length;
      if (total > MAX_PDF_CHARS) throw new PdfRejected("The extracted text is too large. Split the file and connect each part.");
      sections.push({ text, locator: { page: number } });
    }
    if (sections.length === 0)
      throw new PdfRejected("No selectable text was found in this PDF. Scanned pages are not supported.");
    return sections;
  } finally {
    try { await document?.destroy?.(); } catch { /* Releasing the parser must not mask the result. */ }
  }
}
