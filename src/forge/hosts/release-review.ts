import type {ReleaseTask} from "../../domain/release-team";
import { z } from "zod";
import { reserveCall, settleCall } from "../../domain/budget.js";
import type { BudgetLimit, BudgetRequest, BudgetState } from "../../domain/budget.js";
import {
  getTeamRoom, openReleaseReport, processReleaseReview, retryReleaseReview, runReleaseReview, sendTeamMessage
} from "../../domain/release-team/index.js";
import type {
  CallerContext, Clock, HandlerResult, IdSource, JiraReader, PmInput, PmSynthesizer, ReleaseReviewJob,
  ReleaseReviewLimits, ReleaseTeamDeps, ReleaseTeamStore, RunEnginePort, TaskView
} from "../../domain/release-team/index.js";
import { taskView } from "../../domain/release-team/results.js";
import type { BudgetPort, InterpretationInput, Interpreter } from "../../domain/requests/index.js";
import { command, fail, guarded, ids, ok } from "./common.js";
import type { Caller, HostResult } from "./common.js";

/**
 * Release Review Team host (Phase 02 step 3 · M01, M02, T02, T03).
 *
 * Interactive actions never call a model: they validate, de-duplicate and queue one task per
 * team + issue + input version. The background worker runs PM → QA → PM with a reader bound
 * to the owner's background grant, re-checks access before every model call, and meters every
 * call against the shared root-task budget. Nothing here can write to Jira.
 */

// --- Ports ---------------------------------------------------------------------------------------

export interface ReaderScope {
  installationId: string;
  accountId: string;
  projectId: string;
}

/** Queued job. The owner comes from the server-side caller that started the review. */
export interface ReviewJob extends ReleaseReviewJob {
  ownerAccountId: string;
}

/** Run queue port (Forge async events + run ledger in production). */
export interface ReviewQueue {
  push(job: ReviewJob): Promise<void>;
  /** Marks a job as waiting for a background grant. No model call or report is made. */
  park(job: ReviewJob): Promise<void>;
  unpark(job: ReviewJob): Promise<void>;
  parked(installationId: string, taskId: string): Promise<boolean>;
  /** Asks for one more delivery of a parked job. False when nothing was queued. */
  resume(installationId: string, taskId: string): Promise<boolean>;
}

/**
 * Model port. Each method receives only validated structured input; the output is untrusted
 * and validated by the domain. The model has no tools and no Jira write path.
 */
export interface ReviewModelPort {
  qaModelVersion: string;
  pmModelVersion: string;
  interpret(input: InterpretationInput): Promise<unknown>;
  synthesize(input: PmInput): Promise<unknown>;
}

/** Shared budget ledger (P17). Writes are compare-and-swap on the ledger version. */
export interface BudgetLedger {
  read(installationId: string): Promise<{ state: BudgetState; version: number | null }>;
  write(installationId: string, state: BudgetState, expectedVersion: number | null): Promise<boolean>;
  /** Server-derived limits; must include the `installation` and `root:<rootTaskId>` scopes. */
  limits(installationId: string, rootTaskId: string): Promise<BudgetLimit[]>;
  /** Integer micro-units charged per estimated unit. */
  unitCost: number;
  quote?: number;
}

export interface ReleaseReviewHostDeps {
  authorize?(task:ReleaseTask):Promise<boolean>;
  /** Personal store bound to the actor (A's ReleaseTeamStore over RevisionStore). */
  store(actor: CallerContext): ReleaseTeamStore;
  /** Interactive asUser reader bound to the caller and project. */
  reader(scope: ReaderScope): JiraReader;
  queue: ReviewQueue;
  clock: Clock;
  ids: IdSource;
  limits?: Partial<ReleaseReviewLimits>;
}

export interface ReleaseReviewWorkerDeps {
  store(actor: CallerContext): ReleaseTeamStore;
  /** Offline reader for the owner. Null means no background grant: the job is parked. */
  backgroundAccess(scope: ReaderScope): Promise<JiraReader | null>;
  queue: ReviewQueue;
  model: ReviewModelPort;
  budget: BudgetLedger;
  clock: Clock;
  ids: IdSource;
  limits?: Partial<ReleaseReviewLimits>;
}

// --- Schemas -------------------------------------------------------------------------------------

const issueKey = z.string().max(255).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/);
const actionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("room.open") }),
  z.strictObject({
    action: z.literal("review.start"), issueKey, idempotencyKey: ids.key,
    text: z.string().trim().min(1).max(2000).optional()
  }),
  z.strictObject({ action: z.literal("review.status"), taskId: ids.id }),
  z.strictObject({ action: z.literal("review.resume"), taskId: ids.id, authorize:z.literal(true).optional() }),
  z.strictObject({
    action: z.literal("review.retry"), taskId: ids.id, expectedVersion: ids.version, idempotencyKey: ids.key
  }),
  z.strictObject({ action: z.literal("report.open"), reportId: ids.id })
]);

const jobSchema = z.strictObject({
  installationId: ids.id, taskId: ids.id, rootTaskId: ids.id, ownerAccountId: ids.id
});

const ref = z.string().min(1).max(255);
const code = z.string().max(64).regex(/^[a-z_]+$/);
const qaInputSchema = z.strictObject({
  issueKey,
  policyVersion: ref,
  instructions: z.string().max(8000).optional(),
  sources: z.array(z.strictObject({
    id: ref, revision: ref, authorId: ref, createdAt: z.string().max(64),
    text: z.string().min(1).max(32_768),
    mentions: z.array(ref).max(100),
    references: z.array(z.string().min(1).max(2048)).max(100)
  })).min(1).max(500)
});

const itemState = z.enum(["waiting", "fulfilled", "needs_review", "excluded", "unknown"]);
const label = z.string().max(500);
const qaSummary = z.strictObject({
  itemId: ref, deliverable: label, state: itemState,
  outcome: z.enum(["approved", "rejected", "pass", "fail", "provided", "answered"]).nullable()
});
/** PM input: IDs, labels, states and reason codes only. No Jira text field exists. */
const pmInputSchema = z.strictObject({
  issueKey,
  format: z.enum(["brief", "detailed"]),
  readiness: z.enum(["ready", "not_ready", "cannot_verify"]),
  reasons: z.array(code).max(10),
  qa: z.strictObject({
    verdict: z.enum(["pass", "fail", "unverified"]),
    tests: z.array(qaSummary).max(200),
    materials: z.array(qaSummary).max(200)
  }),
  open: z.array(z.strictObject({
    itemId: ref,
    kind: z.enum(["approval", "delivery", "answer", "action", "promise", "review"]),
    deliverable: label, state: itemState, reasons: z.array(code).max(20), owners: z.array(ref).max(50)
  })).max(200)
});

// --- Adapters ------------------------------------------------------------------------------------

/** Called before each model call; throws to stop the call (domain records a held stage). */
export type CallGate = () => Promise<void>;

export function qaInterpreter(model: ReviewModelPort, gate: CallGate): Interpreter {
  return {
    role: "qa",
    modelVersion: model.qaModelVersion,
    async interpret(input) {
      const parsed = qaInputSchema.safeParse(input);
      if (!parsed.success) throw Error("INVALID_INPUT");
      await gate();
      return await model.interpret(parsed.data as InterpretationInput) as never;
    }
  };
}

export function pmSynthesizer(model: ReviewModelPort, gate: CallGate): PmSynthesizer {
  return {
    role: "pm",
    modelVersion: model.pmModelVersion,
    async synthesize(input) {
      const parsed = pmInputSchema.safeParse(input);
      if (!parsed.success) throw Error("INVALID_INPUT");
      await gate();
      return model.synthesize(parsed.data as PmInput);
    }
  };
}

/** Queues domain jobs with the owner taken from the server-side caller. */
export function queueRuns(queue: ReviewQueue, ownerAccountId: string): RunEnginePort {
  return { enqueue: job => queue.push({ ...job, ownerAccountId }) };
}

type BudgetOp = { type: "reserve"; request: BudgetRequest } | { type: "settle"; callId: string; cost: number|null };

export interface BudgetSession {
  port: BudgetPort;
  /** Persists pending reservations; false when the shared ledger no longer allows them. */
  commit(): Promise<boolean>;
  /** Best-effort final write of settlements; reservations that no longer fit are dropped. */
  flush(): Promise<boolean>;
}

/**
 * Synchronous BudgetPort over the shared ledger. Reservations are checked locally, then
 * committed with compare-and-swap before the model call they cover.
 */
export async function budgetSession(ledger: BudgetLedger, installationId: string, rootTaskId: string,
  now: () => number, nextId: () => string): Promise<BudgetSession> {
  const limits = structuredClone(await ledger.limits(installationId, rootTaskId));
  let view = (await ledger.read(installationId)).state;
  let pending: BudgetOp[] = [];
  const unit = Number.isSafeInteger(ledger.unitCost) && ledger.unitCost >= 0 ? ledger.unitCost : null;

  const apply = (state: BudgetState, ops: readonly BudgetOp[], strict: boolean): BudgetState | null => {
    let next = state;
    const dropped = new Set<string>();
    for (const op of ops) {
      const result = op.type === "reserve"
        ? reserveCall(next, op.request)
        : dropped.has(op.callId) ? null : settleCall(next, op.callId, op.cost, now());
      if (result === null) continue;
      if (!result.ok) {
        if (strict) return null;
        if (op.type === "reserve") dropped.add(op.request.callId);
        continue;
      }
      next = result.state;
    }
    return next;
  };
  const record = (op: BudgetOp) => {
    const next = apply(view, [op], true);
    if (!next) return false;
    view = next;
    pending.push(op);
    return true;
  };
  const settle = (callId: string, units: number) => {
    const amount = unit === null ? NaN : units * unit;
    const cost = Number.isSafeInteger(units) && units >= 0 && Number.isSafeInteger(amount) ? amount : null;
    record({ type: "settle", callId, cost });
  };
  const persist = async (strict: boolean) => {
    if (pending.length === 0) return true;
    for (let attempt = 0; attempt < 3; attempt++) {
      const fresh = await ledger.read(installationId);
      const next = apply(fresh.state, pending, strict);
      if (!next) return false;
      if (await ledger.write(installationId, next, fresh.version)) {
        view = next;
        pending = [];
        return true;
      }
    }
    return false;
  };
  return {
    port: {
      reserve({ rootTaskId: root, estimateUnits }) {
        if (root !== rootTaskId || unit === null || !Number.isSafeInteger(estimateUnits) || estimateUnits < 1) {
          return { ok: false, reason: "INVALID_REQUEST" };
        }
        const request: BudgetRequest = { rootTaskId, callId: nextId(), now: now(), limits, maxCost: ledger.quote ?? estimateUnits * unit };
        return record({ type: "reserve", request })
          ? { ok: true, reservationId: request.callId }
          : { ok: false, reason: "BUDGET_EXHAUSTED" };
      },
      settle,
      release: callId => settle(callId, 0)
    },
    commit: () => persist(true),
    flush: () => persist(false)
  };
}

// Interactive invocations queue work only; they must never reach a model or the budget.
const refused = (): never => { throw Error("NOT_AVAILABLE"); };
const noBudget: BudgetPort = {
  reserve: () => ({ ok: false, reason: "INTERACTIVE" }), settle: () => undefined, release: () => undefined
};

function interactiveDeps(deps: ReleaseReviewHostDeps, store: ReleaseTeamStore, reader: JiraReader,
  accountId: string): ReleaseTeamDeps {
  return {
    store, reader, clock: deps.clock, ids: deps.ids, runs: queueRuns(deps.queue, accountId), budget: noBudget,
    qa: { role: "qa", modelVersion: "interactive", interpret: refused },
    pm: { role: "pm", modelVersion: "interactive", synthesize: refused },
    ...(deps.limits ? { limits: deps.limits } : {})
  };
}

const KEY_REUSED = "This request key was already used for a different request.";

function fromDomain<T>(result: HandlerResult<T>): HostResult<T> {
  if (result.ok) return ok(result.data);
  if (result.code === "INVALID_INPUT" && result.safeMessage === KEY_REUSED) return fail("IDEMPOTENCY_CONFLICT");
  if (result.code === "SOURCE_INCOMPLETE") return { ok: false, code: "NOT_AVAILABLE", retryable: true,
    safeMessage: result.safeMessage };
  // Domain messages are fixed product strings and never carry Jira text.
  return { ok: false, code: result.code, retryable: result.retryable, safeMessage: result.safeMessage };
}

// --- Host ----------------------------------------------------------------------------------------

export type ReviewPhase = "working" | "waiting" | "done" | "partial";
export interface ReviewStatus {
  task: TaskView;
  phase: ReviewPhase;
  authorization?: { canAuthorize?:boolean;teamId: string; projectId: string; issueId: string };
}
export interface ReviewStart {
  task: TaskView | null;
  /** PM reply when a chat message was not a release-readiness request. */
  reply: string | null;
}

/**
 * Release Review room actions for the caller's personal team in the current project.
 * Identity and project come only from the server-derived caller.
 */
export async function releaseReviewHost(deps: ReleaseReviewHostDeps, caller: Caller, payload: unknown):
  Promise<HostResult<unknown>> {
  return guarded<unknown>(async () => {
    const input = command(actionSchema, payload);
    if (!input) return fail("INVALID_INPUT");
    const projectId = caller.projectId;
    if (!projectId) return fail();
    const actor: CallerContext = { installationId: caller.installationId, accountId: caller.accountId };
    const store = deps.store(actor);
    const reader = deps.reader({ ...actor, projectId });
    const domain = interactiveDeps(deps, store, reader, actor.accountId);
    const team = await store.getTeam(actor.installationId, actor.accountId, projectId);
    if (!team || team.ownerAccountId !== actor.accountId ||
        !(await reader.canBrowseProject(actor.accountId, actor.installationId, projectId))) return fail();

    switch (input.action) {
      case "room.open":
        return fromDomain(await getTeamRoom(domain, actor, { teamId: team.teamId }));
      case "review.start": {
        const issueRef = { issueKey: input.issueKey };
        if (input.text === undefined) {
          const started = await runReleaseReview(domain, actor,
            { teamId: team.teamId, issueRef, idempotencyKey: input.idempotencyKey });
          return started.ok ? ok<ReviewStart>({ task: started.data, reply: null }) : fromDomain(started);
        }
        const sent = await sendTeamMessage(domain, actor,
          { teamId: team.teamId, text: input.text, issueRef, idempotencyKey: input.idempotencyKey });
        return sent.ok ? ok<ReviewStart>({ task: sent.data.task, reply: sent.data.reply?.text ?? null }) : fromDomain(sent);
      }
      case "review.status":
      case "review.resume": {
        const task = await store.getTask(actor.installationId, input.taskId);
        if (!task || task.ownerAccountId !== actor.accountId || task.teamId !== team.teamId ||
            !(await reader.canViewIssue(actor.accountId, actor.installationId, task.issueId))) return fail();
        // Resuming queues one delivery at most; the worker still needs a current grant and budget.
        if (input.action === "review.resume" && task.state === "working") {
          if(input.authorize && (!deps.authorize || !await deps.authorize(task))) return fail();
          await deps.queue.resume(actor.installationId, task.taskId);
        }
        const waiting = task.state === "working" && await deps.queue.parked(actor.installationId, task.taskId);
        // The owner's own identifiers, shown only while waiting so an operator can scope a grant.
        return ok<ReviewStatus>({ task: taskView(task), phase: waiting ? "waiting" : task.state,
          ...(waiting ? { authorization: { ...(deps.authorize?{canAuthorize:true}:{}),teamId: team.teamId, projectId, issueId: task.issueId } } : {}) });
      }
      case "review.retry": {
        const task = await store.getTask(actor.installationId, input.taskId);
        if (!task || task.ownerAccountId !== actor.accountId || task.teamId !== team.teamId) return fail();
        return fromDomain(await retryReleaseReview(domain, actor, input));
      }
      case "report.open": {
        const report = await store.getReport(actor.installationId, input.reportId);
        if (!report || report.ownerAccountId !== actor.accountId || report.teamId !== team.teamId) return fail();
        return fromDomain(await openReleaseReport(domain, actor, { reportId: input.reportId }));
      }
    }
  });
}

// --- Worker --------------------------------------------------------------------------------------

export type WorkerOutcome = "invalid" | "skipped" | "parked" | "processed";

/**
 * Runs one queued review. Without a background grant the job is parked and nothing else
 * happens. Access is re-checked before each model call; a revoked issue stops the run.
 */
export async function releaseReviewWorker(deps: ReleaseReviewWorkerDeps, input: unknown): Promise<WorkerOutcome> {
  const parsed = jobSchema.safeParse(input);
  if (!parsed.success) return "invalid";
  const job = parsed.data;
  const actor: CallerContext = { installationId: job.installationId, accountId: job.ownerAccountId };
  const store = deps.store(actor);
  const task = await store.getTask(job.installationId, job.taskId);
  if (!task || task.ownerAccountId !== job.ownerAccountId || task.rootTaskId !== job.rootTaskId ||
      task.installationId !== job.installationId || task.state !== "working") return "skipped";

  const reader = await deps.backgroundAccess({ ...actor, projectId: task.projectId });
  if (!reader) {
    await deps.queue.park(job);
    return "parked";
  }
  await deps.queue.unpark(job);

  const now = () => Date.parse(deps.clock.now());
  const session = await budgetSession(deps.budget, job.installationId, task.rootTaskId, now,
    () => deps.ids.next("call"));
  let refusal: "not_available" | "budget_held" | null = null;
  const gate: CallGate = async () => {
    refusal = null;
    const visible = await reader.canBrowseProject(task.ownerAccountId, task.installationId, task.projectId)
      && await reader.canViewIssue(task.ownerAccountId, task.installationId, task.issueId);
    if (!visible) { refusal = "not_available"; throw Error("NOT_AVAILABLE"); }
    if (!(await session.commit())) { refusal = "budget_held"; throw Error("BUDGET_HELD"); }
  };
  const domain: ReleaseTeamDeps = {
    store, reader, clock: deps.clock, ids: deps.ids, runs: queueRuns(deps.queue, job.ownerAccountId),
    budget: session.port, qa: qaInterpreter(deps.model, gate), pm: pmSynthesizer(deps.model, gate),
    refusal: () => refusal,
    ...(deps.limits ? { limits: deps.limits } : {})
  };
  try {
    await processReleaseReview(domain, job);
  } finally {
    await session.flush();
  }
  return "processed";
}
