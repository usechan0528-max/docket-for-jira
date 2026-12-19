import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

test('partial site evidence is retained but never promoted, and any failure wins', () => {
  const partial = { ...row, status: 'Partial', sites: { QA: 'Partial', Dev: 'Pass' } };
  const r = report(partial);
  assert.equal(r.results.find(x => x.id === row.id).reported, 'Partial');
  assert.equal(r.results.find(x => x.id === row.id).status, 'Blocked');
  assert.equal(r.candidates.length, 0);
  assert.equal(report({ ...partial, sites: { QA: 'Partial', Dev: 'Fail' } }).counts.Fail, 1);
});

test('only fresh install cases may include a clean site and a blocked clean install cannot pass', () => {
  const sites = { QA: 'Pass', Dev: 'Pass', Clean: 'Blocked' };
  assert.throws(() => report({ ...row, sites }));
  const check = rollup({ A: { results: [{ ...row, id: 'TC-A-T01', cleanInstall:true, independentTester:true, sites }] } });
  assert.equal(check.candidates.length, 0);
});

test('the integrated B report preserves site evidence and requires a separate review', () => {
  const B=JSON.parse(readFileSync(new URL('../docs/qa/results/round-5-live-b/results.json',import.meta.url),'utf8'));
  const r=rollup({B});
  assert.deepEqual(r.candidates.sort(),['TC-B-M05','TC-B-M07','TC-B-T04']);
  assert.deepEqual(r.approved,[]);
  assert.equal(r.counts.Pass,169);
  const candidate=B.results.find(item=>item.id==='TC-B-M05');
  const digest=r.results.find(item=>item.id===candidate.id).digest;
  B.revision='d'.repeat(40);
  assert.throws(()=>rollup({B},{[candidate.id]:digest}));
  delete candidate.observations.Dev.evidence;
  assert.ok(!rollup({B}).candidates.includes(candidate.id));
});

test('both final reports cover all assignments without merging two different deployed revisions', () => {
  const load = owner => JSON.parse(readFileSync(new URL(
    '../docs/qa/results/round-5-live-' + owner + '/results.json', import.meta.url), 'utf8'));
  const r = rollup({ A: load('a'), B: load('b') });
  assert.deepEqual(r.missing, []);
  const mixed = r.results.find(x => x.id === 'TC-A-M02');
  assert.equal(mixed.status, 'Blocked');
  assert.ok(mixed.missing.includes('revision'));
  assert.ok(!mixed.missing.includes('evidence'));
  assert.equal(r.results.find(x => x.id === 'TC-C-M06').status, 'Blocked');
  assert.equal(r.results.find(x => x.id === 'TC-B-T07').status, 'Blocked');
});
