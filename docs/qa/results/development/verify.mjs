import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {catalog} from '../../../../scripts/qa.mjs';

const read = name => JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
const old = read('../p0/results.json');
const {results,development,revision} = read('results.json');
const {runs,model,unknown,usdMicros} = read('../p0/model.json');
assert.equal(model,'claude-opus-5-5');
assert.equal(unknown,1);
assert.equal(runs.reduce((n,x)=>n+x.i*4+x.o*20,0),usdMicros);
assert(usdMicros+40000<=5000000);
assert.equal(new Set(runs.map(x=>[x.id,x.version,x.round].join('/'))).size,runs.length);
const hash = text => createHash('sha256').update(text).digest('hex');
assert.equal(runs.length,80);
for (const sample of runs) {
  const fixture=read('../p0/inputs-v'+sample.version+'.json');
  assert.equal(sample.system,hash(fixture.system));
  assert.equal(sample.prompt,hash(fixture.prompts[sample.id]));
  assert.match(sample.response,/^[0-9a-f]{64}$/);
  assert(Number.isInteger(sample.i)&&sample.i>0&&Number.isInteger(sample.o)&&sample.o>0&&sample.o<=1200);
}
const cases=catalog();
assert.equal(cases.length,180);
assert.equal(results.filter(r=>r.previous==='Blocked'&&r.status==='Pass').length,7);
assert.equal(cases.filter(c=>c.priority==='P0'&&results.find(r=>r.id===c.id).status==='Blocked').length,11);
assert.deepEqual(results.map(r=>r.id).sort(),cases.map(c=>c.id).sort());
for(const c of cases){
  const r=results.find(x=>x.id===c.id);
  assert.equal(r.previous,old.results.find(x=>x.id===c.id).status,c.id);
  assert(['Pass','Fail','Blocked'].includes(r.status));
  assert(r.evidence && r.actual && r.role);
  if(r.status==='Fail')assert(r.defect);
  if(c.mode==='로컬')assert.equal(r.build,revision);
  if(c.mode==='실사이트'){
    const previous = old.results.find(x=>x.id===c.id);
    if(['TC-C-M01','TC-C-T02'].includes(r.id)){
      assert.equal(r.build, previous.build);
      assert.equal(r.actual, previous.actual);
    } else {
      assert.ok(['3.17.0','3.18.0',development].includes(r.build));
      assert.ok(r.evidence.includes(r.id));
    }
    assert.equal(r.sites.length,2);
    if(r.status==='Pass')assert.deepEqual(r.sites,['Pass','Pass']);
  }
  if(c.mode==='모델 평가'){
    const samples=runs.filter(x=>x.id===r.id.slice(3)&&x.version===r.version);
    assert.deepEqual(samples.map(x=>x.verdict),r.rounds);
    if(r.status==='Pass'){
      assert.deepEqual(samples.map(x=>x.round),[1,2,3]);
      assert.deepEqual(r.rounds,['Pass','Pass','Pass']);
    }
  }
}
for(const key of ['A','B','C','P0','P1','all']){
  const rows=results.filter(x=>key==='all'||x.id[3]===key||cases.find(c=>c.id===x.id).priority===key);
  console.log(key,rows.length,...['Pass','Fail','Blocked'].map(s=>rows.filter(x=>x.status===s).length));
}
