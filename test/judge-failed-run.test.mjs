import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRuntime, MemoryResultStore } from '../dist/forge/project/index.js';
import { at, comment, MINA, C1, C2, C3, SCRIPT, scriptedModel, fakeBudget, POLICY } from './fixtures/request-scenario.mjs';
import { fakeProjectJira, fakeClock } from './fixtures/project-jira.mjs';

// Judge install verification D-04: a failed reviewer run replaced a valid result with "failed".
async function world() {
  const jira = fakeProjectJira('PAY');
  const clock = fakeClock(at('10:00'));
  let failing = false;
  const broken = { role: 'reviewer', modelVersion: 'other-model:medium', interpret: async () => { throw new Error('NOT_AVAILABLE'); } };
  const runtime = new ProjectRuntime({ projectId: 'PAY', installationId: 'install-1', jira, store: new MemoryResultStore(),
    interpreter: scriptedModel(SCRIPT), budget: fakeBudget(), policy: POLICY, clock: clock.now,
    modelFor: () => failing ? { interpreter: broken, budget: fakeBudget() } : undefined });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  return { jira, clock, runtime, fail: () => { failing = true; } };
}
const currentIds = async runtime => (await runtime.results()).current.map(a => a.issueId);

test('a failed manual run keeps the valid result for unchanged sources', async () => {
  const { runtime, fail } = await world();
  assert.deepEqual(await currentIds(runtime), ['PAY-142']);
  const before = (await runtime.results()).current[0];
  fail();
  assert.equal((await runtime.analyzeNow('PAY-142')).outcome, 'failed');
  assert.equal(runtime.phase('PAY-142'), 'current');
  assert.deepEqual((await runtime.results()).current[0], before);
});

test('a failed run after the sources changed does not show the superseded result', async () => {
  const { jira, clock, runtime, fail } = await world();
  const extra = comment('C9', 'PAY-142', '11:00', MINA,'Please also share the rollback plan.');
  clock.set(extra.createdAt);
  jira.addSource('PAY-142', extra);
  runtime.handleEvent({ eventId: 'e9', type: 'comment_changed', issueId: 'PAY-142' });
  fail();
  assert.equal((await runtime.analyzeNow('PAY-142')).outcome, 'failed');
  assert.equal(runtime.phase('PAY-142'), 'failed');
  assert.deepEqual(await currentIds(runtime), []);
});
