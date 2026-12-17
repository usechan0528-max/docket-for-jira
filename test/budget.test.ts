import { expect, test } from 'vitest';
import { initialBudget, reserveCall, settleCall, quoteCost, usageFor, type BudgetLimit } from '../src/domain/budget';

const global: BudgetLimit={scope:'installation',period:'day',cost:100};
const root: BudgetLimit={scope:'root:r',period:'lifetime',calls:4};
const req={rootTaskId:'r',callId:'first',now:0,maxCost:100,limits:[global,root]};
const empty=initialBudget();

test('one shared balance cannot be reserved twice or released by an unknown response',()=>{
  const first=reserveCall(empty,req);
  expect(first.ok).toBe(true);
  const unknown=settleCall(first.state,'first',null);
  expect(reserveCall(unknown.state,{...req,callId:'second'}).ok).toBe(false);
  const resolved=settleCall(unknown.state,'first',30);
  expect(resolved.ok).toBe(true);
  expect(settleCall(resolved.state,'first',30).state).toEqual(resolved.state);
  expect(settleCall(resolved.state,'first',0).ok).toBe(false);
  expect(reserveCall(resolved.state,{...req,callId:'second',maxCost:70}).ok).toBe(true);
  expect(usageFor(empty,global,0).calls).toBe(0);
});

test('calendar windows reset but lifetime and Guardian sublimits remain independent',()=>{
  const guardian: BudgetLimit={scope:'guardian',period:'lifetime',calls:1};
  expect(reserveCall(empty,{...req,guardian:true}).ok).toBe(false);
  const first=reserveCall(empty,{...req,guardian:true,limits:[...req.limits,guardian]});
  expect(first.ok).toBe(true);
  expect(usageFor(first.state,global,0).reserved).toBe(100);
  const next={...req,callId:'second',now:86400000,limits:[...req.limits,guardian]};
  expect(reserveCall(first.state,{...next,guardian:true}).ok).toBe(false);
  expect(reserveCall(first.state,{...next,limits:req.limits}).ok).toBe(true);
  expect(usageFor(first.state,root,next.now).calls).toBe(1);
});

test('upper bounds, thresholds and missing prices are enforced before calls',()=>{
  expect(quoteCost(500,500,1,2)).toBe(1500);
  expect(quoteCost(500,500,null,2)).toBe(null);
  for(const maxCost of [null,-1,NaN,101])
    expect(reserveCall(empty,{...req,maxCost}).ok).toBe(false);
  for(const cost of [70,90,100]){
    const first=reserveCall(empty,{...req,maxCost:cost});
    expect(first.threshold).toBe(cost);
    expect(reserveCall(first.state,{...req,callId:'second',maxCost:1,lowPriority:true}).ok).toBe(cost===70);
  }
});
