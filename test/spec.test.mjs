import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = name => readFileSync('docs/' + name + '.md', 'utf8');

test('the specification maps each product requirement once and links to local contracts', () => {
  const spec = read('SPEC');
  assert.deepEqual([...spec.matchAll(/^\| (P\d\d) \|/gm)].map(m => m[1]),
    Array.from({ length: 19 }, (_, i) => 'P' + String(i + 1).padStart(2, '0')));
  for (const name of ['SPEC','AGENT_ENGINE','DATA_MODEL','API_SPEC','PERMISSIONS','DESIGN_SYSTEM','STUDIO','WORKSPACE','KNOWLEDGE_MEMORY','FUNCTIONAL_SPEC',
    'PRD','MVP_PRD','ACCEPTANCE','CODEGEIST','DELIVERY','ARCHITECTURE','ADR','TEAM_AGENT','UI_GUIDE','WIREFRAMES']) {
    if (name !== 'SPEC') assert.ok(spec.includes('(' + name + '.md)'), name);
    for (const [,path] of read(name).matchAll(/\]\(([^):#]+\.(?:md|json|html))\)/g))
      assert.ok(existsSync('docs/' + path), path);
  }
});

test('the studio provides nine team presets and 57 distinct base skills', () => {
  const studio = read('STUDIO');
  assert.equal([...studio.matchAll(/^\| TEAM-\d\d \|/gm)].length, 9);
  const skills = [...studio.matchAll(/^\| S\d\d \| [^|]+ \| ([^|]+) \|$/gm)].flatMap(m => m[1].split(', '));
  assert.equal(skills.length, 57);
  assert.equal(new Set(skills).size, 57);
});
