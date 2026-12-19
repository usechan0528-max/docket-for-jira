import type { ActivityRow, CommitResult, ResultStore, StoredResult } from "./types.js";

/**
 * Reference in-memory ResultStore. The Forge implementation should map commit onto one
 * conditional write (Track A RevisionStore: versioned record + history in one row).
 */
export class MemoryResultStore implements ResultStore {
  private readonly results = new Map<string, StoredResult>();
  private readonly withheld = new Map<string, { version: number; source: number }>();
  private readonly rows = new Map<string, ActivityRow[]>();

  async get(issueId: string): Promise<StoredResult | null> {
    const found = this.results.get(issueId);
    return found ? structuredClone(found) : null;
  }

  async commit(input: Parameters<ResultStore["commit"]>[0]): Promise<CommitResult> {
    const current = this.results.get(input.issueId);
    if ((current?.resultVersion ?? 0) !== input.expectedResultVersion) return { ok: false, reason: "version_conflict" };
    const fence = this.withheld.get(input.issueId);
    if (fence && input.result.sourceVersion < fence.source) return { ok: false, reason: "version_conflict" };
    const resultVersion = (fence?.version ?? input.expectedResultVersion) + 1;
    const rows = input.activity.map(row => ({ ...row, id: `${row.requestId}@${resultVersion}`, resultVersion }));
    const ids = new Set(rows.map(r => r.id));
    if (ids.size !== rows.length) return { ok: false, reason: "version_conflict" };
    this.withheld.delete(input.issueId);
    this.results.set(input.issueId, structuredClone({ ...input.result, resultVersion }));
    this.rows.set(input.issueId, [...(this.rows.get(input.issueId) ?? []), ...structuredClone(rows)]);
    return { ok: true, resultVersion };
  }

  async withhold(issueId: string, expectedVersion: number, sourceVersion: number): Promise<boolean> {
    const result = this.results.get(issueId);
    if (!result || result.resultVersion !== expectedVersion) return false;
    this.withheld.set(issueId, { version: result.resultVersion, source: Math.max(result.sourceVersion, sourceVersion) });
    await this.remove(issueId);
    return true;
  }

  async remove(issueId: string): Promise<void> {
    this.results.delete(issueId);
    this.rows.delete(issueId);
  }

  async list(): Promise<StoredResult[]> {
    return [...this.results.values()].map(r => structuredClone(r));
  }

  async activity(): Promise<ActivityRow[]> {
    return [...this.rows.values()].flat().map(r => ({ ...r }));
  }
}
