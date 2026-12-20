import { analyzeIssue } from "../requests/index.js";
import type { HeldReason } from "../requests/index.js";
import { buildPmInput, estimatePmUnits, validatePmOutput } from "./pm.js";
import { delegationAllowed } from "./preset.js";
import { buildQaOutput, sourceBasis } from "./qa.js";
import { createReport } from "./report.js";
import { FAILURE_TEXT, limitsOf } from "./results.js";
import type {
  PmOutput, ReleaseReport, ReleaseReviewJob, ReleaseReviewLimits, ReleaseTask, ReleaseTeam, ReleaseTeamDeps,
  RoomMessage, StageFailure, StageState
} from "./types.js";

const HELD_TO_FAILURE: Record<HeldReason, StageFailure> = {
  incomplete_collection: "source_incomplete",
  budget_unavailable: "budget_held",
  model_error: "model_error",
  invalid_interpretation: "invalid_output"
};

/**
 * Background step for one release review (P06, P07, P16, P17).
 *
 * PM delegates to QA once; QA returns a structured result built from the shared
 * per-type judgement; PM synthesises once. Every transition is a conditional write on
 * the task version, so a duplicate or late job cannot run a stage twice or overwrite a
 * newer state. Model calls share the task's root ID for budget reservations and are
 * counted against a per-root-task cap that includes retries.
 */
export async function processReleaseReview(deps: ReleaseTeamDeps, job: ReleaseReviewJob): Promise<void> {
  let task = await deps.store.getTask(job.installationId, job.taskId);
  if (!task || task.state !== "working" || task.rootTaskId !== job.rootTaskId) return;
  const team = await deps.store.getTeamById(task.installationId, task.teamId);
  if (!team || team.ownerAccountId !== task.ownerAccountId) return;
  const limits = limitsOf(deps);
  const running = task.stages.qa.status === "running" ? "qa" : task.stages.pm.status === "running" ? "pm" : null;
  if (running) {
    // Another delivery owns the running stage; never run a stage twice. Once its lease is over
    // the owner is presumed dead: close the stage for an explicit user retry, never re-run it here.
    if (Date.parse(deps.clock.now()) - Date.parse(task.updatedAt) > stageLeaseMs(limits)) {
      await closeInterrupted(deps, task, running, limits);
    }
    return;
  }

  if (task.stages.qa.status !== "done") {
    task = await runQaStage(deps, team, task, limits);
    if (!task) return;
  }
  if (task.stages.qa.status === "done" && task.stages.pm.status !== "done") {
    await runPmStage(deps, team, task, limits);
  }
}

/** How long a stage may stay "running" before its worker is presumed dead: one model timeout twice over plus writes. */
export function stageLeaseMs(limits: ReleaseReviewLimits): number {
  return limits.timeoutMs * 2 + 60_000;
}

/**
 * Closes a stage whose worker died. The lost attempt may already have called (and been billed by)
 * the model, so it counts toward the per-root call cap; the user decides whether to retry.
 */
async function closeInterrupted(deps: ReleaseTeamDeps, task: ReleaseTask, stage: "qa" | "pm",
  limits: ReleaseReviewLimits): Promise<void> {
  const closed = failed(task.stages[stage], "interrupted", limits);
  const stages = stage === "qa"
    ? { qa: closed, pm: { ...task.stages.pm, status: "blocked" as const } }
    : { qa: task.stages.qa, pm: closed };
  const done = await commit(deps, task, { modelCalls: task.modelCalls + 1, state: "partial", stages });
  if (!done) return;
  await say(deps, done, "pm", "progress", stage === "qa"
    ? `QA did not finish the check for ${task.issueKey}: ${FAILURE_TEXT.interrupted}. Retry to run it again.`
    : `PM could not finish the report for ${task.issueKey}: ${FAILURE_TEXT.interrupted}. The QA result is kept.`);
}

async function commit(deps: ReleaseTeamDeps, task: ReleaseTask, change: Partial<ReleaseTask>): Promise<ReleaseTask | null> {
  const next: ReleaseTask = { ...task, ...change, version: task.version + 1, updatedAt: deps.clock.now() };
  return (await deps.store.putTask(next, task.version)) ? next : null;
}

async function say(deps: ReleaseTeamDeps, task: ReleaseTask, sender: RoomMessage["sender"], kind: RoomMessage["kind"],
  text: string, extra: Partial<RoomMessage> = {}): Promise<void> {
  await deps.store.appendMessage({
    messageId: deps.ids.next("msg"),
    installationId: task.installationId,
    teamId: task.teamId,
    sender,
    kind,
    text,
    issueId: task.issueId,
    taskId: task.taskId,
    createdAt: deps.clock.now(),
    ...extra
  });
}

function failed(stage: StageState, failure: StageFailure, limits: ReleaseReviewLimits): StageState {
  const terminal = failure === "call_limit" || failure === "not_available";
  return { ...stage, status: "failed", failure, retryable: !terminal && stage.attempts < limits.maxStageAttempts };
}

async function runQaStage(deps: ReleaseTeamDeps, team: ReleaseTeam, task: ReleaseTask,
  limits: ReleaseReviewLimits): Promise<ReleaseTask | null> {
  const delegated = task.delegationPath.includes("qa");
  if (!delegated && !delegationAllowed(task.delegationPath, "qa", limits.maxDelegationDepth)) return null;
  const path = delegated ? task.delegationPath : [...task.delegationPath, "qa" as const];
  const attempt = task.stages.qa.attempts + 1;
  let running = await commit(deps, task, {
    delegationPath: path,
    stages: { qa: { status: "running", attempts: attempt }, pm: { status: "pending", attempts: task.stages.pm.attempts } }
  });
  if (!running) return null;
  await say(deps, running, "pm", "progress", attempt === 1
    ? `Asked QA Engineer to check test results and materials for ${task.issueKey}.`
    : `Asked QA Engineer to retry the check for ${task.issueKey}.`);

  let failure: StageFailure | null = null;
  let modelCalls = running.modelCalls;
  let qa: ReleaseTask["qa"];
  let basis: ReleaseReport["basis"] = null;
  if (modelCalls >= limits.maxModelCalls) {
    failure = "call_limit";
  } else {
    const facts = await deps.reader.readIssue(task.ownerAccountId,
      { installationId: task.installationId, issueKey: task.issueKey });
    if (!facts || facts.projectId !== task.projectId || facts.issueId !== task.issueId
      || facts.installationId !== task.installationId) {
      failure = "not_available";
    } else {
      const policy = await deps.reader.effectivePolicy(task.installationId, task.projectId);
      // Fence: if this worker stalled past its lease and the stage was recovered, stop before any model call.
      // The commit also renews the lease for the call itself.
      const fenced = await commit(deps, running, {});
      if (!fenced) return null;
      running = fenced;
      basis = sourceBasis(facts, policy.version);
      // No cache and no previous assessment: the personal team never reuses shared-team results.
      const result = await analyzeIssue(facts, policy, {
        interpreter: deps.qa, budget: deps.budget, rootTaskId: task.rootTaskId, timeoutMs: limits.timeoutMs
      });
      modelCalls += result.usage.calls;
      if (result.assessment.status === "held") {
        failure = deps.refusal?.() ?? HELD_TO_FAILURE[result.assessment.heldReason ?? "model_error"];
      } else {
        qa = buildQaOutput(result.assessment, facts, policy.version, deps.qa.modelVersion);
      }
    }
  }

  if (failure || !qa) {
    const stage = failed(running.stages.qa, failure ?? "invalid_output", limits);
    const reportId = deps.ids.next("report");
    const draft: ReleaseTask = { ...running, modelCalls, stages: { qa: stage, pm: { ...running.stages.pm, status: "blocked" } } };
    const report = createReport({ reportId, team, task: draft, pm: null, pmModelVersion: null, qaFailure: stage.failure,
      basis, now: deps.clock.now() });
    const done = await commit(deps, running, { modelCalls, state: "partial", stages: draft.stages, reportId });
    if (!done) return null;
    await deps.store.putReport(report);
    await say(deps, done, "qa", "result", `QA could not finish the check for ${task.issueKey}: ${FAILURE_TEXT[stage.failure!]}.`);
    await say(deps, done, "pm", "report",
      `Release review for ${task.issueKey}: Cannot verify. No QA result is available, so no evidence is reported.`,
      { reportId });
    return done;
  }

  const done = await commit(deps, running, {
    modelCalls, qa, stages: { qa: { status: "done", attempts: attempt }, pm: running.stages.pm }
  });
  if (!done) return null;
  const present = qa.result.materials.filter(m => m.state === "fulfilled").length;
  await say(deps, done, "qa", "result",
    `QA checked ${task.issueKey}: ${qa.result.tests.length} test result(s), verdict ${qa.result.verdict}; `
    + `${present} of ${qa.result.materials.length} material(s) present.`);
  return done;
}

async function runPmStage(deps: ReleaseTeamDeps, team: ReleaseTeam, task: ReleaseTask,
  limits: ReleaseReviewLimits): Promise<void> {
  const qa = task.qa;
  if (!qa) return;
  const attempt = task.stages.pm.attempts + 1;
  let running = await commit(deps, task, { stages: { qa: task.stages.qa, pm: { status: "running", attempts: attempt } } });
  if (!running) return;

  let failure: StageFailure | null = null;
  let modelCalls = running.modelCalls;
  let output: PmOutput | null = null;
  const input = buildPmInput(task.issueKey, team.reportFormat, qa);
  // Access may be revoked after QA finished; never synthesise from evidence the owner lost.
  const visible = await deps.reader.canBrowseProject(task.ownerAccountId, task.installationId, task.projectId)
    && await deps.reader.canViewIssue(task.ownerAccountId, task.installationId, task.issueId);
  if (visible) {
    // Fence before the model call (see runQaStage): a recovered stage must not be run by a late worker.
    const fenced = await commit(deps, running, {});
    if (!fenced) return;
    running = fenced;
  }
  if (!visible) {
    failure = "not_available";
  } else if (modelCalls >= limits.maxModelCalls) {
    failure = "call_limit";
  } else {
    const units = estimatePmUnits(input);
    const reservation = deps.budget.reserve({ rootTaskId: task.rootTaskId, role: deps.pm.role, estimateUnits: units });
    if (!reservation.ok) {
      failure = "budget_held";
    } else {
      modelCalls += 1;
      let raw: unknown;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const call = deps.pm.synthesize(structuredClone(input));
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("model timeout")), limits.timeoutMs);
        });
        raw = await Promise.race([call, timeout]);
        deps.budget.settle(reservation.reservationId, units);
        output = validatePmOutput(raw, input);
        if (!output) failure = "invalid_output";
      } catch {
        deps.budget.release(reservation.reservationId);
        failure = deps.refusal?.() ?? "model_error";
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  }

  if (failure || !output) {
    const stage = failed(running.stages.pm, failure ?? "invalid_output", limits);
    const done = await commit(deps, running, { modelCalls, state: "partial", stages: { qa: running.stages.qa, pm: stage } });
    if (!done) return;
    await say(deps, done, "pm", "progress",
      `PM could not finish the report for ${task.issueKey}: ${FAILURE_TEXT[stage.failure!]}. The QA result is kept.`);
    return;
  }

  const reportId = deps.ids.next("report");
  const stages = { qa: running.stages.qa, pm: { status: "done" as const, attempts: attempt } };
  const report = createReport({ reportId, team, task: { ...running, stages }, pm: output,
    pmModelVersion: deps.pm.modelVersion, now: deps.clock.now() });
  const done = await commit(deps, running, { modelCalls, state: "done", stages, reportId });
  if (!done) return;
  await deps.store.putReport(report);
  const open = report.items.filter(item => item.state === "waiting" || item.state === "needs_review").length;
  const headline = report.readiness === "ready" ? "Ready" : report.readiness === "not_ready" ? "Not ready" : "Cannot verify";
  await say(deps, done, "pm", "report",
    `Release review for ${task.issueKey}: ${headline}. ${open} unresolved item(s).`, { reportId });
}
