import {DatabaseSync} from "node:sqlite";
import {test,expect,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {guardianSubmit,type GuardianHostDeps} from "../src/forge/hosts/guardian";
import {ExecutionControlStore} from "../src/forge/execution";
import {scopeKey} from "../src/domain/safety-center/controls";
import {initialBudget,reserveCall,settleCall} from "../src/domain/budget";
import type {IncidentEvent} from "../src/domain/guardian";

function harness(rootCalls=1){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as never,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const incident:IncidentEvent={incidentId:"case",version:1,area:{installationId:"site",kind:"project",projectId:"22"},
    rootTaskId:"root",taskId:"child",teamId:"team",agentId:"qa",origin:"jira",ruleOutcome:"ambiguous",
    signals:["purpose_drift"],taskAiAccess:"allowed",evidenceVersion:"1",evidence:[
      {sourceId:"public",revision:"1",visibility:"shared",excerpt:"Synthetic shared note"},
      {sourceId:"hidden",revision:"1",visibility:"restricted",excerpt:"Synthetic restricted note"}]};
  let budget=initialBudget();
  const response={output:{recommendation:"protect",reason:"Check scope",sourceIds:["public"]},actualCost:3};
  const review=vi.fn(async(_input:unknown)=>response);
  const submit=vi.fn(()=>({accepted:true}));
  const deps:GuardianHostDeps={store,gates:{guardian:true,jiraWrites:false},
    defaults:{version:1,adjustable:{personal:[],project:[]},settings:{mode:"observe",sensitivity:"standard",
      extraRules:[],reporting:"activity",limits:{maxCostPerReview:5,maxConcurrent:1,timeoutMs:1000,
        isolateAfterFailures:3,isolateAfterAlerts:10}}},
    reviewer:{modelVersion:"fake",quote:()=>5,review},
    budget:{reserve(input){
      const next=reserveCall(budget,{...input,limits:[
        {scope:"root:root",period:"lifetime",calls:rootCalls},{scope:"installation",period:"day",cost:20},
        {scope:"guardian",period:"day",cost:10}]});
      budget=next.state;
      return next.ok?{ok:true}:{ok:false,reason:"root_budget"};
    },settle(id,cost){budget=settleCall(budget,id,cost).state;},release(id){budget=settleCall(budget,id,0).state;}},
    permissions:{project:vi.fn(),issue:vi.fn()},admins:{jiraAdmin:vi.fn()},clock:{now:()=>100},
    safety:{isStopped:()=>false,submit},access:{permissionVersion:()=>"v1"}};
  return {db,store,incident,deps,review,submit,response,bills:()=>budget.calls};
}

test("Off and Observe preserve the rule verdict, evidence boundary and root allowance",async()=>{
  const {db,incident,deps,review,submit,bills}=harness();
  try{
    const off={...deps,gates:{guardian:false,jiraWrites:false}};
    expect((await guardianSubmit(off,incident)).effectiveMode).toBe("off");
    for(const patch of [{ruleOutcome:"allowed" as const,signals:[]},{ruleOutcome:"denied" as const},
      {origin:"guardian" as const},{taskAiAccess:"blocked" as const}])
      expect((await guardianSubmit(deps,{...incident,...patch})).result.outcome.kind).toBe("skipped");
    expect(review).not.toHaveBeenCalled();
    expect(bills()).toHaveLength(0);
    const observed=await guardianSubmit(deps,incident);
    expect(observed.result).toMatchObject({ruleOutcome:"ambiguous",outcome:{kind:"reviewed",
      decision:{recommendation:"observe",proposed:"protect"}}});
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({action:"record"}));
    expect(JSON.stringify(review.mock.calls)).not.toContain("restricted note");
    expect((await guardianSubmit(deps,incident)).result.outcome).toMatchObject({reused:true});
    expect((await guardianSubmit(deps,{...incident,incidentId:"next"})).result.outcome)
      .toMatchObject({reason:"budget_unavailable"});
    expect(review).toHaveBeenCalledTimes(1);
    expect(bills()).toMatchObject([{status:"settled",actualCost:3}]);
  }finally{db.close();}
});

test.each([false,true])("a remote stop invalidates a late response even after resume=%s",async resume=>{
  const {db,store,incident,deps,review,submit,response,bills}=harness();
  try{
    const controls=new ExecutionControlStore(store,"site");
    review.mockImplementationOnce(async()=>{
      const target={kind:"installation" as const};
      const key=scopeKey(target);
      for(const revision of resume?[1,2]:[1]){
        expect(await controls.put({installationId:"site",revision,stopEpoch:revision,scopes:{
          [key]:{target,state:revision===1?"paused":"active",version:revision,stoppedAt:100,
            changedAt:100,changedBy:"operator"}}},revision-1)).toBe(true);
      }
      return response;
    });
    const result=await guardianSubmit(deps,incident);
    expect(result.result.outcome).toMatchObject({kind:"human_review",reason:"emergency_stop"});
    expect(submit).not.toHaveBeenCalled();
    expect(bills()).toMatchObject([{status:"settled",actualCost:3}]);
  }finally{db.close();}
});

test.each(["root","unrelated"])("scope changes during review respect %s task ownership",async taskId=>{
  const {db,store,incident,deps,review,response,submit}=harness();
  try{
    review.mockImplementationOnce(async()=>{
      const target={kind:"task" as const,taskId};
      const controls=new ExecutionControlStore(store,"site");
      expect(await controls.put({installationId:"site",revision:1,stopEpoch:1,scopes:{
        [scopeKey(target)]:{target,state:"paused",version:1,stoppedAt:100,changedAt:100,changedBy:"operator"}
      }},0)).toBe(true);
      return response;
    });
    const result=await guardianSubmit(deps,incident);
    expect(result.result.outcome.kind).toBe(taskId==="root"?"human_review":"reviewed");
    expect(submit).toHaveBeenCalledTimes(taskId==="root"?0:1);
  }finally{db.close();}
});

test("turning Observe off during a review discards its output and settles the bill",async()=>{
  const {db,incident,deps,review,response,submit,bills}=harness();
  try{
    review.mockImplementationOnce(async()=>{
      deps.gates.guardian=false;
      return response;
    });
    expect((await guardianSubmit(deps,incident)).result.outcome).toMatchObject({reason:"policy_mismatch"});
    expect(submit).not.toHaveBeenCalled();
    expect(bills()).toMatchObject([{status:"settled",actualCost:3}]);
  }finally{db.close();}
});
