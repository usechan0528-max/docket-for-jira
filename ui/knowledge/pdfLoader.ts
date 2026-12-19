import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { registerPdfParser } from "./pdfText";

// Isolate each import, including overlapping selections. Never run a fallback parser on the UI thread.
registerPdfParser(async data => {
  const pdf = await import("pdfjs-dist");
  const port = new Worker(workerUrl, { type: "module" });
  const worker = pdf.PDFWorker.create({ port });
  let timeout: number;
  const failure = new Promise<never>((_, reject) => {
    const stop = () => reject(new Error("PDF worker unavailable"));
    port.onerror = stop;
    port.onmessageerror = stop;
    timeout = window.setTimeout(stop, 30000);
  });
  const release = () => {
    window.clearTimeout(timeout);
    worker.destroy();
    port.terminate();
  };
  try {
    const loading = pdf.getDocument({
      data, worker, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false,
      useWasm: false, enableXfa: false, stopAtErrors: true, verbosity: pdf.VerbosityLevel.ERRORS
    });
    const document = await Promise.race([loading.promise, failure]);
    return {
      numPages: document.numPages,
      async getPage(number) {
        const page = await Promise.race([document.getPage(number), failure]);
        return {
          async getTextContent() {
            const content = await Promise.race([page.getTextContent(), failure]);
            return { items: content.items.filter(item => "str" in item) };
          },
          cleanup: () => page.cleanup()
        };
      },
      async destroy() {
        try { await Promise.race([loading.destroy(), failure]); }
        finally { release(); }
      }
    };
  } catch (error) {
    release();
    throw error;
  }
});
