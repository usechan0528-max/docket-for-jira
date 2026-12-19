import { createHash, randomUUID } from "node:crypto";
import { diffAssessments } from "../domain/requests/views.js";
import type { ActivityRow, CommitResult, ResultStore, StoredResult } from "./project/types.js";
import { RevisionStore, type Scope } from "./storage.js";

type Project = Extract<Scope, { area: "project" }>;
type Input = Parameters<ResultStore["commit"]>[0];
type Fence = { issueHash: string; resultVersion: number; sourceVersion: number; generation: string };
type Snapshot = { results: StoredResult[]; activity: ActivityRow[]; removed: Fence[] };
const resource = "project-results-v1";
const empty: Snapshot = { results: [], activity: [], removed: [] };
const conflict = { ok: false, reason: "version_conflict" } as const;
const issueHash = (id: string) => createHash("sha256").update(id).digest("hex");
class Rejected extends Error {}

function activityRows(input: Input, previous: StoredResult | undefined, resultVersion: number): ActivityRow[] {
  const next = input.result.assessment;
  const expected = diffAssessments(previous?.assessment ?? null, next);
  const supplied = new Map(input.activity.map(row => [row.requestId, row]));
  if (expected.length !== input.activity.length || supplied.size !== expected.length) throw new Rejected();
  return expected.map(change => {
    const row = supplied.get(change.requestId);
    if (!row || row.projectId !== next.projectId || row.issueId !== input.issueId ||
        row.actor !== "agent" || row.policyVersion !== next.policyVersion ||
        row.change !== change.change || row.from !== change.from || row.to !== change.to) throw new Rejected();
    return {
      ...change, projectId: next.projectId, policyVersion: next.policyVersion, at: row.at,
      actor: "agent", id: change.requestId + "@" + resultVersion, resultVersion
    };
  });
}

/**
 * Internal project runtime storage, not a user-facing read API. Callers must
 * revalidate individual source ACLs before projecting results to a viewer.
 * Use one instance per independent worker to keep read fences isolated.
 */
export class ProjectResultStore implements ResultStore {
  private readonly observed = new Map<string, string>();
  private readonly scope: Project;

  constructor(private readonly revisions: RevisionStore, scope: Project,
    private readonly current: () => boolean = () => true) {
    if (scope.area !== "project") throw Error("INVALID_SCOPE");
    this.scope = { ...scope };
  }

  private async snapshot(): Promise<Snapshot> {
    if (!this.current()) return empty;
    const row = await this.revisions.read<Snapshot>(this.scope, resource);
    return this.current() && row ? row.value : empty;
  }

  async get(issueId: string): Promise<StoredResult | null> {
    const state = await this.snapshot();
    if (!this.current()) return null;
    const result = state.results.find(r => r.assessment.issueId === issueId);
    const key = issueHash(issueId);
    const removed = state.removed.find(f => f.issueHash === key);
    if (removed) this.observed.set(key, removed.generation);
    else this.observed.delete(key);
    return result ?? null;
  }

  async list(): Promise<StoredResult[]> {
    const state = await this.snapshot();
    return this.current() ? [...state.results] : [];
  }

  async activity(): Promise<ActivityRow[]> {
    const state = await this.snapshot();
    return this.current() ? [...state.activity] : [];
  }

  async commit(value: Input): Promise<CommitResult> {
    const input = structuredClone(value);
    const { issueId, expectedResultVersion, result } = input;
    const { assessment, sourceVersion } = result;
    if (!this.current() || !issueId || assessment.issueId !== issueId ||
        assessment.installationId !== this.scope.installationId || assessment.projectId !== this.scope.projectId ||
        assessment.status !== "current" || !Number.isSafeInteger(sourceVersion) || sourceVersion < 0 ||
        assessment.requests.some(r => r.issueId !== issueId) ||
        new Set(assessment.requests.map(r => r.id)).size !== assessment.requests.length) return conflict;
    const key = issueHash(issueId);
    const observed = this.observed.get(key);
    try {
      return await this.revisions.transition<Snapshot, CommitResult>(this.scope, resource, empty, state => {
        const previous = state.results.find(r => r.assessment.issueId === issueId);
        const fence = state.removed.find(f => f.issueHash === key);
        if (!this.current() || expectedResultVersion !== (previous?.resultVersion ?? 0) ||
            (fence && observed !== fence.generation) ||
            sourceVersion < (previous?.sourceVersion ?? fence?.sourceVersion ?? 0)) throw new Rejected();

        const resultVersion = (previous?.resultVersion ?? fence?.resultVersion ?? 0) + 1;
        const rows = activityRows(input, previous, resultVersion);
        const results = state.results.filter(r => r.assessment.issueId !== issueId);
        results.push({ assessment, sourceVersion, resultVersion });
        return {
          state: { results, activity: state.activity.concat(rows), removed: state.removed.filter(f => f !== fence) },
          result: { ok: true, resultVersion }
        };
      });
    } catch (error) {
      // A concurrent first INSERT can lose the unique-key race before UPDATE CAS is possible.
      if (error instanceof Rejected || (error instanceof Error &&
          (error.message === "VERSION_CONFLICT" || error.message === "UNIQUE constraint failed: docket_state.record_key" ||
            ("code" in error && error.code === "ER_DUP_ENTRY")))) return conflict;
      throw error;
    }
  }

  async remove(issueId: string): Promise<void> {
    await this.invalidate(issueId);
  }

  async withhold(issueId: string, expectedVersion: number, sourceVersion = 0): Promise<boolean> {
    try {
      await this.invalidate(issueId, expectedVersion, sourceVersion);
      return true;
    } catch (cause) {
      if (cause instanceof Rejected) return false;
      throw cause;
    }
  }

  private async invalidate(issueId: string, expectedVersion?: number, sourceVersion = 0): Promise<void> {
    const key = issueHash(issueId);
    const generation = randomUUID();
    this.observed.delete(key);
    await this.revisions.transition<Snapshot, void>(this.scope, resource, empty, state => {
      if (!this.current()) throw Error("NOT_AVAILABLE");
      const previous = state.results.find(r => r.assessment.issueId === issueId);
      const fence = state.removed.find(f => f.issueHash === key);
      if (expectedVersion !== undefined && (!previous || previous.resultVersion !== expectedVersion))
        throw new Rejected();
      const removed = state.removed.filter(f => f !== fence);
      removed.push({
        issueHash: key,
        resultVersion: previous?.resultVersion ?? fence?.resultVersion ?? 0,
        sourceVersion: Math.max(sourceVersion, previous?.sourceVersion ?? fence?.sourceVersion ?? 0),
        generation
      });
      return {
        state: { removed, results: state.results.filter(r => r.assessment.issueId !== issueId),
          activity: state.activity.filter(row => row.issueId !== issueId) },
        result: undefined
      };
    });
  }
}
