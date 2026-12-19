import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {items} from '../cases.mjs';
import {summaryInstructions} from '../../../../../dist/domain/summary-instructions.js';
const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const hash=text=>createHash('sha256').update(text).digest('hex');
const before=read('../../integration/results.json').results;
const prior=read('../scores.json');
const {trace,totalMicros,model}=read('usage.json');
const results=read('results.json');
const failed=prior.filter(r=>r.status==='Fail').map(r=>r.id);
const live=before.filter(r=>r.status==='Blocked'&&r.sites).map(r=>r.id);
assert.equal(live.length,20);
assert.equal(failed.length,3);
assert.equal(trace.length,18);
assert.equal(model,'claude-opus-5-5');
assert.equal(trace.reduce((total,row)=>total+4*row.input+20*row.output,0),totalMicros);
assert.ok(totalMicros<=600000 && trace.length+84<=120);
assert.deepEqual(trace.map(r=>r.id),items.filter(x=>failed.includes(x.id.split(':')[0])).map(i=>i.id));
for(const r of trace){
  const item=items.find(x=>x.id===r.id);
  assert.equal(r.system,hash(summaryInstructions));
  assert.equal(r.payload,hash(JSON.stringify([{sourceId:'message:synthetic',text:item.task}])));
  assert.match(r.response,/^[a-f0-9]{64}$/);
}
assert.deepEqual(results.map(x=>x.id).sort(),[...live,...failed].sort());
for(const r of results){
  assert.ok(r.actual&&r.build&&r.evidence);
  if(failed.includes(r.id))assert.deepEqual(r.rounds,['Pass','Pass','Pass']);
  else assert.deepEqual(r.sites,[r.status,r.status]);
}
assert.equal(results.filter(x=>x.status==='Blocked').length,17);
console.log('Checked 18 captures, 3 repaired cases and 20 two-site outcomes');
