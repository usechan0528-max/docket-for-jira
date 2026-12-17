import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getReleaseTeam, saveReleaseTeam, sendTeamMessage, runReleaseReview, retryReleaseReview,
  processReleaseReview, getTeamRoom, openReleaseReport, delegationAllowed, normaliseTeamName,
  RELEASE_REVIEW_PRESET
} from '../dist/domain/release-team/index.js';
import {
  INSTALL, MINA, JIN, mina, jin, R1, R2, R3, R4, R5, HIDDEN, comment, issue, world, qaModel, pmModel,
  fakeReader, memoryStore
} from './fixtures/release-team.mjs';

const ISSUE = { issueKey: 'PAY-142' };

async function saved(w, ctx = mina, extra = {}) {
  const result = await saveReleaseTeam(w, ctx, {
    projectId: 'PAY', name: 'Release Review Team', reportFormat: 'detailed', idempotencyKey: `save-${ctx.accountId}`,
    ...extra
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.data;
}

async function drain(w) {
  while (w.runs.jobs.length > 0) await processReleaseReview(w, w.runs.jobs.shift());
}

async function review(w, team, key = 'run-1', ctx = mina) {
  const started = await runReleaseReview(w, ctx, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: key });
  assert.equal(started.ok, true, JSON.stringify(started));
  await drain(w);
  return started.data;
}

const task = (w, taskId) => w.store.tasks.get(taskId);

// --- M01 / T02: preset, saving and account isolation -------------------------------------------

test('M01: unsaved preset is PM leader plus QA Engineer with Brief default', async () => {
  const w = world();
  const result = await getReleaseTeam(w, mina, { projectId: 'PAY' });
  assert.equal(result.ok, true);
  assert.equal(result.data.saved, false);
  assert.equal(result.data.name, 'Release Review Team');
  assert.equal(result.data.reportFormat, 'brief');
  assert.deepEqual(result.data.members.map(m => [m.role, m.title, m.leader]),
    [['pm', 'PM', true], ['qa', 'QA Engineer', false]]);
  assert.equal(RELEASE_REVIEW_PRESET.templateId, 'release-review-preset');
});

test('T02: saved name and format survive reconnecting; owner is server-derived', async () => {
  const w = world();
  const first = await saveReleaseTeam(w, mina, {
    projectId: 'PAY', name: "  Mina's   release   crew ", reportFormat: 'detailed', idempotencyKey: 'k1',
    ownerAccountId: JIN
  });
  assert.equal(first.ok, true);
  assert.equal(first.data.name, "Mina's release crew");
  assert.equal(first.data.version, 1);

  const reconnected = { ...world({ store: w.store }), store: w.store };
  const again = await getReleaseTeam(reconnected, mina, { projectId: 'PAY' });
  assert.equal(again.data.saved, true);
  assert.equal(again.data.name, "Mina's release crew");
  assert.equal(again.data.reportFormat, 'detailed');
  assert.equal(again.data.teamId, first.data.teamId);
  assert.equal(w.store.teams.get(first.data.teamId).ownerAccountId, MINA);

  const renamed = await saveReleaseTeam(w, mina, {
    projectId: 'PAY', name: 'Ship check', reportFormat: 'brief', idempotencyKey: 'k2', expectedVersion: 1
  });
  assert.equal(renamed.data.version, 2);
  const stale = await saveReleaseTeam(w, mina, {
    projectId: 'PAY', name: 'Other', reportFormat: 'brief', idempotencyKey: 'k3', expectedVersion: 1
  });
  assert.deepEqual([stale.ok, stale.code, stale.retryable], [false, 'VERSION_CONFLICT', true]);
});

test('T02: another account sees only its own preset and cannot open Mina\'s team or room', async () => {
  const w = world();
  const team = await saved(w);
  await sendTeamMessage(w, mina, { teamId: team.teamId, issueRef: ISSUE, text: 'Are we ready to release?',
    idempotencyKey: 'm1' });
  const jinView = await getReleaseTeam(w, jin, { projectId: 'PAY' });
  assert.equal(jinView.data.saved, false);
  const room = await getTeamRoom(w, jin, { teamId: team.teamId });
  assert.deepEqual([room.ok, room.code], [false, 'NOT_AVAILABLE']);
  const run = await runReleaseReview(w, jin, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'x' });
  assert.deepEqual([run.ok, run.code], [false, 'NOT_AVAILABLE']);
  const other = await getTeamRoom(w, { installationId: 'install-2', accountId: MINA }, { teamId: team.teamId });
  assert.equal(other.code, 'NOT_AVAILABLE');
});

test('M01: validation, project access, idempotent save and unique names per personal library', async () => {
  const w = world();
  const bad = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: '   ', reportFormat: 'brief', idempotencyKey: 'a' });
  assert.deepEqual([bad.ok, bad.code], [false, 'INVALID_INPUT']);
  const format = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: 'X', reportFormat: 'Full', idempotencyKey: 'b' });
  assert.equal(format.code, 'INVALID_INPUT');
  const noKey = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: 'X', reportFormat: 'brief' });
  assert.equal(noKey.code, 'INVALID_INPUT');
  const noAccess = await saveReleaseTeam(w, jin, { projectId: 'OPS', name: 'X', reportFormat: 'brief', idempotencyKey: 'c' });
  assert.equal(noAccess.code, 'NOT_AVAILABLE');

  const first = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: 'Ship Check', reportFormat: 'brief', idempotencyKey: 'd' });
  const replay = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: 'Ship Check', reportFormat: 'brief', idempotencyKey: 'd' });
  assert.equal(replay.ok, true);
  assert.equal(replay.data.version, first.data.version);
  const reused = await saveReleaseTeam(w, mina, { projectId: 'PAY', name: 'Other', reportFormat: 'brief', idempotencyKey: 'd' });
  assert.equal(reused.code, 'INVALID_INPUT');
  const dup = await saveReleaseTeam(w, mina, { projectId: 'OPS', name: 'ship   check', reportFormat: 'brief', idempotencyKey: 'e' });
  assert.equal(dup.code, 'INVALID_INPUT');
  assert.match(dup.safeMessage, /name/);
  const jinSame = await saveReleaseTeam(w, jin, { projectId: 'PAY', name: 'Ship Check', reportFormat: 'brief', idempotencyKey: 'f' });
  assert.equal(jinSame.ok, true);
  assert.equal(normaliseTeamName('  A   b '), 'A b');
});

// --- M02 / T03: instruction, idempotency and delegation -----------------------------------------

test('T03: chat instruction and shortcut create exactly one task, even on a concurrent double click', async () => {
  const w = world();
  const team = await saved(w);
  const [a, b] = await Promise.all([
    runReleaseReview(w, mina, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'click-1' }),
    runReleaseReview(w, mina, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'click-1' })
  ]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(a.data.taskId, b.data.taskId);
  const chat = await sendTeamMessage(w, mina, { teamId: team.teamId, issueRef: ISSUE,
    text: 'Are we ready to release?', idempotencyKey: 'msg-1' });
  assert.equal(chat.ok, true);
  assert.equal(chat.data.task.taskId, a.data.taskId, 'same target and source version is one task');
  assert.equal(chat.data.task.deduplicated, true);
  const [c, d] = await Promise.all([
    runReleaseReview(w, mina, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'click-2' }),
    runReleaseReview(w, mina, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'click-3' })
  ]);
  assert.equal(c.data.taskId, a.data.taskId);
  assert.equal(d.data.taskId, a.data.taskId);
  assert.equal(w.store.tasks.size, 1);
  assert.equal(w.runs.jobs.length, 1);
  const conflict = await runReleaseReview(w, mina, { teamId: team.teamId, issueRef: { issueKey: 'PAY-999' },
    idempotencyKey: 'click-1' });
  assert.equal(conflict.code, 'INVALID_INPUT');

  await drain(w);
  assert.equal(w.qa.calls.length, 1);
  assert.equal(w.pm.calls.length, 1);
});

test('M02: chat without a release intent or an issue replies without creating a task', async () => {
  const w = world();
  const team = await saved(w);
  const hello = await sendTeamMessage(w, mina, { teamId: team.teamId, issueRef: ISSUE, text: 'hi team',
    idempotencyKey: 'h1' });
  assert.equal(hello.ok, true);
  assert.equal(hello.data.task, null);
  assert.match(hello.data.reply.text, /Run release review/);
  const noIssue = await sendTeamMessage(w, mina, { teamId: team.teamId, text: 'Are we ready to release?',
    idempotencyKey: 'h2' });
  assert.equal(noIssue.data.task, null);
  assert.match(noIssue.data.reply.text, /Select an issue/);
  const replay = await sendTeamMessage(w, mina, { teamId: team.teamId, issueRef: ISSUE, text: 'hi team',
    idempotencyKey: 'h1' });
  assert.equal(replay.data.message.messageId, hello.data.message.messageId);
  assert.equal(w.store.tasks.size, 0);
  assert.equal(w.qa.calls.length + w.pm.calls.length, 0);
  const missing = await runReleaseReview(w, mina, { teamId: team.teamId, issueRef: { issueKey: 'NOPE-1' },
    idempotencyKey: 'n' });
  assert.equal(missing.code, 'NOT_AVAILABLE');
});

test('T03: PM delegates to QA, QA result feeds the PM synthesis, one call each under the same root task', async () => {
  const w = world();
  const team = await saved(w);
  const started = await review(w, team);
  const t = task(w, started.taskId);
  assert.equal(t.state, 'done');
  assert.equal(t.rootTaskId, t.taskId);
  assert.deepEqual(t.delegationPath, ['pm', 'qa']);
  assert.equal(w.qa.calls.length, 1);
  assert.equal(w.pm.calls.length, 1);
  assert.deepEqual(w.budget.reservations.map(r => [r.rootTaskId, r.role]), [[t.rootTaskId, 'qa'], [t.rootTaskId, 'pm']]);
  assert.equal(w.budget.settled.length, 2);
  assert.equal(t.modelCalls, 2);

  // QA sees only public sources: the restricted comment never reaches the model.
  assert.deepEqual(w.qa.calls[0].sources.map(s => s.id), ['R1', 'R2', 'R3', 'R4']);
  assert.equal(JSON.stringify(w.qa.calls[0]).includes('Internal note'), false);

  const pmInput = w.pm.calls[0];
  assert.equal(pmInput.qa.verdict, 'pass');
  assert.deepEqual(pmInput.qa.tests.map(f => f.itemId), ['PAY-142/R1#0', 'PAY-142/R1#1']);
  assert.deepEqual(pmInput.open.map(i => i.itemId), ['PAY-142/R1#2']);
  assert.equal(pmInput.readiness, 'not_ready');
  assert.equal(JSON.stringify(pmInput).includes('Internal note'), false);

  const opened = await openReleaseReport(w, mina, { reportId: t.reportId });
  assert.equal(opened.ok, true);
  const report = opened.data;
  assert.equal(report.readiness, 'not_ready');
  assert.deepEqual(report.reasons, ['unresolved_requests', 'no_release_approval']);
  assert.equal(report.summary, 'PM summary for PAY-142.');
  assert.equal(report.qa.verdict, 'pass');
  assert.deepEqual(report.qa.materials.map(m => [m.itemId, m.state, m.references]),
    [['PAY-142/R3#0', 'fulfilled', ['https://qa.example.test/r/142']]]);
  const approval = report.unresolved[0];
  assert.equal(approval.itemId, 'PAY-142/R1#2');
  assert.deepEqual(approval.owners, [JIN]);
  assert.equal(approval.state, 'waiting');
  assert.deepEqual(approval.reasons, ['promised']);
  assert.equal(approval.link, '/browse/PAY-142?focusedCommentId=R1');
  assert.equal(approval.question, 'Could you confirm "Release approval"?');
  assert.deepEqual(approval.citations.map(c => [c.sourceId, c.quote]),
    [['R1', 'approve the release'], ['R2', "I'll review the release on Friday"]]);
  assert.equal(report.freshness.status, 'current');
  assert.equal(report.freshness.label, null);
  assert.equal(report.resolved.length, 3, 'detailed format lists resolved items');

  const room = await getTeamRoom(w, mina, { teamId: team.teamId });
  assert.deepEqual(room.data.messages.map(m => [m.sender, m.kind]),
    [['pm', 'progress'], ['qa', 'result'], ['pm', 'report']]);
  assert.equal(room.data.tasks[0].state, 'done');
});

test('M02: Brief format keeps unresolved items and drops the resolved list', async () => {
  const w = world();
  const team = await saved(w, mina, { reportFormat: 'brief' });
  const started = await review(w, team);
  const report = (await openReleaseReport(w, mina, { reportId: task(w, started.taskId).reportId })).data;
  assert.equal(report.format, 'brief');
  assert.equal(report.unresolved.length, 1);
  assert.equal(report.resolved, undefined);
  assert.equal(report.qa.tests, undefined);
  assert.deepEqual(report.qa.counts, { tests: 2, materials: 1 });
});

test('T03: QA failure makes PM report cannot verify without inventing evidence; retry runs QA only once more', async () => {
  const w = world({ qaOptions: { failTimes: 1 } });
  const team = await saved(w);
  const started = await review(w, team);
  let t = task(w, started.taskId);
  assert.equal(t.state, 'partial');
  assert.deepEqual([t.stages.qa.status, t.stages.qa.failure, t.stages.qa.retryable], ['failed', 'model_error', true]);
  assert.equal(t.stages.pm.status, 'blocked');
  assert.equal(w.pm.calls.length, 0, 'PM makes no model call without a QA result');
  assert.equal(w.budget.released.length, 1);

  const blocked = (await openReleaseReport(w, mina, { reportId: t.reportId })).data;
  assert.equal(blocked.readiness, 'cannot_verify');
  assert.deepEqual(blocked.reasons, ['qa_unavailable']);
  assert.equal(blocked.qa, null);
  assert.equal(blocked.summary, null);
  assert.deepEqual(blocked.unresolved, []);
  assert.deepEqual(blocked.resolved, []);

  const staleRetry = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r1', expectedVersion: t.version - 1 });
  assert.equal(staleRetry.code, 'VERSION_CONFLICT');
  const retry = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r1', expectedVersion: t.version });
  assert.equal(retry.ok, true);
  assert.equal(retry.data.state, 'working');
  const again = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r1', expectedVersion: t.version });
  assert.equal(again.ok, true);
  assert.equal(w.runs.jobs.length, 1, 'double retry click enqueues once');
  await drain(w);
  t = task(w, started.taskId);
  assert.equal(t.state, 'done');
  assert.equal(w.qa.calls.length, 2);
  assert.equal(w.pm.calls.length, 1);
  assert.equal(new Set(w.budget.reservations.map(r => r.rootTaskId)).size, 1);
  assert.notEqual(t.reportId, blocked.reportId);
  const notPartial = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r2', expectedVersion: t.version });
  assert.equal(notPartial.code, 'INVALID_INPUT');
});

test('T03: PM failure keeps the QA result and retry re-runs only the PM stage', async () => {
  const w = world({ pmOptions: { respond: (input, i) => i === 0
    ? { summary: 'x', questions: [{ itemId: 'PAY-142/R9#0', text: 'Invented?' }] }
    : { summary: 'Approval is pending.', questions: [] } } });
  const team = await saved(w);
  const started = await review(w, team);
  let t = task(w, started.taskId);
  assert.equal(t.state, 'partial');
  assert.equal(t.stages.qa.status, 'done');
  assert.deepEqual([t.stages.pm.status, t.stages.pm.failure], ['failed', 'invalid_output']);
  assert.equal(t.reportId, undefined);
  const readsBefore = w.reader.reads.length;
  await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r', expectedVersion: t.version });
  await drain(w);
  t = task(w, started.taskId);
  assert.equal(t.state, 'done');
  assert.equal(w.qa.calls.length, 1);
  assert.equal(w.pm.calls.length, 2);
  assert.equal(w.reader.reads.length, readsBefore, 'PM retry reuses the QA evidence and reads no Jira source');
  const report = (await openReleaseReport(w, mina, { reportId: t.reportId })).data;
  assert.equal(report.summary, 'Approval is pending.');
  assert.equal(report.unresolved[0].question, null);
});

test('P16: external calls are capped per root task including retries', async () => {
  const w = world({ qaOptions: { failTimes: 1 }, limits: { maxModelCalls: 2 } });
  const team = await saved(w);
  const started = await review(w, team);
  let t = task(w, started.taskId);
  await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r1', expectedVersion: t.version });
  await drain(w);
  t = task(w, started.taskId);
  assert.equal(t.state, 'partial');
  assert.equal(t.stages.qa.status, 'done');
  assert.deepEqual([t.stages.pm.failure, t.stages.pm.retryable], ['call_limit', false]);
  assert.equal(w.qa.calls.length + w.pm.calls.length, 2);
  const refused = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r2', expectedVersion: t.version });
  assert.deepEqual([refused.ok, refused.code, refused.retryable], [false, 'BUDGET_HELD', false]);
  assert.equal(w.runs.jobs.length, 0);
});

test('P16: a stage is retried at most maxStageAttempts times', async () => {
  const w = world({ qaOptions: { failTimes: 5 }, limits: { maxStageAttempts: 2 } });
  const team = await saved(w);
  const started = await review(w, team);
  let t = task(w, started.taskId);
  await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r1', expectedVersion: t.version });
  await drain(w);
  t = task(w, started.taskId);
  assert.equal(t.stages.qa.attempts, 2);
  const refused = await retryReleaseReview(w, mina, { taskId: t.taskId, idempotencyKey: 'r2', expectedVersion: t.version });
  assert.equal(refused.ok, false);
  assert.equal(refused.retryable, false);
  assert.equal(w.qa.calls.length, 2);
});

test('P17: a refused budget reservation holds PM without calling the model', async () => {
  const w = world({ budgetOptions: { limitCalls: 1 } });
  const team = await saved(w);
  const started = await review(w, team);
  const t = task(w, started.taskId);
  assert.equal(t.state, 'partial');
  assert.deepEqual([t.stages.pm.failure, t.stages.pm.retryable], ['budget_held', true]);
  assert.equal(w.pm.calls.length, 0);
  assert.equal(t.modelCalls, 1);
});

test('P16: QA source collection failure is reported as incomplete without a model call', async () => {
  const w = world({ issues: { 'PAY-142': issue('PAY-142', 'done', [R1, R2], { complete: false, failedStage: 'comments' }) } });
  const team = await saved(w);
  const started = await review(w, team);
  const t = task(w, started.taskId);
  assert.deepEqual([t.state, t.stages.qa.failure], ['partial', 'source_incomplete']);
  assert.equal(w.qa.calls.length, 0);
  const report = (await openReleaseReport(w, mina, { reportId: t.reportId })).data;
  assert.equal(report.readiness, 'cannot_verify');
});

test('P04: PM output cannot re-delegate, and the delegation guard blocks cycles and depth', async () => {
  const w = world({ pmOptions: { respond: () => ({ summary: 'Need QA again.', questions: [], delegateTo: 'qa',
    tasks: [{ role: 'qa', goal: 'repeat' }] }) } });
  const team = await saved(w);
  const started = await review(w, team);
  assert.equal(task(w, started.taskId).state, 'done');
  assert.equal(w.qa.calls.length, 1);
  assert.equal(w.runs.jobs.length, 0);
  assert.equal(delegationAllowed(['pm'], 'qa'), true);
  assert.equal(delegationAllowed([], 'qa'), false, 'only the PM leader delegates');
  assert.equal(delegationAllowed(['pm', 'qa'], 'pm'), false);
  assert.equal(delegationAllowed(['pm', 'qa'], 'qa'), false);
  assert.equal(delegationAllowed(['pm'], 'pm'), false);
  assert.equal(delegationAllowed(['pm'], 'qa', 1), false);
});

test('duplicate job delivery after completion makes no further model calls', async () => {
  const w = world();
  const team = await saved(w);
  const started = await review(w, team);
  const t = task(w, started.taskId);
  await processReleaseReview(w, { installationId: INSTALL, taskId: t.taskId, rootTaskId: t.rootTaskId });
  assert.equal(w.qa.calls.length + w.pm.calls.length, 2);
  assert.equal(task(w, started.taskId).version, t.version);
});

test('QA fail outcome makes the report not ready with qa_failed; PM input carries no raw Jira text', async () => {
  const F2 = comment('R2', 'PAY-142', '09:10', JIN, 'Security failed. QA passed.');
  const script = { R1: { candidates: [
    { unit: 0, quote: 'share security', kind: 'answer', assignment: 'single', responderIds: [JIN],
      deliverable: 'Security test result' },
    { unit: 1, quote: 'approve the release', kind: 'approval', assignment: 'single', responderIds: [JIN],
      deliverable: 'Release approval' }
  ] }, R2: { claims: [
    { request: { sourceId: 'R1', unit: 0 }, quote: 'Security failed', relation: 'fulfillment', outcome: 'fail' }
  ] } };
  const w = world({ issues: { 'PAY-142': issue('PAY-142', 'done', [R1, F2]) }, qa: qaModel({ script }) });
  const team = await saved(w);
  const started = await review(w, team);
  const report = (await openReleaseReport(w, mina, { reportId: task(w, started.taskId).reportId })).data;
  assert.equal(report.qa.verdict, 'fail');
  assert.equal(report.readiness, 'not_ready');
  assert.equal(report.reasons[0], 'qa_failed');
  const pmInput = JSON.stringify(w.pm.calls[0]);
  assert.equal(pmInput.includes('Security failed'), false);
  assert.equal(pmInput.includes('share security'), false);
});

test('a job delivered while a stage is running does not start that stage again', async () => {
  const w = world();
  const team = await saved(w);
  const started = await runReleaseReview(w, mina, { teamId: team.teamId, issueRef: ISSUE, idempotencyKey: 'k' });
  const job = w.runs.jobs.shift();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const interpret = w.qa.interpret;
  w.qa.interpret = async input => { await gate; return interpret(input); };
  const first = processReleaseReview(w, job);
  await new Promise(resolve => setImmediate(resolve));
  await processReleaseReview(w, job);
  release();
  await first;
  assert.equal(w.qa.calls.length, 1);
  assert.equal(w.pm.calls.length, 1);
  assert.equal(task(w, started.data.taskId).state, 'done');
});

// --- Report freshness and access on open --------------------------------------------------------

test('report keeps its creation-time record and shows Source changed · Run again after a new comment', async () => {
  const w = world();
  const team = await saved(w);
  const first = await review(w, team);
  const reportId = task(w, first.taskId).reportId;
  w.reader.issues.set('PAY-142', issue('PAY-142', 'done', [R1, R2, R3, R4, R5, HIDDEN]));
  const old = (await openReleaseReport(w, mina, { reportId })).data;
  assert.equal(old.readiness, 'not_ready');
  assert.equal(old.freshness.status, 'stale');
  assert.equal(old.freshness.label, 'Source changed · Run again');
  assert.equal(old.unresolved.length, 1);

  const second = await review(w, team, 'run-2');
  assert.notEqual(second.taskId, first.taskId);
  const fresh = (await openReleaseReport(w, mina, { reportId: task(w, second.taskId).reportId })).data;
  assert.equal(fresh.readiness, 'ready');
  assert.deepEqual(fresh.unresolved, []);
  assert.equal(fresh.freshness.status, 'current');
  assert.equal(w.qa.calls.length, 2);
});

test('restricted or edited sources are removed from an old report on open, and access is re-checked', async () => {
  const w = world();
  const team = await saved(w);
  const started = await review(w, team);
  const reportId = task(w, started.taskId).reportId;
  const r2Restricted = { ...R2, visibility: 'restricted' };
  w.reader.issues.set('PAY-142', issue('PAY-142', 'done', [R1, r2Restricted, R3, R4]));
  const view = (await openReleaseReport(w, mina, { reportId })).data;
  assert.equal(view.freshness.status, 'stale');
  assert.equal(JSON.stringify(view).includes('Security passed'), false);
  assert.equal(JSON.stringify(view).includes('Friday'), false);
  assert.deepEqual(view.unresolved[0].citations.map(c => c.sourceId), ['R1']);

  const r1Restricted = { ...R1, visibility: 'restricted' };
  w.reader.issues.set('PAY-142', issue('PAY-142', 'done', [r1Restricted, R2, R3, R4]));
  const gone = (await openReleaseReport(w, mina, { reportId })).data;
  assert.deepEqual(gone.unresolved, [], 'items whose request source is no longer shareable are removed');
  assert.equal(gone.resolved.some(i => i.itemId.includes('/R1#')), false);

  assert.equal((await openReleaseReport(w, jin, { reportId })).code, 'NOT_AVAILABLE');
  w.reader.denied.add(`${MINA}:PAY-142`);
  assert.equal((await openReleaseReport(w, mina, { reportId })).code, 'NOT_AVAILABLE');
  const room = (await getTeamRoom(w, mina, { teamId: team.teamId })).data;
  assert.equal(room.messages.every(m => m.text === 'This message refers to an issue you can no longer view.'), true);
});

// --- Personal and shared team separation --------------------------------------------------------

test('no private data crosses personal teams: each owner runs and stores its own review', async () => {
  const store = memoryStore();
  const reader = fakeReader({ issues: { 'PAY-142': issue('PAY-142', 'done', [R1, R2, R3, R4]) } });
  const w = world({ store, reader });
  const minaTeam = await saved(w);
  const jinTeam = await saved(w, jin);
  await review(w, minaTeam, 'm');
  await review(w, jinTeam, 'j', jin);
  assert.equal(w.qa.calls.length, 2, 'Jin\'s team does not reuse Mina\'s QA result');
  assert.equal(w.pm.calls.length, 2);
  const roots = new Set(w.budget.reservations.map(r => r.rootTaskId));
  assert.equal(roots.size, 2);
  const minaRoom = (await getTeamRoom(w, mina, { teamId: minaTeam.teamId })).data;
  const jinRoom = (await getTeamRoom(w, jin, { teamId: jinTeam.teamId })).data;
  assert.equal(minaRoom.tasks.length, 1);
  assert.equal(jinRoom.tasks.length, 1);
  assert.notEqual(minaRoom.tasks[0].taskId, jinRoom.tasks[0].taskId);
  const minaReport = minaRoom.tasks[0].reportId;
  assert.equal((await openReleaseReport(w, jin, { reportId: minaReport })).code, 'NOT_AVAILABLE');
});

test('issue from another project cannot be reviewed by a team saved for PAY', async () => {
  const other = issue('OPS-7', 'done', [comment('O1', 'OPS-7', '09:00', MINA, 'Ship it?')]);
  const w = world({ issues: { 'PAY-142': issue('PAY-142', 'done', [R1]), 'OPS-7': { ...other, projectId: 'OPS', issueId: 'OPS-7' } } });
  const team = await saved(w);
  const result = await runReleaseReview(w, mina, { teamId: team.teamId, issueRef: { issueKey: 'OPS-7' }, idempotencyKey: 'o' });
  assert.equal(result.code, 'NOT_AVAILABLE');
  assert.equal(w.store.tasks.size, 0);
});
