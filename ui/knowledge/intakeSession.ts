import { readKnowledgeFile, type IntakeResult, type IntakeSourceType } from "./fileIntake";

// State for the local file intake form (P10). It guarantees that content from an earlier
// file or an earlier draft is never left in the form when a new import is pending, fails,
// is replaced or is cancelled, so only what the user can currently see is ever connected.

export interface IntakeDraft {
  readonly title: string;
  readonly content: string;
  /** A file is being read. Nothing can be connected or edited until it settles. */
  readonly busy: boolean;
  /** The file the current content came from, or null when the user typed or edited it. */
  readonly fileName: string | null;
  readonly sections: number | null;
  readonly notice: string;
}

export const emptyDraft: IntakeDraft = { title: "", content: "", busy: false, fileName: null, sections: null, notice: "" };

export function canConnect(draft: IntakeDraft): boolean {
  return !draft.busy && draft.title.trim().length > 0 && draft.content.trim().length > 0;
}

type Reader = (file: Pick<File, "name" | "size" | "arrayBuffer">, sourceType: IntakeSourceType) => Promise<IntakeResult>;
export type IntakeOutcome = "loaded" | "failed" | "stale" | "cleared";

export class IntakeSession {
  private token = 0;

  constructor(
    private draft: IntakeDraft,
    private readonly publish: (draft: IntakeDraft) => void,
    private readonly read: Reader = readKnowledgeFile
  ) {}

  current(): IntakeDraft {
    return this.draft;
  }

  private set(patch: Partial<IntakeDraft>): void {
    this.draft = { ...this.draft, ...patch };
    this.publish(this.draft);
  }

  private fromFile(): boolean {
    return this.draft.busy || this.draft.fileName !== null;
  }

  /** The user typed in the form. Ignored while a file is being read. */
  edit(patch: { readonly title?: string; readonly content?: string }): void {
    if (this.draft.busy) return;
    this.set(patch.content === undefined ? { title: patch.title ?? this.draft.title }
      : { ...patch, fileName: null, sections: null, notice: "" });
  }

  /** The source type changed, so a file read for the previous type no longer applies. */
  changeType(): void {
    ++this.token;
    this.set(this.fromFile() ? { ...emptyDraft } : { busy: false, notice: "" });
  }

  /** A successful connection consumed the draft. The same file is not offered again as loaded. */
  connected(): void {
    ++this.token;
    this.set({ busy: false, fileName: null, sections: null, notice: "" });
  }

  async select(file: Pick<File, "name" | "size" | "arrayBuffer"> | undefined, sourceType: IntakeSourceType): Promise<IntakeOutcome> {
    const token = ++this.token;
    if (!file) {
      // The picker was cancelled or the selection was removed.
      this.set(this.fromFile() ? { ...emptyDraft, notice: "File selection cleared. Nothing is loaded." } : { busy: false });
      return "cleared";
    }
    // Earlier content is dropped before reading. A slow or failed import leaves nothing to connect.
    this.set({ ...emptyDraft, busy: true, notice: `Reading "${file.name}"…` });
    let result: IntakeResult;
    try {
      result = await this.read(file, sourceType);
    } catch {
      result = { ok: false, reason: "Could not read this file." };
    }
    if (token !== this.token) return "stale";
    if (!result.ok) {
      this.set({ ...emptyDraft, notice: `Could not load "${file.name}". ${result.reason} Nothing was loaded.` });
      return "failed";
    }
    this.set({
      busy: false, title: result.title, content: result.content, fileName: file.name, sections: result.sections,
      notice: `Loaded "${file.name}"${result.sections === null ? "" : ` as ${result.sections} cited section(s)`}. Review the content, then connect.`
    });
    return "loaded";
  }
}
