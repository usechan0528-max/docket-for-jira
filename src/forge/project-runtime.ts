import { issueFingerprint } from "../domain/requests/sources.js";
import { ProjectRuntime, type ProjectRuntimeOptions, type ResultStore, type StoredResult } from "./project/index.js";
import { projectEvidence } from "./project-evidence.js";
import { ProjectResultStore } from "./project-results.js";
import type { RevisionStore } from "./storage.js";

export interface ProjectGrant {
  installationId: string;
  projectId: string;
  accountId: string;
  enabled: boolean;
  canRead: boolean;
  canAnalyze: boolean;
  /** Invalidated on access, stop-generation or policy changes, including during SQL retries. */
  current(): boolean;
}
export interface ProjectServiceOptions extends Omit<ProjectRuntimeOptions, "store" | "jira"> {
  accountId: string;
  revisions: RevisionStore;
  access: () => Promise<ProjectGrant | null>;
  dispatches?: Parameters<typeof projectEvidence>[1];
  excludedLabels?: readonly string[];
}
const denied = () => Error("NOT_AVAILABLE");

/**
 * Construct per caller/worker, never cache across resolver invocations.
 * Supply server-derived grants and an execution-gated interpreter + shared budget.
 * Only the filtered projections below may leave the worker.
 */
export function createProjectRuntime(options: ProjectServiceOptions) {
  const { installationId, projectId, accountId, revisions, interpreter, access } = options;
  const scope = { installationId, projectId, area: "project" as const };
  const jira = projectEvidence(scope, options.dispatches);
  const policy = { ...options.policy };
  const excluded = new Set(options.excludedLabels);
  const permitted = (grant: ProjectGrant | null, write: boolean) =>
    !!accountId.trim() && grant?.installationId === installationId && grant.projectId === projectId &&
    grant.accountId === accountId && grant.enabled === true && grant.canRead === true &&
    (!write || grant.canAnalyze === true) && grant.current() === true;

  async function check(write = true) {
    const grant = await access();
    if (!grant || !permitted(grant, write)) throw denied();
    return grant;
  }

  const storage = (grant: ProjectGrant, write: boolean) =>
    new ProjectResultStore(revisions, scope, () => permitted(grant, write));

  async function matches(record: Pick<StoredResult, "assessment">, write: boolean) {
    const a = record.assessment;
    if (a.installationId !== installationId || a.projectId !== projectId ||
        a.policyVersion !== policy.version || a.status !== "current") return false;
    const grant = await check(write);
    const latest = await jira.getIssue(a.issueId);
    if (!permitted(grant, write) || latest.kind !== "facts" || !latest.facts.complete ||
        latest.labels.some(label => excluded.has(label))) return false;
    const facts = latest.facts;
    return facts.issueKey === a.issueKey && facts.status.category === a.jiraStatus.category &&
      facts.status.name === a.jiraStatus.name &&
      issueFingerprint(facts, policy.version, a.interpreter) === a.fingerprint;
  }

  // Preserve the store's per-worker generation fence across get and commit.
  let worker: ProjectResultStore | undefined;
  let lease: ProjectGrant | undefined;
  const store: ResultStore = {
    async get(id) {
      await check();
      if (!worker || !lease || !permitted(lease, true)) throw denied();
      return worker.get(id);
    },
    async commit(input) {
      if (!worker || !lease || !await matches(input.result, true)) throw denied();
      await check();
      if (!permitted(lease, true)) throw denied();
      return worker.commit(input);
    },
    async withhold(id, expectedVersion, sourceVersion) {
      await check();
      if (!worker || !lease || !permitted(lease, true)) throw denied();
      return worker.withhold(id, expectedVersion, sourceVersion);
    },
    // An asUser access failure must never delete another viewer's shared results.
    async remove() { throw denied(); },
    async list() { throw denied(); },
    async activity() { throw denied(); }
  };

  const runtime = new ProjectRuntime({
    installationId, projectId, store, policy, clock: options.clock, dailyLimit: options.dailyLimit,
    signals: options.signals, roles: options.roles, budget: options.budget,
    interpreter: {
      role: interpreter.role, modelVersion: interpreter.modelVersion,
      async interpret(input) {
        await check();
        if (!lease || !permitted(lease, true)) throw denied();
        return interpreter.interpret(input);
      }
    },
    jira: {
      async listIssues(project, cursor) {
        const grant = await check();
        const page = await jira.listIssues(project, cursor);
        if (!permitted(grant, true)) throw denied();
        return page;
      },
      async getIssue(id) {
        const grant = await check();
        const item = await jira.getIssue(id);
        if (!permitted(grant, true) || item.kind !== "facts" || !item.facts.complete) throw denied();
        return item;
      }
    }
  });
  runtime.enable();
  runtime.setExcludedLabels([...excluded]);

  async function run<T>(work: () => Promise<T>): Promise<T> {
    if (lease) throw denied();
    try {
      const grant = await check();
      if (lease) throw denied();
      lease = grant;
      try {
        worker = storage(grant, true);
        const result = await work();
        if (!permitted(grant, true)) throw denied();
        await check();
        return result;
      } finally {
        worker = undefined;
        lease = undefined;
      }
    } catch {
      throw denied();
    }
  }

  async function visible() {
    const grant = await check(false);
    const reader = storage(grant, false);
    const records: StoredResult[] = [];
    for (const record of await reader.list()) {
      if (await matches(record, false)) records.push(record);
    }
    if (!permitted(grant, false)) throw denied();
    await check(false);
    return { grant, reader, records };
  }

  return {
    reconcile: (settings?: Parameters<ProjectRuntime["reconcile"]>[0]) => run(() => runtime.reconcile(settings)),
    runPending: (settings?: Parameters<ProjectRuntime["runPending"]>[0]) => run(() => runtime.runPending(settings)),
    analyzeNow: (issueId: string) => run(() => runtime.analyzeNow(issueId)),
    async results() {
      try {
        const { records } = await visible();
        return records.map(({ assessment: a }) => ({
          issueId: a.issueId, issueKey: a.issueKey, jiraStatus: a.jiraStatus, requests: a.requests
        }));
      } catch { return []; }
    },
    async activity() {
      try {
        const { reader, grant, records } = await visible();
        const rows = await reader.activity();
        await check(false);
        if (!permitted(grant, false)) return [];
        // Earlier activity rows lack source revisions, so only expose verifiable current changes.
        return rows.filter(row => records.some(({ assessment, resultVersion }) =>
          row.issueId === assessment.issueId && row.resultVersion === resultVersion &&
          assessment.requests.some(r => r.id === row.requestId)));
      } catch { return []; }
    }
  };
}
