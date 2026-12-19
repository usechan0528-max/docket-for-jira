import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from "node:fs";
import {catalog, validate, select, commands, markdown} from '../scripts/qa.mjs';

test('every PRD covers four test classes and every required scenario has a concrete case',()=>{
  const cases=catalog();
  validate(cases);
  for(let p=1;p<=19;p++) {
    const group=cases.filter(c=>c.prd==='P'+String(p).padStart(2,'0'));
    assert.deepEqual(new Set(group.map(c=>c.type)),new Set(['정상','예외','경계값','AI 품질']));
  }
  for(const [tag,n] of [['A',37],['M',10],['T',8]]) for(let i=1;i<=n;i++){
    const id=tag+String(i).padStart(2,'0');
    assert.ok(cases.some(c=>c.id.endsWith('-'+id)),id);
  }
});
test('invalid evidence links and duplicate IDs are rejected',()=>{
  const c=catalog()[0];
  assert.throws(()=>validate([c,c]),/duplicate/);
  for(const file of ['test/missing.test.ts','../package.json','test/../../x.mjs'])
    assert.throws(()=>validate([{...c,automation:[file]}]),/automation/);
});
test('run plans support case and track selection, never silently launch the entire suite',()=>{
  const all=catalog();
  for(const track of ['A','B','C']){
    const rows=select(all,track);
    assert.equal(markdown(all,track),readFileSync('docs/qa/Track-'+track+'.md','utf8').replaceAll('\r\n','\n'));
    assert.ok(rows.length>0 && rows.every(r=>r.id.startsWith('TC-'+track+'-')));
    const files=commands(rows).flat().filter(s=>s.startsWith('test/'));
    assert.deepEqual(files.sort(),[...new Set(rows.flatMap(r=>r.automation))].sort());
    assert.deepEqual(select(all,rows[0].id),[rows[0]]);
  }
  assert.throws(()=>select(all,'ZZZ'),/unknown/);
});
