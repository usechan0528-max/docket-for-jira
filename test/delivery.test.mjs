import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const plan = JSON.parse(read('phases/index.json'));
const phases = plan.phases.map(({dir}) => {
  const path = 'phases/' + dir;
  const index = JSON.parse(read(path + '/index.json'));
  return {dir, path, index};
});

test('active briefs, ordered phase indexes and delivery acceptance rows agree', () => {
  const delivery = read('docs/DELIVERY.md');
  const rows = delivery.split('\n').filter(line => line.startsWith('| [') && line.includes('/step'));
  const expected = [];
  for (const {dir, path, index} of phases) {
    assert.equal(index.phase, dir);
    assert.equal(readdirSync(path).filter(file => /^step\d+\.md$/.test(file)).length, index.steps.length);
    index.steps.forEach(({step, name, requirements}, i) => {
      assert.equal(step, i);
      const file = path + '/step' + step + '.md';
      const brief = read(file);
      const ids = requirements.join(', ');
      assert.equal(brief.split('\n')[0], '# ' + name + ' · ' + ids);
      assert.ok(brief.includes('docs/SPEC.md') && brief.includes('npm run check'), file);
      for (const [doc] of brief.matchAll(/docs\/[\w-]+\.md/g)) assert.ok(existsSync(doc), doc);
      const acceptance = brief.split('## 인수 기준\n')[1].split('\n')[0];
      assert.ok(acceptance.trim(), file);
      expected.push('| [' + dir + ' / ' + name + '](../' + file + ') | ' + ids + ' | ' + acceptance + ' |');
    });
  }
  assert.deepEqual(rows, expected);
  assert.ok(delivery.includes(phases.length + '개 단계의 세부 작업 ' + rows.length + '개'));
});

test('shared contracts, first integration and release gates run in dependency order', () => {
  const names = phases.flatMap(({index}) => index.steps.map(s => s.name));
  assert.ok(!names.includes('rovo'));
  assert.doesNotMatch(read('docs/submission/DEVPOST_SUBMISSION.md'), /rovo|best agents/i);
  assert.equal(new Set(names).size, names.length);
  for (const sequence of [
    ['storage-contracts', 'usage-budget', 'shared-analysis', 'run-engine', 'release-team', 'first-integration', 'guardian'],
    ['agent-team-library', 'deployments', 'playground', 'private-tasks', 'my-work', 'delegation', 'meetings'],
    ['action-policy', 'approval-inbox', 'jira-actions', 'jira-conversion'],
    ['skills', 'skill-runtime', 'knowledge', 'memory', 'work-insights', 'work-coach', 'workspace-overview'],
    ['workspace-overview', 'ui-verification', 'full-regression', 'submission']
  ]) {
    let last = -1;
    for (const name of sequence) {
      const current = names.indexOf(name);
      assert.ok(current > last, name);
      last = current;
    }
  }
});

test('parallel tracks assign every step once and keep release handoffs serial', () => {
  const tracks = read('docs/TRACKS.md');
  const counts = {A: 0, B: 0, C: 0};
  for (const {dir, index} of phases) {
    const owners = index.steps.map(step => step.track);
    if (dir === '07-release') assert.deepEqual(owners, ['C', 'A', 'C']);
    else assert.equal(new Set(owners).size, 1, dir);
    for (const {track, step, name} of index.steps) {
      assert.ok(Object.hasOwn(counts, track), name);
      counts[track]++;
      const link = '[' + name + '](../phases/' + dir + '/step' + step + '.md)';
      assert.equal(tracks.split(link).length, 2, name);
      assert.ok(tracks.split('## Track ' + track + ' ')[1].split('\n## ')[0].includes(link), name);
    }
  }
  assert.deepEqual(counts, {A: 14, B: 13, C: 13});
});

test('candidate acceptance precedes production of reviewer assets', () => {
  const checklist = read('docs/submission/RELEASE_CHECKLIST.md');
  const [candidate, assets] = checklist.split('## 4. Reviewer assets and external submission');
  assert.ok(assets);
  for (const item of ['M01–M10', 'T01–T08', 'P01–P19', 'A01–A37', 'candidate SHA']) {
    assert.ok(candidate.includes(item), item);
  }
  assert.doesNotMatch(candidate, /^- \[ \].*(?:YouTube|reviewer installation link)/im);
  for (const item of ['YouTube', 'reviewer installation link', 'Explicit User Approval Gate']) {
    assert.ok(assets.includes(item), item);
  }
});
