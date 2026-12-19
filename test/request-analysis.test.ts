import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { RequestAnalysis, type RequestGrant } from '../src/forge/request-analysis';
import { RevisionStore } from '../src/forge/storage';
import { initialLedger, type Ledger } from '../src/domain/runs';
import { setStopped } from '../src/domain/safety';
import type {Interpreter,InterpretationInput,SourceRecord} from '../src/domain/requests';

function comment(id:string,authorId:string,text:string):SourceRecord {
  return {id,authorId,issueId:'PAY-142',revision:'1',kind:'comment',visibility:'public',
    createdAt:'2026-12-17T00:0'+id[1]+':00Z',mentions:['jin'],references:[],blocks:[{kind:'text',text}]};
}
const C1=comment('C1','mina','@Jin 배포를 승인해 주세요.');
const C2=comment('C2','alex','QA passed.');
const C3=comment('C3','jin','I will check.');
const C5=comment('C5','jin','배포를 승인합니다.');
const C6=comment('C6','jin','Private comment.');
function scriptedModel():Interpreter & {calls:InterpretationInput[]} {
  const calls:InterpretationInput[]=[];
  return {role:'analyst',modelVersion:'fake',calls,async interpret(input){
    calls.push(input);
    return {candidates:[{sourceId:'C1',revision:'1',unit:0,quote:'배포를 승인해 주세요',
      kind:'approval',assignment:'single',responderIds:['jin'],deliverable:'Release approval'}],
      claims:[{sourceId:'C5',revision:'1',quote:'배포를 승인합니다',request:{sourceId:'C1',unit:0},
        relation:'fulfillment',outcome:'approved'}]};
  }};
}

const scope={installationId:'install-1',area:'execution'} as const;
const task={rootTaskId:'r',runId:'run',callId:'call',deadline:100000,stopEpoch:0};
function scenario(){
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE docket_state(record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)');
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const grant:RequestGrant={
    facts:{installationId:'install-1',projectId:'PAY',issueId:'PAY-142',issueKey:'PAY-142',
      sources:[C1,C2,C3,C5],complete:true,status:{name:'Done',category:'done'}},policy:{version:'v1'},actorId:'member',
    teamId:'t',visibilityKey:'g1',accessVersion:1,now:1,authorized:true,approvalValid:true,maxCost:10,
    limits:[{scope:'installation',cost:100,period:'day'},{scope:'root:r',calls:12,period:'lifetime'}]
  };
  const model=scriptedModel();
  const read=async()=>(await store.read<Ledger>(scope,'ledger'))?.value;
  const service=new RequestAnalysis(store,async()=>grant,model,()=>4);
  return {store,grant,model,read,service};
}

test('Track B request path reserves before interpretation and reuses only the same authorized scope',async()=>{
  const {grant,model,read,service}=scenario();
  const interpret=model.interpret;
  let during;
  model.interpret=async(input:InterpretationInput)=>{during=await read();return interpret(input);};
  const first=await service.analyze(task);
  expect(during).toMatchObject({budget:{calls:[{maxCost:10,status:'reserved'}]}});
  expect(first.assessment.requests.find(r=>r.kind==='approval')?.outcome).toBe('approved');
  expect((await read())?.budget.calls).toMatchObject([{status:'settled',actualCost:4}]);
  expect(JSON.stringify(await read())).not.toContain('배포를');
  grant.facts.sources=[...grant.facts.sources,{...C6,visibility:'restricted'}];
  expect((await service.analyze({...task,callId:'cached'})).reused).toBe(true);
  expect(model.calls).toHaveLength(1);
  grant.visibilityKey='g2';
  expect((await service.analyze({...task,callId:'different'})).reused).toBe(false);
  expect(model.calls).toHaveLength(2);
  grant.authorized=false;
  await expect(service.analyze({...task,callId:'no-access'})).rejects.toThrow('NOT_AVAILABLE');
});

test('rule changes recompute assessments but changed instructions require a new reservation',async()=>{
  const {grant,model,service}=scenario();
  grant.policy={version:'v1',instructionsVersion:'i1'};
  await service.analyze(task);
  grant.policy={version:'v2',instructionsVersion:'i1'};
  const next=await service.analyze({...task,callId:'rules'});
  expect(next.reused).toBe(true);
  expect(next.assessment.policyVersion).toBe('v2');
  grant.policy={version:'v3',instructionsVersion:'i2'};
  expect((await service.analyze({...task,callId:'instructions'})).reused).toBe(false);
  expect(model.calls).toHaveLength(2);
});

test('instruction text drift invalidates the cache even if its version is unchanged',async()=>{
  const {grant,model,service}=scenario();
  await service.analyze(task);
  grant.policy={...grant.policy,instructionsText:'Check evidence changes'};
  expect((await service.analyze({...task,callId:'drift'})).reused).toBe(false);
  expect(model.calls).toHaveLength(2);
});

test('no interpretation or debit for empty input, incomplete pages or exhausted shared budgets',async()=>{
  const {grant,model,read,service}=scenario();
  const sources=grant.facts.sources;
  grant.facts.sources=[];
  expect((await service.analyze(task)).usage.calls).toBe(0);
  grant.facts.sources=sources;
  grant.facts.complete=false;
  expect((await service.analyze(task)).assessment.heldReason).toBe('incomplete_collection');
  grant.facts.complete=true;
  grant.limits[0]!.cost=5;
  expect((await service.analyze(task)).assessment.heldReason).toBe('budget_unavailable');
  expect(await read()).toBeUndefined();
  expect(model.calls).toHaveLength(0);
});

test('lost model response holds the reservation even when the synchronous budget port releases it',async()=>{
  const {service,model,read}=scenario();
  model.interpret=()=>new Promise(()=>{});
  const held=await service.analyze({...task,timeoutMs:5});
  expect(held.assessment.heldReason).toBe('model_error');
  expect(await read()).toMatchObject({budget:{calls:[{status:'unknown',maxCost:10}]},jobs:[{phase:'failed'}]});
});

test('invalid citations are charged but cannot enter cache or produce a completed job',async()=>{
  const {grant,read,service}=scenario();
  grant.facts.sources=[{...C1,blocks:[{kind:'text',text:'different request'}]}];
  expect((await service.analyze(task)).assessment.heldReason).toBe('invalid_interpretation');
  expect(await read()).toMatchObject({jobs:[{phase:'failed'}],budget:{calls:[{actualCost:4}]}});
});

test('late revocation, changed sources and emergency stop suppress publication while preserving accounting',async()=>{
  for (const mode of ['revoke','edit','stop']){
    const {grant,read,service,store,model}=scenario();
    const real=model.interpret;
    model.interpret=async(input:InterpretationInput)=>{
      if(mode==='revoke') grant.authorized=false;
      else if(mode==='edit') grant.facts.sources=[C1,C2,C3];
      else await store.transition(scope,'ledger',initialLedger(),s=>({
        state:{...s,safety:setStopped(s.safety,true)},result:true
      }));
      return real(input);
    };
    await expect(service.analyze(task)).rejects.toThrow('NOT_AVAILABLE');
    expect(await read()).toMatchObject({jobs:[{phase:'failed'}],budget:{calls:[{actualCost:4}]}});
  }
});

test('A020: shared request analysis binds the authenticated actor to the SQL reservation',async()=>{
  const {grant,read,service}=scenario();
  grant.safetyLimits={perUser:1};
  await service.analyze(task);
  expect((await read())?.safety.calls).toMatchObject([{userId:grant.actorId,perUser:1,status:'done'}]);
});
