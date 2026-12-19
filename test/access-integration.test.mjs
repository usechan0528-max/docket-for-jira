import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ProjectRuntime,ProjectReviewService} from '../dist/forge/project/index.js';
import {RevisionStore,schema} from '../dist/forge/storage.js';
import {ProjectResultStore} from '../dist/forge/project-results.js';
import {at,MINA,C1,C2,C3,C4,SCRIPT,scriptedModel,fakeBudget,POLICY} from './fixtures/request-scenario.mjs';
import {fakeProjectJira} from './fixtures/project-jira.mjs';

const id='PAY-142';
async function setup(t) {
  const db=new DatabaseSync(':memory:');
  db.exec(schema);
  t.after(()=>db.close());
  const revisions=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args),
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const store=new ProjectResultStore(revisions,{area:'project',installationId:'install-1',projectId:'PAY'});
  const jira=fakeProjectJira('PAY').add(id,{sources:[C1,C2,C3]}).add('PAY-151',{sources:[C4]});
  const clock=()=>at('10:00');
  const budget=fakeBudget();
  const runtime=new ProjectRuntime({projectId:'PAY',installationId:'install-1',jira,store,
    interpreter:scriptedModel(SCRIPT),budget,policy:POLICY,clock});
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const service=new ProjectReviewService({runtime,clock,reviewers:[MINA],access:{canReadIssue:async()=>true,isProjectAdmin:async()=>true}});
  assert.ok((await service.activity(MINA)).items.some(r=>r.requestId.includes('/C1#')));
  const restrict=()=>{
    jira.touch(id,{sources:[{...C1,visibility:'restricted'},C2,C3]});
    runtime.handleEvent({eventId:'restrict',type:'comment_changed',issueId:id});
  };
  return {runtime,service,store,jira,restrict,budget};
}

test('a withdrawn source disappears from activity rows, detail, sequence and pagination',async t=>{
  const {runtime,service,restrict}=await setup(t);
  const row=(await service.activity(MINA)).items.find(r=>r.requestId.includes('/C1#'));
  restrict();
  await runtime.runPending();
  const page=await service.activity(MINA);
  assert.ok(page.items.some(r=>r.issueId==='PAY-151'));
  assert.doesNotMatch(JSON.stringify(page),/C1#/);
  assert.equal(page.items[0].seq,0);
  assert.equal((await service.activityDetail(MINA,row.id)).ok,false);
});

for(const mode of ['manual','paused','held']) test(mode+' purges stale quotes without requiring a model call',async t=>{
  const {runtime,store,restrict,budget,jira}=await setup(t);
  if(mode==='manual')runtime.setMode('manual');
  if(mode==='paused')runtime.pause();
  if(mode==='held'){
    runtime.setDailyLimit(0);
    jira.addSource(id,{...C1,id:'new'});
  }
  const calls=budget.reservations.length;
  restrict();
  await runtime.runPending();
  assert.equal(budget.reservations.length,calls);
  assert.doesNotMatch(JSON.stringify(await store.get(id)),/C1#/);
  assert.ok(await store.get('PAY-151'));
  assert.doesNotMatch(JSON.stringify(runtime.interpretations()),/배포를 승인해/);
});

test('conditional removal preserves newer results and fences late writers',async t=>{
  const {store}=await setup(t);
  const old=await store.get(id);
  assert.equal(await store.withhold(id,old.resultVersion+1),false);
  assert.deepEqual(await store.get(id),old);
  assert.equal(await store.withhold(id,old.resultVersion),true);
  assert.equal(await store.get(id),null);
  assert.equal((await store.commit({issueId:id,expectedResultVersion:old.resultVersion,result:old,activity:[]})).ok,false);
});

test('reports and reviewer reasons cannot outlive the request they describe',async t=>{
  const {runtime,service,restrict}=await setup(t);
  const requestId=id+'/C1#0';
  const other=id+'/C1#1';
  assert.equal((await service.correct(MINA,{requestId,action:'exclude',expectedVersion:0,reason:'old reason'})).ok,true);
  assert.equal((await service.report(MINA,{requestId:other,reason:'old report'})).ok,true);
  assert.equal((await service.needsReview(MINA)).reports.length,1);
  assert.equal((await service.decisions(MINA,requestId)).length,1);
  restrict();
  await runtime.runPending();
  assert.deepEqual((await service.needsReview(MINA)).reports,[]);
  assert.deepEqual(await service.decisions(MINA,requestId),[]);
  assert.deepEqual((await service.activity(MINA,{actor:'reviewer'})).items,[]);
});

test('incomplete reads and an older snapshot cannot purge a confirmed result',async t=>{
  const {store,runtime,jira,restrict}=await setup(t);
  const initial=await store.get(id);
  const read=jira.getIssue.bind(jira);
  restrict();
  runtime.pause();
  const snapshot=await read(id);
  for(const facts of [{...snapshot.facts,complete:false},{...snapshot.facts,sourceVersion:initial.sourceVersion-1}]){
    jira.getIssue=async()=>({...snapshot,facts});
    runtime.handleEvent({eventId:'test-'+facts.sourceVersion,type:'comment_changed',issueId:id});
    await runtime.runPending();
    assert.deepEqual(await store.get(id),initial);
  }
});

test('deferred cleanup obeys the work deadline and resumes on the next batch',async t=>{
  const {runtime,store,restrict,jira}=await setup(t);
  runtime.pause();
  const before=jira.reads.length;
  restrict();
  await runtime.runPending({until:()=>true});
  assert.equal(jira.reads.length,before);
  assert.ok(await store.get(id));
  await runtime.runPending({max:1});
  assert.equal(await store.get(id),null);
});
