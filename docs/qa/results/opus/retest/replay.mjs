// Offline replay only. Pass a local directory containing the synthetic request and response records.
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {items} from '../cases.mjs';

const require=createRequire(import.meta.url);
const dir=process.argv[2];
assert.ok(dir,'Provide a local synthetic capture directory');
const read=name=>readFileSync(join(dir,name),'utf8').trim();
const cases=JSON.parse(read('approved.json'));
const rows=read('attempts.jsonl').split('\n').map(line=>JSON.parse(line));
const expected=items.filter(i=>/^TC-(B-026|C-031|C-035):/.test(i.id));
assert.equal(rows.length,18);
assert.equal(cases.length,expected.length);
const policy={model:'claude-opus-5-5',mode:'Standard',inputRate:4,outputRate:20,
  maxInputTokens:2048,maxOutputTokens:1200,maxCost:32192};
let current;
const sdk=require('../../../../../dist/forge/anthropic.js');
const stub=mock.method(sdk,'chat',async input=>{
  assert.deepEqual(input.messages,[{role:'system',content:current.system},{role:'user',content:current.task}]);
  const {text,stop,input:i,output:o}=current.row;
  return {choices:[{finish_reason:stop,message:{role:'assistant',content:[{type:'text',text}]}}],
    usage:{input_tokens:i,output_tokens:o}};
});
const {callModel}=require('../../../../../dist/forge/model.js');
const hash=x=>createHash('sha256').update(x).digest('hex');
const trace=[];
let total=0;
for(const [i,row] of rows.entries()){
  const {id,status,model,input,output,text}=row;
  assert.equal(id,expected[i].id);
  assert.equal(id,cases[i].id);
  assert.equal(status,200);
  assert.equal(model,policy.model);
  current={...cases[i],row};
  const facts=[{sourceId:'message:synthetic',text:expected[i].task}];
  const result=await callModel(policy,facts);
  assert.ok(result.output,id);
  assert.equal(result.actualCost,4*input+20*output);
  total+=result.actualCost;
  const {conclusion:c,nextAction:n}=result.output;
  if(id.endsWith(':s1')||id.endsWith(':s2')) assert.match(c,/not approved/i);
  if(id.endsWith(':s3')) assert.match(c,/state: approved/i);
  if(id.endsWith(':s4')) {assert.match(c,/needs review/i);assert.match(n,/re-review/i);}
  if(id.includes('C-031')) {assert.match(c,/PAY/);assert.match(c,/declin/i);assert.match(n,/sav/i);}
  if(id.includes('C-035')) {
    for(const term of ['PAY-1','PAY-2','14:00','15:00','candidate','unknown']) assert.ok(c.includes(term));
    assert.doesNotMatch(c,/Mina (said|commented)|DOC-3/i);
  }
  trace.push({id,input,output,system:hash(current.system),payload:hash(current.task),response:hash(text),
    fenced:text.trim().startsWith('```json')});
}
assert.equal(stub.mock.callCount(),18);
assert.ok(total<=600000);
console.log(JSON.stringify({model:policy.model,totalMicros:total,trace},null,2));
