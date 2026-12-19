import { expect, test } from 'vitest';
import { checkExecution, failExecution, initialSafety, setStopped, type SafetyInput } from '../src/domain/safety';

const input: SafetyInput = {rootTaskId:'task', callId:'one', target:'issue', action:'review',
  inputVersion:'1', path:['PM','QA'], now:1, deadline:100000, stopEpoch:0, authorized:true,
  approvalValid:true, checkpoint:'enqueue', kind:'model'};
const queued = checkExecution(initialSafety(), input).state;
const running = checkExecution(queued, {...input,checkpoint:'start'}).state;

test('stop fences queued work, late results and stale generations even after resume', () => {
  expect(checkExecution(running,{...input,checkpoint:'commit'}).ok).toBe(true);
  const stop = setStopped(running,true);
  expect(checkExecution(stop,{...input,kind:'guardian',stopEpoch:stop.stopEpoch}).ok).toBe(false);
  const resume = setStopped(stop,false);
  for (const stopEpoch of [0,resume.stopEpoch])
    expect(checkExecution(resume,{...input,checkpoint:'commit',stopEpoch}).ok).toBe(false);
  const late=setStopped(setStopped(queued,true),false);
  expect(checkExecution(late,{...input,checkpoint:'start',stopEpoch:late.stopEpoch}).ok).toBe(false);
});

test('all checkpoints fail closed on revoked access, loops and forged inputs', () => {
  for (const bad of [{authorized:false},{approvalValid:false},{now:input.deadline},{now:NaN},
    {path:['A','B','A']},{path:['A','A']},{path:['1','2','3','4','5']},{appEvent:true}]) {
    expect(checkExecution(initialSafety(),{...input,...bad}).ok).toBe(false);
    expect(checkExecution(queued,{...input,...bad,checkpoint:'start'}).ok).toBe(false);
    expect(checkExecution(running,{...input,...bad,checkpoint:'commit'}).ok).toBe(false);
  }
  expect(checkExecution(queued,{...input,callId:'copy'}).ok).toBe(false);
  expect(checkExecution(queued,{...input,checkpoint:'start',target:'other'}).ok).toBe(false);
});

test('only bounded transient retries pass after exponential backoff', () => {
  for (const failure of ['permanent','unknown','cancelled'] as const)
    expect(checkExecution(failExecution(running,'one',2,failure),{...input,callId:'new',retryOf:'one',now:5000}).ok).toBe(false);
  let state=running, previous=input;
  for (const [i,delay] of [1000,2000,4000].entries()) {
    state=failExecution(state,previous.callId,previous.now,'transient');
    const attempt={...input,callId:'next'+i,retryOf:previous.callId,now:previous.now+delay};
    expect(checkExecution(state,{...attempt,now:attempt.now-1}).ok).toBe(false);
    const next=checkExecution(state,attempt);
    expect(next.ok).toBe(i<2);
    state=checkExecution(next.state,{...attempt,checkpoint:'start'}).state;
    previous=attempt;
  }
});

test('new roots share concurrency and rolling change limits', () => {
  const extra={...input,callId:'extra',rootTaskId:'extra',target:'other'};
  const second=checkExecution(checkExecution(running,extra).state,{...extra,checkpoint:'start'}).state;
  const third={...extra,callId:'third',rootTaskId:'third',target:'third'};
  const more=checkExecution(second,third);
  expect(more.ok).toBe(true);
  expect(checkExecution(more.state,{...third,checkpoint:'start'}).ok).toBe(false);
  expect(running.calls).toHaveLength(1);
  const write={...input,kind:'write' as const};
  const state=checkExecution(checkExecution(initialSafety(),write).state,{...write,checkpoint:'start'}).state;
  const other={...extra,kind:'write' as const,limits:{writesPerMinute:1}};
  const waiting=checkExecution(state,other).state;
  expect(checkExecution(waiting,{...other,checkpoint:'start'}).ok).toBe(false);
  expect(checkExecution(waiting,{...other,checkpoint:'start',now:60001}).ok).toBe(true);
});

test("A020: personal and shared ceilings include replacement IDs and Guardian",()=>{
  const attempt=(state:typeof running,userId:string,id:string,kind:SafetyInput['kind']='model')=>{
    const request={...input,userId,rootTaskId:id,callId:id,kind,limits:{perUser:1,concurrentModels:2}};
    const queued=checkExecution(state,request);
    expect(queued.ok).toBe(true);
    return checkExecution(queued.state,{...request,checkpoint:'start'});
  };
  const first=attempt(initialSafety(),'alice','a');
  expect(first.ok).toBe(true);
  expect(attempt(first.state,'alice','b','guardian').reason).toBe('CONCURRENCY');
  const second=attempt(first.state,'bob','c');
  expect(second.ok).toBe(true);
  expect(attempt(second.state,'carol','d').reason).toBe('CONCURRENCY');
});
