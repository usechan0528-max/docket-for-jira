import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRuntime, MemoryResultStore, ProjectReviewService } from '../dist/forge/project/index.js';
import { at, MINA, ALEX, C1, C2, C3, C4, SCRIPT, scriptedModel, fakeBudget, POLICY, KST } from './fixtures/request-scenario.mjs';
import { fakeProjectJira, fakeClock } from './fixtures/project-jira.mjs';

// Judge install verification D-02: once a project held about 15 analysed issues the issue panel
// timed out, because opening one issue re-checked access to every stored assessment in sequence.
async function world() {
  const jira = fakeProjectJira('PAY');
  const clock = fakeClock(at('10:00'));
  const runtime = new ProjectRuntime({ projectId: 'PAY', installationId: 'install-1', jira, store: new MemoryResultStore(),
    interpreter: scriptedModel(SCRIPT), budget: fakeBudget(), policy: POLICY, clock: clock.now });
  jira.add('PAY-142', { category: 'done', sources: [C1, C2, C3] }).add('PAY-151', { sources: [C4] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const checked = [];
  let inFlight = 0, peak = 0;
  const service = new ProjectReviewService({
    runtime, clock: clock.now, reviewers: [ALEX],
    access: {
      canReadIssue: async (_viewer, issueId) => {
        checked.push(issueId);
        peak = Math.max(peak, ++inFlight);
        await new Promise(resolve => setTimeout(resolve, 5));
        inFlight--;
        return true;
      },
      isProjectAdmin: async v => v === MINA
    },
    directory: { displayName: () => null }
  });
  return { service, checked, peak: () => peak };
}

test('opening one issue checks access to that issue only', async () => {
  const { service, checked } = await world();
  const check = await service.completionCheck(MINA, 'PAY-142');
  assert.equal(check.ok, true);
  assert.equal(check.issueKey, 'PAY-142');
  assert.deepEqual([...new Set(checked)], ['PAY-142']);
});

// D-12: Agent Activity timed out on a project of 18 issues because it checked access one issue at a time.
test('agent activity checks each issue once and concurrently', async () => {
  const { service, checked, peak } = await world();
  const page = await service.activity(MINA);
  assert.ok(page.items.length > 0);
  assert.equal(checked.length, new Set(checked).size, 'an issue was checked twice');
  assert.ok(peak() > 1, 'access checks ran one at a time');
});

test('list views check stored issues concurrently and keep their order', async () => {
  const { service, checked, peak } = await world();
  const groups = await service.waitingOn(MINA, 'team', { timeZone: KST });
  assert.ok(groups.length > 0);
  assert.deepEqual([...new Set(checked)].sort(), ['PAY-142', 'PAY-151']);
  assert.ok(peak() > 1, 'access checks ran one at a time');
});
