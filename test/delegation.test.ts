import { describe, expect, test } from "vitest";
import { delegateTask, advanceDelegation, type DelegationRequest, type CollaborationPolicy } from "../src/domain/delegation";

const task: DelegationRequest = {
  taskId:"task", rootTaskId:"root", parentTaskId:"root", teamId:"blue", path:["lead"],
  requester:"me", goal:"Review QA", completion:"Verify report", sourceRefs:["issue"],
  reportTo:"thread", deadline:1000, mode:"partial", strategy:"auto", recurrence:"once",
  origin:"tasks", needsReview:true
};
const policy: CollaborationPolicy = {
  actor:"me", now:100, teamId:"blue", rootTaskId:"root", deadline:1000,
  enabled:true, permitted:(member,refs)=>["qa","pm","other","thread"].includes(member)
    && refs.every(r=>["issue","result","patch"].includes(r)),
};
const start=()=>delegateTask(task,["qa","pm"],policy);
const pass=(member:string,ref:string)=>({type:"result" as const,member,ref});

describe("delegation lifecycle",()=>{
  test("reviewer sees validated output; delivery only requests review",()=>{
    const assigned=start();
    expect(assigned.plans).toMatchObject([{target:"qa",taskId:"task",rootTaskId:"root",deadline:1000}]);
    const reviewed=advanceDelegation(assigned.state,pass("qa","result"),policy);
    expect(reviewed.plans[0]).toMatchObject({target:"pm",sourceRefs:["issue","result"]});
    const final=advanceDelegation(reviewed.state,pass("pm","patch"),policy);
    expect(final.state.status).toBe("review-required");
    expect(final.plans).toEqual([]);
    expect(advanceDelegation(final.state,{type:"accept"},policy).state.status).toBe("accepted");
  });
  test("parallel join retains partial results and retries only the failed branch",()=>{
    const {state}=delegateTask({...task,strategy:"parallel"},["qa","pm"],policy);
    const first=advanceDelegation(state,pass("qa","result"),policy);
    const partial=advanceDelegation(first.state,{type:"failed",member:"pm"},policy);
    expect(partial.state.status).toBe("partial");
    const retry=advanceDelegation(partial.state,{type:"retry",member:"pm"},policy);
    expect(retry.plans.map(p=>p.target)).toEqual(["pm"]);
    expect(retry.state.outputs).toEqual([{member:"qa",ref:"result"}]);
  });
  test("stale work cannot resume after pause, reassignment or revocation",()=>{
    const paused=advanceDelegation(start().state,{type:"pause"},policy);
    expect(()=>advanceDelegation(paused.state,pass("qa","result"),policy)).toThrow();
    const next=advanceDelegation(paused.state,{type:"reassign",from:"qa",to:"other"},policy);
    expect(next.plans[0]?.target).toBe("other");
    expect(()=>advanceDelegation(next.state,pass("qa","result"),policy)).toThrow();
    expect(()=>advanceDelegation(next.state,pass("other","result"),{...policy,permitted:()=>false})).toThrow();
    expect(()=>advanceDelegation(next.state,{type:"cancel"},{...policy,actor:"intruder"})).toThrow();
  });
  test("review rework stops after two rounds",()=>{
    let {state}=start();
    for(let i=0;i<3;i++){
      state=advanceDelegation(state,pass("qa","result"),policy).state;
      const step=advanceDelegation(state,{type:"changes",member:"pm"},policy);
      if(i===2) expect(step.state.status).toBe("human-review");
      state=step.state;
    }
  });
  test("rejects cycles, extra scope, unconfirmed repeats and forged results",()=>{
    for(const members of [["qa","qa"],["qa","lead"],["qa","missing"]])
      expect(()=>delegateTask(task,members,policy)).toThrow();
    for(const change of [{teamId:"red"},{deadline:1001},{rootTaskId:"new"},{recurrence:"weekly" as const}])
      expect(()=>delegateTask({...task,...change},["qa","pm"],policy)).toThrow();
    expect(()=>advanceDelegation(start().state,pass("qa","private"),policy)).toThrow();
  });
  test("monitor reacts only to a new permitted source version",()=>{
    const {state}=delegateTask({...task,needsReview:false,mode:"monitor"},["qa"],policy);
    const done=advanceDelegation(state,pass("qa","result"),policy);
    const next=advanceDelegation(done.state,{type:"changed",source:"issue",version:2},policy);
    expect(next.plans).toHaveLength(1);
    expect(()=>advanceDelegation(next.state,{type:"changed",source:"issue",version:2},policy)).toThrow();
  });
});
