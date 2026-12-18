import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalog} from '../../../../scripts/qa.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const baseline=['A','B','C','legacy','live'].flatMap(name=>read('../'+name));
const results=read('results');
const cases=catalog();
assert.equal(cases.length,180);
assert.deepEqual(results.map(r=>r.id).sort(),cases.map(c=>c.id).sort());
assert.equal(new Set(results.map(r=>r.id)).size,180);
for(const c of cases){
  const row=results.find(r=>r.id===c.id);
  const before=baseline.find(r=>r.id===c.id);
  assert.equal(row.previous,before.status,c.id);
  assert.equal(row.defect,before.defect,c.id);
  for(const key of ['role','actual','build','evidence'])assert(row[key]?.trim(),c.id+' '+key);
  assert.equal(row.status,c.mode==='모델 평가' || (c.mode==='실사이트' &&
    !['TC-A-033','TC-B-021','TC-C-042','TC-C-043'].includes(c.id))?'Blocked':'Pass',c.id);
  if(c.mode==='실사이트')assert.deepEqual(row.sites,[row.status,row.status],c.id);
  if(row.previous==='Fail')assert(row.defect && row.evidence!==before.evidence,c.id);
}
for(const [track,pass,blocked] of [['A',38,11],['B',60,19],['C',39,13]]){
  const rows=results.filter(r=>r.id[3]===track);
  assert.equal(rows.filter(r=>r.status==='Pass').length,pass);
  assert.equal(rows.filter(r=>r.status==='Blocked').length,blocked);
}
console.log('Verified all 180 Round 4 retest records and their baseline links.');
