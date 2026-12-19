import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRuntime, MemoryResultStore } from '../dist/forge/project/index.js';
import { issueTally } from '../dist/domain/requests/index.js';
import { at, comment, C1, C2, C3, C4, C5, C6, JIN, SCRIPT, scriptedModel, fakeBudget, POLICY } from './fixtures/request-scenario.mjs';
import { fakeProjectJira, fakeClock, gatedModel, tick } from './fixtures/project-jira.mjs';

const Q3 = 'PAY-142/C1#2';

function setup({ model = scriptedModel(SCRIPT), dailyLimit, pageSize, now = at('10:00') } = {}) {
  const jira = fakeProjectJira('PAY', { pageSize });
  const store = new MemoryResultStore();
  const clock = fakeClock(now);
  const signals = [];
  const runtime = new ProjectRuntime({
    projectId: 'PAY', installationId: 'install-1', jira, store, interpreter: model, budget: fakeBudget(),
    policy: POLICY, clock: clock.now, signals: { publish: s => signals.push(s) },
    ...(dailyLimit !== undefined ? { dailyLimit } : {})
  });
  return { jira, store, clock, signals, runtime, model };
}

async function result(runtime, issueId) {
  return (await runtime.results()).current.find(a => a.issueId === issueId);
}
const q3State = async runtime => (await result(runtime, 'PAY-142'))?.requests.find(r => r.id === Q3)?.state;

test('A27: discovery pages all 25 issues, processes open and recent work first and never claims completion early', async () => {
  const { jira, runtime, model } = setup({ pageSize: 10, now: at('10:00') });
  const old = new Date(Date.parse(at('10:00')) - 60 * 86400_000).toISOString();
  for (let i = 1; i <= 25; i++) {
    const id = 'OPS-' + String(i).padStart(2, '0');
    const note = comment('N' + i, id, '09:00', JIN, 'Build note ' + i);
    jira.add(id, i === 1 ? { category: 'done', updatedAt: old, sources: [{ ...note, createdAt: old }] }
      : { category: i % 3 === 0 ? 'done' : 'indeterminate', sources: [note] });
  }
  runtime.enable();
  await runtime.reconcile({ maxPages: 1 });
  let status = runtime.status();
  assert.equal(status.discovering, true);
  assert.equal(status.state, 'initializing');
  assert.equal(status.complete, false);
  await runtime.reconcile();
  status = runtime.status();
  assert.equal(status.discovering, false);
  assert.equal(status.counts.pending, 25);
  assert.equal(status.complete, false);

  await runtime.runPending({ max: 24 });
  assert.deepEqual(runtime.pendingIssueIds(), ['OPS-01'], 'the 60-day-old done issue is processed last');
  await runtime.runPending();
  status = runtime.status();
  assert.equal(status.counts.current, 25);
  assert.equal(status.targetTotal, 25);
  assert.equal(status.complete, true);
  assert.equal(status.state, 'active');
  assert.equal(model.calls.length, 25);
});

test('A19: a slower analysis of older sources cannot overwrite a newer committed result', async () => {
  const gated = gatedModel(scriptedModel(SCRIPT));
  const { jira, runtime } = setup({ model: gated });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  const older = runtime.analyzeNow('PAY-142');
  await tick(); await tick();
  jira.addSource('PAY-142', C5);
  const newer = runtime.analyzeNow('PAY-142');
  await tick(); await tick();
  assert.equal(gated.gates.length, 2);
  gated.gates[1].release();
  assert.equal((await newer).outcome, 'committed');
  gated.gates[0].release();
  assert.equal((await older).outcome, 'rejected_stale');
  assert.equal(issueTally(await result(runtime, 'PAY-142')).fulfilled, 3);
});

test('A22: redelivered events and unchanged re-analysis add no activity and no model calls', async () => {
  const { jira, runtime, model } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  jira.addSource('PAY-142', C2);
  assert.equal(runtime.handleEvent({ eventId: 'e2', type: 'comment_changed', issueId: 'PAY-142' }), 'accepted');
  await runtime.runPending();
  const rows = await runtime.activity();
  assert.deepEqual(rows.filter(r => r.change === 'fulfilled').map(r => r.requestId).sort(), ['PAY-142/C1#0', 'PAY-142/C1#1']);
  const calls = model.calls.length;
  assert.equal(runtime.handleEvent({ eventId: 'e2', type: 'comment_changed', issueId: 'PAY-142' }), 'duplicate');
  await runtime.runPending();
  assert.equal((await runtime.analyzeNow('PAY-142')).outcome, 'unchanged');
  assert.equal(model.calls.length, calls);
  assert.equal((await runtime.activity()).length, rows.length);
});

test('A28: an event during discovery, a duplicate and a lost event converge on the latest version', async () => {
  const { jira, runtime, model } = setup({ pageSize: 1 });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] }).add('PAY-151', { sources: [C4] });
  runtime.enable();
  await runtime.reconcile({ maxPages: 1 });
  jira.addSource('PAY-142', C5);
  runtime.handleEvent({ eventId: 'e5', type: 'comment_changed', issueId: 'PAY-142' });
  runtime.handleEvent({ eventId: 'e5', type: 'comment_changed', issueId: 'PAY-142' });
  await runtime.reconcile();
  await runtime.runPending();
  assert.equal(await q3State(runtime), 'fulfilled');
  jira.addSource('PAY-142', C6); // event lost
  await runtime.runPending();
  assert.equal(await q3State(runtime), 'fulfilled');
  await runtime.reconcile();
  await runtime.runPending();
  assert.equal(await q3State(runtime), 'needs_review');
  const inputs = model.calls.map(c => c.issueKey + ':' + c.sources.map(s => s.id).join(','));
  assert.equal(new Set(inputs).size, inputs.length, 'identical inputs are never analysed twice');
});

test('A29: manual mode separates stale results, pause blocks analysis and commits, resume applies the change', async () => {
  const gated = gatedModel(scriptedModel(SCRIPT));
  const { jira, runtime } = setup({ model: gated });
  const release = async promise => { await tick(); await tick(); gated.gates.at(-1).release(); return promise; };
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await release(runtime.analyzeNow('PAY-142'));
  runtime.setMode('manual');
  jira.addSource('PAY-142', C5);
  runtime.handleEvent({ eventId: 'e5', type: 'comment_changed', issueId: 'PAY-142' });
  let results = await runtime.results();
  assert.deepEqual(results.current.map(a => a.issueId), []);
  assert.deepEqual(results.stale, ['PAY-142']);
  await runtime.runPending();
  assert.equal(gated.gates.length, 1, 'manual mode does not run automatically');
  await release(runtime.analyzeNow('PAY-142'));
  assert.equal(await q3State(runtime), 'fulfilled');

  jira.addSource('PAY-142', C6);
  runtime.handleEvent({ eventId: 'e6', type: 'comment_changed', issueId: 'PAY-142' });
  const inFlight = runtime.analyzeNow('PAY-142');
  await tick(); await tick();
  runtime.pause();
  gated.gates.at(-1).release();
  assert.equal((await inFlight).outcome, 'discarded');
  assert.equal((await runtime.analyzeNow('PAY-142')).outcome, 'stopped');
  await runtime.runPending({ manualRun: true });
  assert.equal(runtime.status().state, 'paused');
  assert.equal(gated.gates.length, 3);

  runtime.resume();
  runtime.setMode('automatic');
  await runtime.reconcile();
  const run = runtime.runPending();
  await tick(); await tick(); await tick();
  gated.gates.at(-1).release();
  await run;
  assert.equal(await q3State(runtime), 'needs_review');
});

test('A30: deletion and moves apply while paused, late results are rejected, nothing leaks to the other project', async () => {
  const gated = gatedModel(scriptedModel(SCRIPT));
  const { jira, runtime, store } = setup({ model: gated });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] }).add('PAY-151', { sources: [C4] });
  runtime.enable();
  await runtime.reconcile();
  const first = runtime.runPending();
  await tick(); await tick();
  gated.gates[0].release();
  await tick(); await tick(); await tick();
  const lateRun = first; // PAY-151 is now waiting on its gate
  runtime.pause();
  jira.issues.get('PAY-142').projectId = 'OPS';
  runtime.handleEvent({ eventId: 'm1', type: 'issue_moved', issueId: 'PAY-142' });
  jira.issues.get('PAY-151').state = 'deleted';
  runtime.handleEvent({ eventId: 'd1', type: 'issue_deleted', issueId: 'PAY-151' });
  await runtime.settle();
  gated.gates[1].release();
  await lateRun;
  assert.deepEqual((await runtime.results()).current, []);
  assert.deepEqual(await runtime.activity(), []);
  assert.deepEqual(await store.list(), []);
  assert.equal(runtime.status().targetTotal, 0);
});

test('A30: access revocation found by reconciliation is applied during a pause', async () => {
  const { jira, runtime } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  runtime.pause();
  jira.issues.get('PAY-142').state = 'forbidden';
  await runtime.reconcile();
  assert.deepEqual((await runtime.results()).current, []);
  assert.deepEqual(await runtime.activity(), []);
});

test('A31: the daily limit holds the remainder, blocks manual runs and resumes on the next UTC day', async () => {
  const { jira, runtime, model, clock } = setup({ dailyLimit: 2, now: '2026-12-17T10:00:00.000Z' });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] }).add('PAY-151', { sources: [C4] })
    .add('PAY-160', { sources: [comment('C9', 'PAY-160', '09:00', JIN, 'Deploy window moved.')] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  assert.equal(model.calls.length, 2);
  let status = runtime.status();
  assert.equal(status.state, 'limit_reached');
  assert.equal(status.counts.held, 1);
  assert.equal(status.complete, false);
  const held = runtime.heldIssueIds()[0];
  assert.equal((await runtime.analyzeNow(held)).outcome, 'held');
  assert.equal(model.calls.length, 2);
  runtime.pause();
  assert.deepEqual(runtime.status().reasons, ['paused', 'limit_reached']);
  runtime.resume();
  clock.set('2026-12-18T00:00:05.000Z');
  await runtime.runPending();
  assert.equal(model.calls.length, 3);
  assert.equal(runtime.status().complete, true);
});

test('A36: a restricted-only comment changes nothing anyone can observe', async () => {
  const { jira, runtime, model, signals } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const before = { calls: model.calls.length, signals: signals.length, activity: (await runtime.activity()).length };
  jira.addSource('PAY-142', comment('C8', 'PAY-142', '10:20', JIN, 'Internal: approved.', { visibility: 'restricted' }));
  runtime.handleEvent({ eventId: 'r1', type: 'comment_changed', issueId: 'PAY-142' });
  await runtime.runPending();
  assert.equal(model.calls.length, before.calls);
  assert.equal(signals.length, before.signals);
  assert.equal((await runtime.activity()).length, before.activity);
  assert.ok(!JSON.stringify(await runtime.results()).includes('C8'));
  assert.equal(runtime.status().counts.current, 1);
});

test('A37: excluded labels hide results, re-inclusion re-analyses current sources, disabled projects accept nothing', async () => {
  const gated = gatedModel(scriptedModel(SCRIPT));
  const { jira, runtime, signals } = setup({ model: gated });
  const drive = async promise => { for (let i = 0; i < 6; i++) await tick(); while (gated.gates.some(g => !g.done)) { const g = gated.gates.find(x => !x.done); g.done = true; g.release(); await tick(); } return promise; };
  runtime.setExcludedLabels(['no-docket']);
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await drive(runtime.runPending());
  jira.touch('PAY-142', { labels: ['no-docket'] });
  runtime.handleEvent({ eventId: 'l1', type: 'issue_updated', issueId: 'PAY-142' });
  await drive(runtime.runPending());
  assert.deepEqual((await runtime.results()).current, []);
  assert.deepEqual(await runtime.activity(), []);
  assert.equal(runtime.status().counts.excluded, 1);

  jira.addSource('PAY-142', C5);
  jira.touch('PAY-142', { labels: [] });
  runtime.handleEvent({ eventId: 'l2', type: 'issue_updated', issueId: 'PAY-142' });
  await drive(runtime.runPending());
  assert.equal(await q3State(runtime), 'fulfilled');

  jira.addSource('PAY-142', C6);
  const late = runtime.analyzeNow('PAY-142');
  for (let i = 0; i < 6; i++) await tick();
  const signalCount = signals.length;
  runtime.disable();
  gated.gates.at(-1).release();
  assert.equal((await late).outcome, 'discarded');
  assert.equal(runtime.handleEvent({ eventId: 'l3', type: 'issue_updated', issueId: 'PAY-142' }), 'ignored');
  assert.deepEqual((await runtime.results()).current, []);
  assert.deepEqual(await runtime.activity(), []);
  assert.equal(signals.length, signalCount);
  assert.equal(runtime.status().state, 'disabled');
});

test('result and activity commit together once, and refresh signals carry no content', async () => {
  const { jira, runtime, store, signals } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const stored = await store.get('PAY-142');
  const rows = await runtime.activity();
  assert.equal(stored.resultVersion, 1);
  assert.ok(rows.every(r => r.resultVersion === 1 && r.policyVersion === POLICY.version && r.actor === 'agent'));
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.deepEqual(signals, [{ projectId: 'PAY', resultVersion: 1 }]);
  const conflict = await store.commit({ issueId: 'PAY-142', expectedResultVersion: 0,
    result: { assessment: stored.assessment, sourceVersion: stored.sourceVersion }, activity: [] });
  assert.equal(conflict.ok, false);
  assert.equal((await runtime.activity()).length, rows.length);
});

test('a policy change re-queues analysed issues without new request IDs', async () => {
  const { jira, runtime, model } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const ids = (await result(runtime, 'PAY-142')).requests.map(r => r.id);
  runtime.applyPolicy({ version: 'policy-2' });
  assert.deepEqual((await runtime.results()).stale, ['PAY-142']);
  await runtime.runPending();
  assert.equal(model.calls.length, 2);
  const after = await result(runtime, 'PAY-142');
  assert.equal(after.policyVersion, 'policy-2');
  assert.deepEqual(after.requests.map(r => r.id), ids);
});

test('review regressions: missing source versions fail safely and failed analyses retry a bounded number of times', async () => {
  const { jira, runtime } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  const original = jira.getIssue.bind(jira);
  jira.getIssue = async id => { const r = await original(id); if (r.kind === 'facts') delete r.facts.sourceVersion; return r; };
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  assert.equal(runtime.status().counts.failed, 1);
  assert.deepEqual((await runtime.results()).current, []);
  jira.getIssue = original;

  let failures = 1;
  const flaky = scriptedModel(SCRIPT);
  const inner = flaky.interpret.bind(flaky);
  flaky.interpret = async input => { if (failures-- > 0) throw new Error('transient'); return inner(input); };
  const second = setup({ model: flaky });
  second.jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  second.runtime.enable();
  await second.runtime.reconcile();
  await second.runtime.runPending();
  assert.equal(second.runtime.status().counts.failed, 1);
  await second.runtime.runPending();
  assert.equal(second.runtime.status().counts.current, 1);
});

test('review regressions: re-enabling re-verifies issues before showing results', async () => {
  const { jira, runtime } = setup();
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  runtime.disable();
  jira.issues.get('PAY-142').projectId = 'OPS';
  runtime.enable();
  assert.deepEqual((await runtime.results()).current, []);
  await runtime.reconcile();
  assert.equal(runtime.status().targetTotal, 0);
});

test('Status changes refresh the issue without reinterpreting requests or duplicating activity', async () => {
  const { jira, runtime, model, signals } = setup();
  const id = 'PAY-142';
  jira.add(id, { category: 'done', sources: [C1, C2, C3, C5, C6] });
  runtime.enable();
  await runtime.analyzeNow(id);
  const before = await result(runtime, id);
  const activity = await runtime.activity();
  const calls = model.calls.length;
  const count = signals.length;
  for (const category of ['indeterminate', 'done']) {
    jira.touch(id, { category });
    assert.equal((await runtime.analyzeNow(id)).outcome, 'committed');
    const after = await result(runtime, id);
    assert.equal(after.jiraStatus.category, category);
    assert.deepEqual(after.requests, before.requests);
    assert.equal((await runtime.analyzeNow(id)).outcome, 'unchanged');
  }
  assert.equal(model.calls.length, calls);
  assert.equal(signals.length, count + 2);
  assert.deepEqual(await runtime.activity(), activity);
});

test('pending issues advance before held retries in a bounded queue pass', async () => {
  const {runtime,jira}=setup({dailyLimit:0});
  jira.add('A',{sources:[comment('a','A','09:00',JIN,'A')]});
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending({max:1});
  assert.deepEqual(runtime.heldIssueIds(),['A']);
  jira.add('B',{sources:[comment('b','B','09:00',JIN,'B')]});
  await runtime.reconcile();
  await runtime.runPending({max:1});
  assert.deepEqual(runtime.pendingIssueIds(),[]);
});
