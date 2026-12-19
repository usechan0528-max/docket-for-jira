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
