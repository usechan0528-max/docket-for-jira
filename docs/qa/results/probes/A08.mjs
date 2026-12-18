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


const model = scriptedModel(SCRIPT);
const interpret = model.interpret.bind(model);
let calls = 0;
model.interpret = async input => {
  if (++calls === 1) throw new Error('transient');
  return interpret(input);
};
const { jira, runtime } = setup({model});
for (const id of ['PAY-142','PAY-143']) jira.add(id, {category:'done', sources:[C1,C2,C3]});
runtime.enable();
await runtime.reconcile();
await runtime.runPending();
assert.equal(runtime.status().counts.failed,1);
assert.equal(runtime.status().counts.current,1);
assert.equal(calls,2);
await runtime.runPending();
assert.equal(runtime.status().counts.current,2);
assert.equal(calls,3);
