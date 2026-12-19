import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rollup } from '../scripts/round5-rollup.mjs';

const row = {
  id: 'TC-B-M05', status: 'Pass', build: 'test-build', revision: 'a'.repeat(40),
  role: 'Requester and responder', expected: 'Receipt is not approval',
  actual: 'Receipt left the approval pending', evidence: 'notes.md#receipt',
  sites: { QA: 'Pass', Dev: 'Pass' }, restored: true
};
const report = (r = row) => rollup({ B: { results: [r] } });

test('missing reports preserve the baseline and all 19 primary PRD groups', () => {
  const r = rollup({});
  assert.deepEqual(r.counts, { Pass: 169, Fail: 0, Blocked: 11 });
  assert.equal(r.missing.length, 11);
  assert.equal(Object.keys(r.prd).length, 19);
  assert.equal(Object.values(r.prd).filter(p => p.live === 0).length, 11);
  assert.equal(r.results.length, 180);
  for (const item of r.results) {
    assert.ok(item.automation.length > 0, item.id);
    for (const file of item.automation) assert.ok(existsSync(new URL('../' + file, import.meta.url)), file);
  }
});

test('new observations require named sites, restoration and evidence review', () => {
  for (const change of [{ sites: { QA: 'Pass' } }, { restored: false }, { evidence: '' },
    { revision: 'unknown' }, { sites: { QA: 'Pass', Dev: 'Blocked' } }]) {
    assert.equal(report({ ...row, ...change }).candidates.length, 0);
  }
  const r = report();
  assert.deepEqual(r.candidates, [row.id]);
  assert.equal(r.counts.Pass, 169);
  assert.equal(r.results.find(x => x.id === row.id).status, 'Blocked');
  const reviews = { [row.id]: r.results.find(x => x.id === row.id).digest };
  assert.equal(rollup({ B: { results: [row] } }, reviews).counts.Pass, 170);
  assert.throws(() => rollup({ B: { results: [{ ...row, build: 'changed' }] } }, reviews));
  assert.equal(report({ ...row, sites: { QA: 'Pass', Dev: 'Fail' } }).counts.Fail, 1);
});

test('reject duplicate rows, unknown statuses, wrong ownership and changes to previous passes', () => {
  assert.throws(() => rollup({ B: { results: [row, row] } }));
  assert.throws(() => report({ ...row, status: 'OK' }));
  assert.throws(() => report({ ...row, sites: { QA: 'Pass', Dev: 'Pass', other: 'Unknown' } }));
  assert.throws(() => report({ ...row, id: 'TC-C-M01' }));
  assert.throws(() => rollup({ A: { results: [row] } }));
  assert.equal(rollup({ A: { results: [{ ...row, id: 'TC-B-M03' }] } }).candidates.length, 1);
});

test('fresh install evidence requires independent replay and a clean environment', () => {
  const run = extra => rollup({ A: { results: [{ ...row, id: 'TC-A-T01', ...extra }] } });
  assert.equal(run({}).candidates.length, 0);
  assert.equal(run({ independentTester: true, cleanInstall: true }).candidates.length, 1);
});

test('live reports retain real site results and cannot promote a local-only observation', () => {
  const entry = { ...row, build: 'unconfirmed (local)', executionCounts: { liveRuns: 0 },
    sites: { 'docket-jira-qa-2026': 'Pass', 'docket-jira-dev-2026': 'Pass' } };
  const live = () => rollup({ B: { cases: [entry] } });
  assert.equal(live().candidates.length, 0);
  assert.equal(live().missing.length, 10);
  entry.sites['docket-jira-dev-2026'] = 'Fail';
  assert.equal(live().counts.Fail, 1);
});
