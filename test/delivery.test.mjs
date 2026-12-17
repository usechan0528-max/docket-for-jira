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
  assert.equal(new Set(names).size, names.length);
  for (const sequence of [
    ['storage-contracts', 'usage-budget', 'shared-analysis', 'run-engine', 'release-team', 'first-integration', 'guardian'],
    ['agent-team-library', 'deployments', 'playground', 'private-tasks', 'my-work', 'delegation', 'meetings'],
    ['action-policy', 'approval-inbox', 'jira-actions', 'jira-conversion'],
    ['skills', 'skill-runtime', 'knowledge', 'memory', 'work-insights', 'work-coach', 'workspace-overview'],
    ['workspace-overview', 'ui-verification', 'full-regression', 'rovo', 'submission']
  ]) {
    let last = -1;
    for (const name of sequence) {
      const current = names.indexOf(name);
      assert.ok(current > last, name);
      last = current;
    }
  }
});
