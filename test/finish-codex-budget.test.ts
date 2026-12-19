import {checkExecution,initialSafety} from "../src/domain/safety";
import {test,expect} from "vitest";
import {initialBudget,reserveCall} from "../src/domain/budget";
import {selectModel} from "../src/forge/model";

test("a child cannot replace the original root ceiling even across UTC days",()=>{
  const request={rootTaskId:"root",callId:"one",maxCost:1,now:0,limits:[
    {scope:"installation",period:"day" as const,calls:10},
    {scope:"root:root",period:"lifetime" as const,calls:1}]};
  const first=reserveCall(initialBudget(),request);
  expect(first.ok).toBe(true);
  request.limits[1]!.calls=100;
  expect(reserveCall(first.state,{...request,now:86400000,callId:"two"}).reason).toBe("BUDGET_EXHAUSTED");
});
test("model selection rejects future pricing",()=>{
  const model={model:"fake",mode:"Fast" as const,inputRate:1,outputRate:2,maxInputTokens:10,maxOutputTokens:2,
    asOf:"2999-01-01"};
  expect(selectModel("Auto",[model],["fake"],100)).toBeNull();
});

test("a child cannot lift the root model count",()=>{
  const job={rootTaskId:"r",callId:"a",action:"inspect",target:"qa",inputVersion:"1",path:["qa"],
    checkpoint:"enqueue" as const,now:1,deadline:100,stopEpoch:0,authorized:true,approvalValid:true,kind:"model" as const};
  const first=checkExecution(initialSafety(),{...job,limits:{models:1}});
  expect(first.ok).toBe(true);
  expect(checkExecution(first.state,{...job,callId:"b",action:"summary"}).reason).toBe("MODEL_LIMIT");
});

test("a lost response retains the quoted model for billing reconciliation",()=>{
  const limits=[{scope:"installation",period:"day" as const,cost:100},
    {scope:"root:r",period:"lifetime" as const,cost:100}];
  const request={rootTaskId:"r",callId:"c",now:100,maxCost:70,limits,quotedModel:"fake"};
  const reserved=reserveCall(initialBudget(),request);
  expect(reserved.state.calls[0]).toMatchObject({threshold:70,quotedModel:"fake"});
});
