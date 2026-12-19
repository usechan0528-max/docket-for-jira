import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog } from '../../../../scripts/qa.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const cases=catalog();
const prior=JSON.parse(read('../retest/results.json'));
const {revision,development,results}=JSON.parse(read('results.json'));
assert.match(revision,/^[0-9a-f]{7,40}$/);
assert.match(development,/^3\.\d+\.\d+$/);
assert.equal(cases.length,180);
assert.deepEqual(results.map(r=>r.id).sort(),cases.map(c=>c.id).sort());
const legacy=read('legacy.txt').split('\n');
for(const c of cases){
  const r=results.find(row=>row.id===c.id);
  assert.equal(r.previous,prior.find(p=>p.id===c.id).status,r.id);
  for(const k of ['role','actual','evidence','build'])assert(r[k]?.trim(),r.id+' '+k);
  assert(['Pass','Fail','Blocked'].includes(r.status),r.id);
  if(r.status==='Fail')assert(r.defect,r.id);
  if(c.mode==='실사이트'){
    assert.equal(r.build,development);
    assert.equal(r.sites.length,2);
    if(r.status==='Pass')assert.deepEqual(r.sites,['Pass','Pass']);
  }else assert.equal(r.build,revision);
  if(c.mode==='모델 평가')assert.equal(r.status,'Blocked',r.id);
  if(c.mode==='로컬')assert.notEqual(r.status,'Blocked',r.id);
  if(/-A[0-9]{2}$/.test(r.id)){
    const checks=r.evidence.match(/ok [0-9]+/g);
    assert(checks?.length,r.id);
    for(const check of checks)assert(legacy.some(line=>line.startsWith(check+' - ') &&
      (line.includes(r.id.slice(-3)) || r.id.endsWith('A08') && line.includes('retry'))),r.id);
  }
}
for(const t of ['A','B','C','all']){
  const subset=results.filter(r=>t==='all'||r.id[3]===t);
  console.log(t,subset.length,...['Pass','Fail','Blocked'].map(k=>subset.filter(r=>r.status===k).length));
}
