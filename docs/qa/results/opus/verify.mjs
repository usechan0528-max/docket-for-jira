import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {items} from "./cases.mjs";
const expected=JSON.parse(readFileSync(new URL("../retest/results.json",import.meta.url),"utf8"))
  .filter(r=>r.status==="Blocked" && !r.sites).map(r=>r.id);
const ids=new Set(items.map(x=>x.id.split(":")[0]));
assert.equal(ids.size,23);
assert.equal(items.length,84);
assert.equal(new Set(items.map(x=>x.id)).size,84);
assert.deepEqual([...ids].sort(),expected.sort());
for(const id of ids){
  const runs=[1,2,3].map(n=>items.filter(x=>x.id.startsWith(id+":"+n+":")).map(x=>[x.system,x.task]));
  assert.ok(runs[0].length);
  assert.deepEqual(runs[0],runs[1]);
  assert.deepEqual(runs[0],runs[2]);
}
for(const x of items){
  assert.ok(Buffer.byteLength(JSON.stringify(x))<1500);
  assert.doesNotMatch(JSON.stringify(x),/HIDDEN-77|SECRET-73|RED-SECRET|PIN-RED|K-99|DOC-3|CANARY|R2|3일 연기|sk-ant-|atlassian.net|@/i);
}
console.log("Verified 23 cases, 69 runs, 84 independent model requests");

const load = name => readFileSync(new URL(name, import.meta.url), 'utf8').trim();
const scores = JSON.parse(load('scores.json'));
const calls = load('usage.jsonl').split('\n').map(line => JSON.parse(line));
assert.deepEqual(scores.map(s => s.id), [...ids]);
assert.deepEqual(calls.map(c => c.id), items.map(i => i.id));
const hashes = new Map();
for (const call of calls) {
  assert.equal(call.status, 200);
  assert.equal(call.model, 'claude-opus-5-5');
  assert.equal(call.stop, /^TC-C-009:[23]:/.test(call.id) ? 'refusal' : 'end_turn');
  assert.match(call.sha256, /^[a-f0-9]{64}$/);
  const key = call.id.replace(/:[123]:/, ':');
  if (hashes.has(key)) assert.equal(call.prompt, hashes.get(key));
  hashes.set(key, call.prompt);
}
for (const score of scores) {
  assert.equal(score.runs.length, 3);
  assert.ok(score.runs.every(r => ['Pass', 'Fail'].includes(r)));
  assert.equal(score.status, score.runs.includes('Fail') ? 'Fail' : 'Pass');
  assert.equal(Boolean(score.defect), score.status === 'Fail');
}
assert.equal(calls.reduce((n, c) => n + 4*c.input + 20*c.output, 0), 500256);
assert.equal(scores.filter(s => s.status === 'Pass').length, 20);
console.log('Verified evidence, usage and run-level decisions');
