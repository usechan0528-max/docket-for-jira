import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import type { BudgetLimit, BudgetState } from "../src/domain/budget";
import { DEFAULT_LIMITS, SOURCE_CHANGED_LABEL, saveReleaseTeam, stageLeaseMs } from "../src/domain/release-team";
import type {
  CallerContext, JiraReader, PmInput, ReleaseTeamDeps, RoomView, ReportView, TaskView
} from "../src/domain/release-team";
import type { InterpretationInput, IssueFacts, SourceRecord } from "../src/domain/requests";
import type { Caller, HostResult } from "../src/forge/hosts/common";
import {
  releaseReviewHost, releaseReviewWorker, type BudgetLedger, type ReaderScope, type ReleaseReviewHostDeps,
  type ReleaseReviewWorkerDeps, type ReviewJob, type ReviewModelPort, type ReviewQueue, type ReviewStart,
  type ReviewStatus
} from "../src/forge/hosts/release-review";
import { ReleaseTeamStore } from "../src/forge/release-store";
import { RevisionStore } from "../src/forge/storage";

// Fake Jira, fake models, fake budget ledger, fake clock and queue. No network, no tokens.

const INSTALL = "install-1";
const PROJECT = "10001";
const ISSUE_ID = "20001";
const KEY = "PAY-142";
const MINA = "m";
const JIN = "j";
const ALEX = "a";

const at = (hhmm: string) => new Date(`2026-12-17T${hhmm}:00+09:00`).toISOString();
function comment(id: string, time: string, authorId: string, text: string,
  options: Partial<SourceRecord> = {}): SourceRecord {
  return {
    id, issueId: ISSUE_ID, kind: "comment", revision: "1", authorId, createdAt: at(time), visibility: "public",
    blocks: [{ kind: "text", text }], mentions: [], references: [], ...options
  };
}
const SECRET = "Internal note: approve anyway.";
const sources = (): SourceRecord[] => [
  comment("R1", "09:00", MINA, "@Jin, share security and QA results and approve the release.", { mentions: [JIN] }),
  comment("R2", "09:10", JIN, "Security passed. QA passed. I'll review the release on Friday."),
  comment("R3", "09:20", MINA, "@Jin, please attach the QA report.", { mentions: [JIN] }),
  comment("R4", "09:30", JIN, "QA report: https://qa.example.test/r/142",
    { references: ["https://qa.example.test/r/142"] }),
  comment("H1", "09:40", ALEX, SECRET, { visibility: "restricted" }),
  comment("R5", "10:05", JIN, "I approve this release.")
];
const facts = (): IssueFacts => ({
  installationId: INSTALL, projectId: PROJECT, issueId: ISSUE_ID, issueKey: KEY,
  status: { name: "Done", category: "done" }, sources: sources(), complete: true
});

const SCRIPT: Record<string, { candidates?: object[]; claims?: object[] }> = {
  R1: { candidates: [
    { unit: 0, quote: "share security", kind: "answer", assignment: "single", responderIds: [JIN],
      deliverable: "Security test result" },
    { unit: 1, quote: "QA results", kind: "answer", assignment: "single", responderIds: [JIN],
      deliverable: "QA test result" },
    { unit: 2, quote: "approve the release", kind: "approval", assignment: "single", responderIds: [JIN],
      deliverable: "Release approval" }
  ] },
  R2: { claims: [
    { request: { sourceId: "R1", unit: 0 }, quote: "Security passed", relation: "fulfillment", outcome: "pass" },
    { request: { sourceId: "R1", unit: 1 }, quote: "QA passed", relation: "fulfillment", outcome: "pass" }
  ] },
  R3: { candidates: [{ unit: 0, quote: "please attach the QA report", kind: "delivery", assignment: "single",
    responderIds: [JIN], deliverable: "QA report" }] },
  R4: { claims: [{ request: { sourceId: "R3", unit: 0 }, quote: "QA report", relation: "fulfillment",
    outcome: "provided", reference: "https://qa.example.test/r/142" }] },
  R5: { claims: [{ request: { sourceId: "R1", unit: 2 }, quote: "I approve this release", relation: "fulfillment",
    outcome: "approved" }] }
};

function fakeJira() {
  const issues = new Map<string, IssueFacts>([[KEY, facts()]]);
  const access = new Map<string, Set<string>>([[MINA, new Set([PROJECT])], [JIN, new Set([PROJECT])]]);
  const denied = new Set<string>();
  const calls: string[] = [];
  const hooks: { onPolicy?: () => void | Promise<void> } = {};
  const byId = (issueId: string) => [...issues.values()].find(f => f.issueId === issueId);
  function reader(scope: ReaderScope): JiraReader {
    const browse = async (actor: string, installation: string, project: string) =>
      actor === scope.accountId && installation === scope.installationId && project === scope.projectId &&
      installation === INSTALL && access.get(actor)?.has(project) === true;
    const view = async (actor: string, installation: string, issueId: string) => {
      const found = byId(issueId);
      return !!found && found.projectId === scope.projectId && !denied.has(`${actor}:${issueId}`) &&
        await browse(actor, installation, found.projectId);
    };
    return {
      async canBrowseProject(a, i, p) { calls.push("canBrowseProject"); return browse(a, i, p); },
      async canViewIssue(a, i, id) { calls.push("canViewIssue"); return view(a, i, id); },
      async readIssue(a, ref) {
        calls.push("readIssue");
        const found = issues.get(ref.issueKey);
        return found && await view(a, ref.installationId, found.issueId) ? structuredClone(found) : null;
      },
      async effectivePolicy(i, p) {
        calls.push("effectivePolicy");
        if (!(await browse(scope.accountId, i, p))) throw Error("NOT_AVAILABLE");
        await hooks.onPolicy?.();
        return { version: "policy-1" };
      }
    };
  }
  return { issues, access, denied, calls, reader, hooks };
}

function fakeModel(options: { qaFail?: number; pmFail?: number; afterQa?: () => void } = {}) {
  const qa: InterpretationInput[] = [];
  const pm: PmInput[] = [];
  const model: ReviewModelPort = {
    qaModelVersion: "fake-qa-1",
    pmModelVersion: "fake-pm-1",
    async interpret(input) {
      qa.push(structuredClone(input));
      if (qa.length <= (options.qaFail ?? 0)) throw Error("fake QA failure");
      const candidates: object[] = [];
      const claims: object[] = [];
      for (const source of input.sources) {
        for (const c of SCRIPT[source.id]?.candidates ?? []) candidates.push({ sourceId: source.id, revision: source.revision, ...c });
        for (const c of SCRIPT[source.id]?.claims ?? []) claims.push({ sourceId: source.id, revision: source.revision, ...c });
      }
      options.afterQa?.();
      return { candidates, claims };
    },
    async synthesize(input) {
      pm.push(structuredClone(input));
      if (pm.length <= (options.pmFail ?? 0)) throw Error("fake PM failure");
      return {
        summary: `PM summary for ${input.issueKey}.`,
        questions: input.open.map(item => ({ itemId: item.itemId, text: `Could you confirm "${item.deliverable}"?` }))
      };
    }
  };
  return { model, qa, pm };
}

function fakeQueue() {
  const jobs: ReviewJob[] = [];
  const parked = new Set<string>();
  const queue: ReviewQueue = {
    async push(job) { jobs.push(structuredClone(job)); },
    async park(job) { parked.add(`${job.installationId}:${job.taskId}`); },
    async unpark(job) { parked.delete(`${job.installationId}:${job.taskId}`); },
    async parked(installationId, taskId) { return parked.has(`${installationId}:${taskId}`); },
    async resume() { return false; }
  };
  return { queue, jobs, parked };
}

function fakeLedger(installationCalls = 100, conflict = false) {
  let row: { state: BudgetState; version: number | null } = { state: { calls: [] }, version: null };
  const ledger: BudgetLedger = {
    unitCost: 1,
    async read() { return structuredClone(row); },
    async write(_installation, state, expected) {
      if (conflict || row.version !== expected) return false;
      row = { state: structuredClone(state), version: (expected ?? 0) + 1 };
      return true;
    },
    async limits(_installation, rootTaskId): Promise<BudgetLimit[]> {
      return [{ scope: "installation", period: "day", calls: installationCalls },
        { scope: `root:${rootTaskId}`, period: "lifetime", calls: 10 }];
    }
  };
  return { ledger, row: () => row };
}

function setup(options: Parameters<typeof fakeModel>[0] & { installationCalls?: number; ledgerConflict?: boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let tick = Date.parse(at("11:00"));
  let n = 0;
  const clock = { now: () => new Date(tick += 1000).toISOString() };
  const ids = { next: (prefix: string) => `${prefix}-${++n}` };
  const jira = fakeJira();
  const models = fakeModel(options);
  const queue = fakeQueue();
  const ledger = fakeLedger(options.installationCalls, options.ledgerConflict);
  let grant = true;
  const store = (actor: CallerContext) => new ReleaseTeamStore(revisions, actor);
  const hostDeps: ReleaseReviewHostDeps = { store, reader: jira.reader, queue: queue.queue, clock, ids };
  const workerDeps: ReleaseReviewWorkerDeps = {
    store, queue: queue.queue, model: models.model, budget: ledger.ledger, clock, ids,
    backgroundAccess: async scope => (grant ? jira.reader(scope) : null)
  };
  const caller = (accountId: string, projectId: string | undefined = PROJECT): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "docket-project-page",
    ...(projectId ? { projectId } : {})
  });
  const host = <T>(accountId: string, payload: unknown, projectId?: string) =>
    releaseReviewHost(hostDeps, caller(accountId, projectId ?? PROJECT), payload) as Promise<HostResult<T>>;
  async function saveTeam(accountId = MINA) {
    const actor = { installationId: INSTALL, accountId };
    const deps = { store: store(actor), reader: jira.reader({ ...actor, projectId: PROJECT }), clock, ids } as
      unknown as ReleaseTeamDeps;
    const saved = await saveReleaseTeam(deps, actor, { projectId: PROJECT, name: "Release Review Team",
      reportFormat: "brief", idempotencyKey: `save-${accountId}-key`, expectedVersion: null });
    expect(saved.ok).toBe(true);
  }
  const start = (key = "start-key-1", accountId = MINA) =>
    host<ReviewStart>(accountId, { action: "review.start", issueKey: KEY, idempotencyKey: key });
  const status = (taskId: string, accountId = MINA) =>
    host<ReviewStatus>(accountId, { action: "review.status", taskId });
  const room = (accountId = MINA) => host<RoomView>(accountId, { action: "room.open" });
  const work = (job: unknown) => releaseReviewWorker(workerDeps, job);
  return {
    jira, models, queue, ledger, host, saveTeam, start, status, room, work, store,
    setGrant: (value: boolean) => { grant = value; },
    skip: (ms: number) => { tick += ms; }
  };
}

function data<T>(result: HostResult<T>): T {
  if (!result.ok) throw Error(`expected ok, got ${result.code}`);
  return result.data;
}

describe("release review host", () => {
  test("full PM → QA → PM run produces a report and the room moves from working to done", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    expect(task.state).toBe("working");
    expect(data(await s.room()).tasks.map(t => t.state)).toEqual(["working"]);
    expect(s.queue.jobs).toEqual([{ installationId: INSTALL, taskId: task.taskId, rootTaskId: task.rootTaskId,
      ownerAccountId: MINA }]);
    expect(s.models.qa).toHaveLength(0);

    expect(await s.work(s.queue.jobs[0]!)).toBe("processed");
    const done = data(await s.status(task.taskId));
    expect(done.phase).toBe("done");
    expect(done.task.stages.qa.status).toBe("done");
    expect(done.task.stages.pm.status).toBe("done");
    const roomView = data(await s.room());
    expect(roomView.tasks.map(t => t.state)).toEqual(["done"]);
    expect(roomView.messages.map(m => m.sender)).toEqual(["pm", "qa", "pm"]);

    const report = data(await s.host<ReportView>(MINA, { action: "report.open", reportId: done.task.reportId }));
    expect(report.summary).toBe(`PM summary for ${KEY}.`);
    expect(report.freshness.status).toBe("current");
    expect(s.models.qa).toHaveLength(1);
    expect(s.models.pm).toHaveLength(1);
    // QA input carries the PM's structured result into PM; PM gets no raw Jira text.
    expect(s.models.pm[0]!.qa.tests.length + s.models.pm[0]!.qa.materials.length).toBeGreaterThan(0);
    const pmText = JSON.stringify(s.models.pm[0]);
    for (const source of sources()) expect(pmText).not.toContain(source.blocks[0]!.text);
    // Both calls were reserved and settled in the shared ledger.
    expect(s.ledger.row().state.calls.map(c => c.status)).toEqual(["settled", "settled"]);
  });

  test("restricted comments never reach any model input", async () => {
    const s = setup();
    await s.saveTeam();
    data(await s.start());
    await s.work(s.queue.jobs[0]!);
    expect(s.models.qa[0]!.sources.map(x => x.id)).not.toContain("H1");
    expect(JSON.stringify([s.models.qa, s.models.pm])).not.toContain(SECRET);
  });

  test("double and concurrent starts create one task and one queued job", async () => {
    const s = setup();
    await s.saveTeam();
    const results = await Promise.all([s.start("start-key-1"), s.start("start-key-1"), s.start("start-key-2")]);
    const taskIds = new Set(results.map(r => data(r).task!.taskId));
    expect(taskIds.size).toBe(1);
    expect(s.queue.jobs).toHaveLength(1);
    expect(data(await s.start("start-key-3")).task!.deduplicated).toBe(true);
    expect(s.queue.jobs).toHaveLength(1);
  });

  test("chat intent starts the same task; other chat text gets a reply and no task", async () => {
    const s = setup();
    await s.saveTeam();
    const first = data(await s.start());
    const chat = data(await s.host<ReviewStart>(MINA,
      { action: "review.start", issueKey: KEY, idempotencyKey: "chat-key-1", text: "Are we ready to release?" }));
    expect(chat.task!.taskId).toBe(first.task!.taskId);
    const other = data(await s.host<ReviewStart>(MINA,
      { action: "review.start", issueKey: KEY, idempotencyKey: "chat-key-2", text: "Hello team" }));
    expect(other.task).toBeNull();
    expect(other.reply).toMatch(/Run release review/);
    expect(s.queue.jobs).toHaveLength(1);
  });

  test("QA failure skips PM and records cannot_verify with no fabricated evidence", async () => {
    const s = setup({ qaFail: 1 });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const view = data(await s.status(task.taskId));
    expect(view.phase).toBe("partial");
    expect(view.task.stages.qa).toMatchObject({ status: "failed", failure: "model_error" });
    expect(view.task.stages.pm.status).toBe("blocked");
    expect(s.models.pm).toHaveLength(0);
    const report = data(await s.host<ReportView>(MINA, { action: "report.open", reportId: view.task.reportId }));
    expect(report).toMatchObject({ readiness: "cannot_verify", summary: null, qa: null, unresolved: [] });
  });

  test("an exhausted shared budget holds QA before any model call", async () => {
    const s = setup({ installationCalls: 0 });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const view = data(await s.status(task.taskId));
    expect(view.task.stages.qa).toMatchObject({ status: "failed", failure: "budget_held" });
    expect(s.models.qa).toHaveLength(0);
    expect(s.models.pm).toHaveLength(0);
  });

  test("access lost right before the QA call is final not_available, not a retryable model error", async () => {
    const s = setup();
    s.jira.hooks.onPolicy = () => { s.jira.denied.add(`${MINA}:${ISSUE_ID}`); };
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    expect(s.models.qa).toHaveLength(0);
    expect(s.models.pm).toHaveLength(0);
    const stored = await s.store({ installationId: INSTALL, accountId: MINA }).getTask(INSTALL, task.taskId);
    expect(stored!.stages.qa).toMatchObject({ status: "failed", failure: "not_available", retryable: false });
  });

  test("a shared ledger that rejects the reservation commit holds QA as budget_held", async () => {
    const s = setup({ ledgerConflict: true });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    expect(s.models.qa).toHaveLength(0);
    const stored = await s.store({ installationId: INSTALL, accountId: MINA }).getTask(INSTALL, task.taskId);
    expect(stored!.stages.qa).toMatchObject({ status: "failed", failure: "budget_held" });
  });

  test("retry reruns only the failed PM step within the call cap and checks the version", async () => {
    const s = setup({ pmFail: 1 });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const failed = data(await s.status(task.taskId));
    expect(failed.phase).toBe("partial");
    expect(failed.task.actions).toEqual(["retry_pm"]);

    const stale = await s.host(MINA, { action: "review.retry", taskId: task.taskId,
      expectedVersion: failed.task.version - 1, idempotencyKey: "retry-key-0" });
    expect(stale).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });

    const retried = data(await s.host<TaskView>(MINA, { action: "review.retry", taskId: task.taskId,
      expectedVersion: failed.task.version, idempotencyKey: "retry-key-1" }));
    expect(retried.state).toBe("working");
    expect(s.queue.jobs).toHaveLength(2);
    await s.work(s.queue.jobs[1]!);
    expect(data(await s.status(task.taskId)).phase).toBe("done");
    expect(s.models.qa).toHaveLength(1);
    expect(s.models.pm).toHaveLength(2);
    const stored = await s.store({ installationId: INSTALL, accountId: MINA }).getTask(INSTALL, task.taskId);
    expect(stored!.modelCalls).toBe(3);
    expect(stored!.modelCalls).toBeLessThanOrEqual(4);
  });

  test("a stage left running by a dead worker is recovered after its lease as a retryable interruption", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    const store = s.store({ installationId: INSTALL, accountId: MINA });
    // A worker claimed QA and died before writing a result.
    const before = (await store.getTask(INSTALL, task.taskId))!;
    expect(await store.putTask({ ...before, version: before.version + 1, updatedAt: new Date(Date.parse(before.updatedAt) + 1).toISOString(),
      delegationPath: ["pm", "qa"], stages: { qa: { status: "running", attempts: 1 }, pm: { status: "pending", attempts: 0 } } },
    before.version)).toBe(true);

    // Within the lease another delivery leaves the running stage alone.
    await s.work(s.queue.jobs[0]!);
    expect((await store.getTask(INSTALL, task.taskId))!.stages.qa.status).toBe("running");
    expect(s.models.qa).toHaveLength(0);

    // After the lease the stage is closed as interrupted; nothing is called again on its own.
    s.skip(stageLeaseMs(DEFAULT_LIMITS) + 1000);
    await s.work(s.queue.jobs[0]!);
    const view = data(await s.status(task.taskId));
    expect(view.phase).toBe("partial");
    expect(view.task.stages.qa).toMatchObject({ status: "failed", failure: "interrupted", retryable: true });
    expect(view.task.actions).toEqual(["retry_qa"]);
    expect(s.models.qa).toHaveLength(0);
    // The lost call may have been made: it counts toward the cap.
    expect((await store.getTask(INSTALL, task.taskId))!.modelCalls).toBe(1);
    // A late duplicate delivery does nothing more.
    await s.work(s.queue.jobs[0]!);
    expect(data(await s.status(task.taskId)).task.version).toBe(view.task.version);

    const retried = data(await s.host<TaskView>(MINA, { action: "review.retry", taskId: task.taskId,
      expectedVersion: view.task.version, idempotencyKey: "retry-key-lease" }));
    expect(retried.state).toBe("working");
    await s.work(s.queue.jobs.at(-1)!);
    expect(data(await s.status(task.taskId)).phase).toBe("done");
    expect(s.models.qa).toHaveLength(1);
    expect(s.models.pm).toHaveLength(1);
    expect((await store.getTask(INSTALL, task.taskId))!.modelCalls).toBe(3);
  });

  test("a slow worker that wakes after its stage was recovered never calls the model", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    const store = s.store({ installationId: INSTALL, accountId: MINA });
    let recovered = false;
    // The worker stalls on its Jira reads; meanwhile the lease passes and another delivery recovers the stage.
    s.jira.hooks.onPolicy = async () => {
      if (recovered) return;
      recovered = true;
      s.skip(stageLeaseMs(DEFAULT_LIMITS) + 1000);
      await s.work(s.queue.jobs[0]!);
    };
    await s.work(s.queue.jobs[0]!);
    expect(s.models.qa).toHaveLength(0);
    const stored = (await store.getTask(INSTALL, task.taskId))!;
    expect(stored.stages.qa).toMatchObject({ status: "failed", failure: "interrupted" });
    expect(stored.modelCalls).toBe(1);
    expect(s.ledger.row().state.calls).toHaveLength(0);
  });

  test("another account cannot read the team, room, task or report (T02)", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const reportId = data(await s.status(task.taskId)).task.reportId;
    expect(await s.room(JIN)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await s.status(task.taskId, JIN)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await s.host(JIN, { action: "report.open", reportId })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    // Even with Jin's own team, Mina's items stay invisible.
    await s.saveTeam(JIN);
    expect(data(await s.room(JIN)).tasks).toEqual([]);
    expect(await s.status(task.taskId, JIN)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await s.host(JIN, { action: "report.open", reportId })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await s.host(JIN, { action: "review.retry", taskId: task.taskId, expectedVersion: 1,
      idempotencyKey: "retry-key-9" })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  });

  test("access revoked between QA and PM stops before the PM call with no new evidence", async () => {
    const s = setup({ afterQa: () => { s.jira.denied.add(`${MINA}:${ISSUE_ID}`); } });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    expect(s.models.qa).toHaveLength(1);
    expect(s.models.pm).toHaveLength(0);
    expect(await s.status(task.taskId)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    const stored = await s.store({ installationId: INSTALL, accountId: MINA }).getTask(INSTALL, task.taskId);
    expect(stored!.stages.pm).toMatchObject({ status: "failed", failure: "not_available", retryable: false });
    expect(stored!.reportId).toBeUndefined();
    const roomView = data(await s.room());
    expect(roomView.messages.filter(m => m.taskId).every(m => !m.reportId && !m.text.includes(KEY))).toBe(true);
    expect(roomView.tasks[0]).toMatchObject({ issueKey: null, reportId: null });
  });

  test("without a background grant the job is parked and shows waiting, then resumes", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    s.setGrant(false);
    expect(await s.work(s.queue.jobs[0]!)).toBe("parked");
    expect(s.models.qa).toHaveLength(0);
    expect(data(await s.status(task.taskId)).phase).toBe("waiting");
    s.setGrant(true);
    expect(await s.work(s.queue.jobs[0]!)).toBe("processed");
    expect(data(await s.status(task.taskId)).phase).toBe("done");
    // A late duplicate delivery is a no-op.
    expect(await s.work(s.queue.jobs[0]!)).toBe("skipped");
    expect(s.models.qa).toHaveLength(1);
    expect(s.models.pm).toHaveLength(1);
  });

  test("reopening a report after the source changed shows Source changed", async () => {
    const s = setup();
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const reportId = data(await s.status(task.taskId)).task.reportId;
    const changed = facts();
    changed.sources = changed.sources.map(x => (x.id === "R4" ? { ...x, revision: "2" } : x));
    s.jira.issues.set(KEY, changed);
    const report = data(await s.host<ReportView>(MINA, { action: "report.open", reportId }));
    expect(report.freshness).toMatchObject({ status: "stale", label: SOURCE_CHANGED_LABEL });
    expect(report.summary).toBeNull();
  });

  test("rejects malformed payloads, forged ownership fields and calls without project context", async () => {
    const s = setup();
    await s.saveTeam();
    expect(await s.host(MINA, { action: "review.start", issueKey: "pay-1", idempotencyKey: "start-key-1" }))
      .toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await s.host(MINA, { action: "review.start", issueKey: KEY, idempotencyKey: "start-key-1",
      accountId: JIN })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await releaseReviewHost({ store: s.store, reader: s.jira.reader, queue: s.queue.queue,
      clock: { now: () => at("12:00") }, ids: { next: p => p } },
    { installationId: INSTALL, accountId: MINA, cloudId: "c", moduleKey: "global" }, { action: "room.open" }))
      .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(await s.work({ installationId: INSTALL, taskId: "x" })).toBe("invalid");
    // Reusing a key for a different issue is an idempotency conflict.
    s.jira.issues.set("PAY-143", { ...facts(), issueId: "20002", issueKey: "PAY-143" });
    data(await s.start("start-key-1"));
    expect(await s.host(MINA, { action: "review.start", issueKey: "PAY-143", idempotencyKey: "start-key-1" }))
      .toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
  });

  test("never writes to Jira: only read methods are used", async () => {
    const s = setup({ pmFail: 1 });
    await s.saveTeam();
    const task = data(await s.start()).task!;
    await s.work(s.queue.jobs[0]!);
    const failed = data(await s.status(task.taskId));
    data(await s.host(MINA, { action: "review.retry", taskId: task.taskId, expectedVersion: failed.task.version,
      idempotencyKey: "retry-key-1" }));
    await s.work(s.queue.jobs[1]!);
    const reads = new Set(["canBrowseProject", "canViewIssue", "readIssue", "effectivePolicy"]);
    expect(s.jira.calls.length).toBeGreaterThan(0);
    expect(s.jira.calls.every(c => reads.has(c))).toBe(true);
  });
});
