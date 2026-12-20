import { shareableSources } from "../requests/index.js";
import { isReleaseReviewIntent, MAX_NAME_LENGTH, nameKey, normaliseTeamName, RELEASE_REVIEW_PRESET } from "./preset.js";
import { viewReport } from "./report.js";
import type { ReportView } from "./report.js";
import {
  bodyOf, fail, isKey, isRecord, issueKeyOf, limitsOf, ok, shortHash, taskView
} from "./results.js";
import type { TaskView } from "./results.js";
import type {
  CallerContext, ClaimRecord, HandlerResult, ReleaseTask, ReleaseTeam, ReleaseTeamDeps, ReportFormat, RoomMessage,
  TeamMember
} from "./types.js";

/**
 * Resolver-level handlers for the personal Release Review Team. The caller context is
 * derived by the resolver from the Forge invocation; payload ownership claims are ignored.
 * Every read re-checks ownership and Jira access. Not-found and not-allowed look the same.
 */

export interface TeamView {
  saved: boolean;
  teamId: string | null;
  projectId: string;
  templateId: "release-review-preset";
  name: string;
  reportFormat: ReportFormat;
  members: TeamMember[];
  version: number | null;
}

const FORMATS = new Set<ReportFormat>(["brief", "detailed"]);
const REDACTED = "This message refers to an issue you can no longer view.";

function teamView(team: ReleaseTeam | null, projectId: string): TeamView {
  if (!team) {
    return {
      saved: false, teamId: null, projectId, templateId: RELEASE_REVIEW_PRESET.templateId,
      name: RELEASE_REVIEW_PRESET.name, reportFormat: RELEASE_REVIEW_PRESET.reportFormat,
      members: RELEASE_REVIEW_PRESET.members.map(m => ({ ...m })), version: null
    };
  }
  return {
    saved: true, teamId: team.teamId, projectId: team.projectId, templateId: team.templateId, name: team.name,
    reportFormat: team.reportFormat, members: team.members.map(m => ({ ...m })), version: team.version
  };
}

async function ownTeam(deps: ReleaseTeamDeps, ctx: CallerContext, teamId: unknown): Promise<ReleaseTeam | null> {
  if (typeof teamId !== "string" || teamId.length === 0) return null;
  const team = await deps.store.getTeamById(ctx.installationId, teamId);
  if (!team || team.ownerAccountId !== ctx.accountId || team.installationId !== ctx.installationId) return null;
  return (await deps.reader.canBrowseProject(ctx.accountId, ctx.installationId, team.projectId)) ? team : null;
}

/** Replays a claimed key: same body returns the stored result, a different body is refused. */
async function priorClaim(deps: ReleaseTeamDeps, ctx: CallerContext, key: string, body: string):
  Promise<{ claim: ClaimRecord } | { conflict: true } | null> {
  const claim = await deps.store.getClaim(ctx.installationId, ctx.accountId, `key:${key}`);
  if (!claim) return null;
  return claim.body === body ? { claim } : { conflict: true };
}

const keyReused = <T>() => fail<T>("INVALID_INPUT", "This request key was already used for a different request.");

// --- Team preset ---------------------------------------------------------------------------------

export async function getReleaseTeam(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<TeamView>> {
  const projectId = isRecord(payload) ? payload.projectId : undefined;
  if (typeof projectId !== "string" || projectId.length === 0) return fail("INVALID_INPUT");
  if (!(await deps.reader.canBrowseProject(ctx.accountId, ctx.installationId, projectId))) return fail("NOT_AVAILABLE");
  return ok(teamView(await deps.store.getTeam(ctx.installationId, ctx.accountId, projectId), projectId));
}

export async function saveReleaseTeam(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<TeamView>> {
  if (!isRecord(payload)) return fail("INVALID_INPUT");
  const { projectId, name, reportFormat, idempotencyKey, expectedVersion } = payload;
  if (typeof projectId !== "string" || projectId.length === 0 || typeof name !== "string" || !isKey(idempotencyKey)) {
    return fail("INVALID_INPUT");
  }
  const normal = normaliseTeamName(name);
  if (normal.length === 0 || normal.length > MAX_NAME_LENGTH) {
    return fail("INVALID_INPUT", `Enter a team name of 1 to ${MAX_NAME_LENGTH} characters.`);
  }
  if (!FORMATS.has(reportFormat as ReportFormat)) return fail("INVALID_INPUT", "Choose Brief or Detailed.");
  if (expectedVersion !== undefined && expectedVersion !== null && !Number.isInteger(expectedVersion)) {
    return fail("INVALID_INPUT");
  }
  if (!(await deps.reader.canBrowseProject(ctx.accountId, ctx.installationId, projectId))) return fail("NOT_AVAILABLE");

  const body = bodyOf("save", projectId, normal, reportFormat, expectedVersion ?? null);
  const prior = await priorClaim(deps, ctx, idempotencyKey, body);
  if (prior && "conflict" in prior) return keyReused();
  const existing = await deps.store.getTeam(ctx.installationId, ctx.accountId, projectId);
  if (prior) return ok(teamView(existing, projectId));

  const expected = (expectedVersion as number | null | undefined) ?? null;
  if ((existing?.version ?? null) !== expected) return fail("VERSION_CONFLICT");
  const mine = await deps.store.listTeams(ctx.installationId, ctx.accountId);
  if (mine.some(team => team.teamId !== existing?.teamId && team.normalizedName === nameKey(normal))) {
    return fail("INVALID_INPUT", "You already have a team with this name. Choose another name.");
  }
  const now = deps.clock.now();
  const team: ReleaseTeam = existing
    ? { ...existing, name: normal, normalizedName: nameKey(normal), reportFormat: reportFormat as ReportFormat,
      version: existing.version + 1, updatedAt: now }
    : {
      teamId: deps.ids.next("team"), installationId: ctx.installationId, ownerAccountId: ctx.accountId, projectId,
      templateId: RELEASE_REVIEW_PRESET.templateId, name: normal, normalizedName: nameKey(normal),
      reportFormat: reportFormat as ReportFormat, members: RELEASE_REVIEW_PRESET.members.map(m => ({ ...m })),
      version: 1, createdAt: now, updatedAt: now
    };
  if (!(await deps.store.claim({ installationId: ctx.installationId, ownerAccountId: ctx.accountId,
    key: `key:${idempotencyKey}`, body, teamId: team.teamId, createdAt: now }))) {
    return saveReleaseTeam(deps, ctx, payload);
  }
  if (!(await deps.store.putTeam(team, existing?.version ?? null))) return fail("VERSION_CONFLICT");
  return ok(teamView(team, projectId));
}

// --- Starting a review ---------------------------------------------------------------------------

async function startReview(deps: ReleaseTeamDeps, ctx: CallerContext, team: ReleaseTeam, issueKey: string,
  idempotencyKey: string, origin: ReleaseTask["origin"]): Promise<HandlerResult<TaskView>> {
  const body = bodyOf("run", team.teamId, issueKey);
  const prior = await priorClaim(deps, ctx, idempotencyKey, body);
  if (prior && "conflict" in prior) return keyReused();
  // Access is re-checked even when replaying a key.
  const facts = await deps.reader.readIssue(ctx.accountId, { installationId: ctx.installationId, issueKey });
  if (!facts || facts.projectId !== team.projectId || facts.installationId !== ctx.installationId) {
    return fail("NOT_AVAILABLE");
  }
  if (prior) return existingTask(deps, ctx, prior.claim.taskId, true);

  const policy = await deps.reader.effectivePolicy(ctx.installationId, team.projectId);
  const inputVersion = shortHash(JSON.stringify([facts.issueId, policy.version,
    shareableSources(facts).map(s => [s.id, s.revision])]));
  const now = deps.clock.now();
  const taskId = deps.ids.next("task");
  // Same team, issue and input version is one task (P16 duplicate rule), whatever the key.
  const targetKey = `target:${team.teamId}:${facts.issueId}:${inputVersion}`;
  const claimedTarget = await deps.store.claim({ installationId: ctx.installationId, ownerAccountId: ctx.accountId,
    key: targetKey, body: targetKey, taskId, createdAt: now });
  const target = claimedTarget ? null : await deps.store.getClaim(ctx.installationId, ctx.accountId, targetKey);
  const resolvedTaskId = target?.taskId ?? taskId;
  if (!(await deps.store.claim({ installationId: ctx.installationId, ownerAccountId: ctx.accountId,
    key: `key:${idempotencyKey}`, body, taskId: resolvedTaskId, createdAt: now }))) {
    const again = await priorClaim(deps, ctx, idempotencyKey, body);
    if (!again || "conflict" in again) return keyReused();
    return existingTask(deps, ctx, again.claim.taskId, true);
  }
  if (!claimedTarget) return existingTask(deps, ctx, resolvedTaskId, true);

  const task: ReleaseTask = {
    taskId, rootTaskId: taskId, parentTaskId: null, installationId: ctx.installationId, ownerAccountId: ctx.accountId,
    teamId: team.teamId, projectId: team.projectId, issueId: facts.issueId, issueKey: facts.issueKey, origin,
    inputVersion, state: "working",
    stages: { qa: { status: "pending", attempts: 0 }, pm: { status: "pending", attempts: 0 } },
    delegationPath: ["pm"], modelCalls: 0, version: 1, createdAt: now, updatedAt: now
  };
  if (!(await deps.store.putTask(task, null))) return fail("VERSION_CONFLICT");
  await deps.runs.enqueue({ installationId: task.installationId, taskId, rootTaskId: task.rootTaskId });
  return ok(taskView(task));
}

async function existingTask(deps: ReleaseTeamDeps, ctx: CallerContext, taskId: string | undefined,
  deduplicated: boolean): Promise<HandlerResult<TaskView>> {
  const task = taskId ? await deps.store.getTask(ctx.installationId, taskId) : null;
  if (task && task.ownerAccountId !== ctx.accountId) return fail("NOT_AVAILABLE");
  if (!task) {
    if (!taskId) return fail("NOT_AVAILABLE");
    // The winning request is still writing the task; report it as working.
    const now = deps.clock.now();
    return ok({ taskId, rootTaskId: taskId, state: "working", issueKey: null,
      stages: { qa: { status: "pending", attempts: 0 }, pm: { status: "pending", attempts: 0 } }, actions: [],
      reportId: null, modelCalls: 0, version: 0, createdAt: now, deduplicated });
  }
  return ok(taskView(task, deduplicated));
}

/** "Run release review" shortcut. Same as startReleaseReview(issueRef, team) in the step plan. */
export async function runReleaseReview(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<TaskView>> {
  if (!isRecord(payload) || !isKey(payload.idempotencyKey)) return fail("INVALID_INPUT");
  const issueKey = issueKeyOf(payload.issueRef);
  if (!issueKey) return fail("INVALID_INPUT", "Select an issue to review.");
  const team = await ownTeam(deps, ctx, payload.teamId);
  if (!team) return fail("NOT_AVAILABLE");
  return startReview(deps, ctx, team, issueKey, payload.idempotencyKey, "shortcut");
}

export const startReleaseReview = runReleaseReview;

export interface SendResult {
  message: RoomMessage;
  reply: RoomMessage | null;
  task: TaskView | null;
}

/** Team chat instruction. A release-readiness question becomes the same task as the shortcut. */
export async function sendTeamMessage(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<SendResult>> {
  if (!isRecord(payload) || !isKey(payload.idempotencyKey)) return fail("INVALID_INPUT");
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (text.length === 0 || text.length > 2000) return fail("INVALID_INPUT", "Enter a message.");
  const issueKey = payload.issueRef === undefined ? null : issueKeyOf(payload.issueRef);
  if (payload.issueRef !== undefined && !issueKey) return fail("INVALID_INPUT", "Select a valid issue.");
  const team = await ownTeam(deps, ctx, payload.teamId);
  if (!team) return fail("NOT_AVAILABLE");
  const key = payload.idempotencyKey;
  const body = bodyOf("message", team.teamId, issueKey, text);

  const prior = await priorClaim(deps, ctx, key, body);
  if (prior && "conflict" in prior) return keyReused();
  if (prior) return replayMessage(deps, ctx, team, prior.claim);

  const intent = isReleaseReviewIntent(text);
  let task: TaskView | null = null;
  if (intent && issueKey) {
    const started = await startReview(deps, ctx, team, issueKey, `${key}:task`, "chat");
    if (!started.ok) return started;
    task = started.data;
  }
  const now = deps.clock.now();
  const messageId = deps.ids.next("msg");
  const replyText = task ? null
    : !issueKey && intent ? "Select an issue first, then ask “Are we ready to release?” again."
      : "I can review the selected issue for release. Ask “Are we ready to release?” or use Run release review.";
  const replyId = replyText ? deps.ids.next("msg") : undefined;
  if (!(await deps.store.claim({ installationId: ctx.installationId, ownerAccountId: ctx.accountId, key: `key:${key}`,
    body, messageId, ...(replyId ? { replyId } : {}), ...(task ? { taskId: task.taskId } : {}), createdAt: now }))) {
    const again = await priorClaim(deps, ctx, key, body);
    if (!again || "conflict" in again) return keyReused();
    return replayMessage(deps, ctx, team, again.claim);
  }
  const message = await deps.store.appendMessage({ messageId, installationId: ctx.installationId, teamId: team.teamId,
    sender: "user", kind: "instruction", text, ...(task ? { taskId: task.taskId } : {}), createdAt: now });
  const reply = replyText && replyId
    ? await deps.store.appendMessage({ messageId: replyId, installationId: ctx.installationId, teamId: team.teamId,
      sender: "pm", kind: "reply", text: replyText, createdAt: now })
    : null;
  return ok({ message, reply, task });
}

async function replayMessage(deps: ReleaseTeamDeps, ctx: CallerContext, team: ReleaseTeam, claim: ClaimRecord):
  Promise<HandlerResult<SendResult>> {
  const messages = await deps.store.listMessages(ctx.installationId, team.teamId);
  const message = messages.find(m => m.messageId === claim.messageId);
  if (!message) return fail("VERSION_CONFLICT", "This message is still being saved. Try again.");
  const reply = messages.find(m => m.messageId === claim.replyId) ?? null;
  const task = claim.taskId ? await existingTask(deps, ctx, claim.taskId, true) : null;
  return ok({ message, reply, task: task && task.ok ? task.data : null });
}

// --- Retry, room and report ----------------------------------------------------------------------

/** Retries only the failed stage under the same root task, limits and remaining budget. */
export async function retryReleaseReview(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<TaskView>> {
  if (!isRecord(payload) || !isKey(payload.idempotencyKey) || typeof payload.taskId !== "string"
    || !Number.isInteger(payload.expectedVersion)) {
    return fail("INVALID_INPUT");
  }
  const task = await deps.store.getTask(ctx.installationId, payload.taskId);
  if (!task || task.ownerAccountId !== ctx.accountId || !(await ownTeam(deps, ctx, task.teamId))) {
    return fail("NOT_AVAILABLE");
  }
  if (!(await deps.reader.canViewIssue(ctx.accountId, ctx.installationId, task.issueId))) return fail("NOT_AVAILABLE");
  const body = bodyOf("retry", task.taskId);
  const prior = await priorClaim(deps, ctx, payload.idempotencyKey, body);
  if (prior && "conflict" in prior) return keyReused();
  if (prior) return ok(taskView(task, true));
  if (task.version !== payload.expectedVersion) return fail("VERSION_CONFLICT");
  if (task.state !== "partial") return fail("INVALID_INPUT", "There is nothing to retry.");

  const stage = task.stages.qa.status === "failed" ? "qa" : task.stages.pm.status === "failed" ? "pm" : null;
  if (!stage) return fail("INVALID_INPUT", "There is nothing to retry.");
  const state = task.stages[stage];
  if (!state.retryable) {
    if (state.failure === "not_available") return fail("NOT_AVAILABLE");
    return fail("BUDGET_HELD", state.failure === "call_limit"
      ? "This review reached its call limit. Start a new review after the source changes."
      : "This step reached its retry limit.", false);
  }
  if (task.modelCalls >= limitsOf(deps).maxModelCalls) {
    return fail("BUDGET_HELD", "This review reached its call limit.", false);
  }
  const now = deps.clock.now();
  if (!(await deps.store.claim({ installationId: ctx.installationId, ownerAccountId: ctx.accountId,
    key: `key:${payload.idempotencyKey}`, body, taskId: task.taskId, createdAt: now }))) {
    return retryReleaseReview(deps, ctx, payload);
  }
  const stages = stage === "qa"
    ? { qa: { status: "pending" as const, attempts: task.stages.qa.attempts },
      pm: { status: "pending" as const, attempts: task.stages.pm.attempts } }
    : { qa: task.stages.qa, pm: { status: "pending" as const, attempts: task.stages.pm.attempts } };
  const next: ReleaseTask = { ...task, state: "working", stages, version: task.version + 1, updatedAt: now };
  if (!(await deps.store.putTask(next, task.version))) return fail("VERSION_CONFLICT");
  await deps.runs.enqueue({ installationId: next.installationId, taskId: next.taskId, rootTaskId: next.rootTaskId });
  return ok(taskView(next));
}

export interface RoomView {
  team: TeamView;
  messages: RoomMessage[];
  tasks: TaskView[];
}

/** Team room for its owner only. Jira-derived messages are redacted when access is lost. */
export async function getTeamRoom(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<RoomView>> {
  const team = await ownTeam(deps, ctx, isRecord(payload) ? payload.teamId : undefined);
  if (!team) return fail("NOT_AVAILABLE");
  const access = new Map<string, boolean>();
  const visible = async (issueId: string) => {
    if (!access.has(issueId)) access.set(issueId, await deps.reader.canViewIssue(ctx.accountId, ctx.installationId, issueId));
    return access.get(issueId) === true;
  };
  const messages: RoomMessage[] = [];
  for (const m of await deps.store.listMessages(ctx.installationId, team.teamId)) {
    if (!m.issueId || await visible(m.issueId)) messages.push(m);
    else {
      const { reportId: _hidden, ...rest } = m;
      messages.push({ ...rest, text: REDACTED });
    }
  }
  const tasks: TaskView[] = [];
  for (const task of await deps.store.listTasks(ctx.installationId, team.teamId)) {
    if (task.ownerAccountId !== ctx.accountId) continue;
    const view = taskView(task, false, await visible(task.issueId));
    tasks.push(view.issueKey === null ? { ...view, reportId: null } : view);
  }
  tasks.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return ok({ team: teamView(team, team.projectId), messages, tasks });
}

/** Opens a stored report: owner only, current issue access, current source versions. */
export async function openReleaseReport(deps: ReleaseTeamDeps, ctx: CallerContext, payload: unknown):
  Promise<HandlerResult<ReportView>> {
  const reportId = isRecord(payload) ? payload.reportId : undefined;
  if (typeof reportId !== "string" || reportId.length === 0) return fail("INVALID_INPUT");
  const report = await deps.store.getReport(ctx.installationId, reportId);
  if (!report || report.ownerAccountId !== ctx.accountId || !(await ownTeam(deps, ctx, report.teamId))) {
    return fail("NOT_AVAILABLE");
  }
  const facts = await deps.reader.readIssue(ctx.accountId, { installationId: ctx.installationId, issueKey: report.issueKey });
  if (!facts || facts.issueId !== report.issueId || facts.projectId !== report.projectId) return fail("NOT_AVAILABLE");
  const policy = await deps.reader.effectivePolicy(ctx.installationId, report.projectId);
  return ok(viewReport(report, facts, policy, deps.clock.now()));
}
