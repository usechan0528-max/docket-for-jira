import {DatabaseSync} from "node:sqlite";
import {test,expect,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {guardianSubmit,type GuardianHostDeps} from "../src/forge/hosts/guardian";
import type {IncidentEvent} from "../src/domain/guardian";

function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as never,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const review=vi.fn(async()=>({output:{recommendation:"none",reason:"Checked",sourceIds:["s"]},actualCost:1}));
  const reserve=vi.fn(()=>({ok:true as const}));
  const host=()=>({store,gates:{guardian:true,jiraWrites:false},defaults:{version:1,adjustable:{personal:[],project:[]},
    settings:{mode:"observe",sensitivity:"standard",extraRules:[],reporting:"activity",
      limits:{maxCostPerReview:5,maxConcurrent:1,timeoutMs:2000,isolateAfterFailures:3,isolateAfterAlerts:10}}},
    reviewer:{modelVersion:"fake",quote:()=>2,review},budget:{reserve,release:vi.fn(),settle:vi.fn()},
    access:{permissionVersion:()=>"v1"},clock:{now:()=>100},safety:{isStopped:()=>false,submit:vi.fn()},
    permissions:{project:vi.fn(),issue:vi.fn()},admins:{jiraAdmin:vi.fn()}} satisfies GuardianHostDeps);
  const incident:IncidentEvent={area:{installationId:"site",kind:"project",projectId:"22"},
    incidentId:"incident",version:1,rootTaskId:"root",taskId:"child",agentId:"qa",teamId:"team",origin:"jira",
    ruleOutcome:"ambiguous",signals:["purpose_drift"],taskAiAccess:"allowed",evidenceVersion:"1",
    evidence:[{sourceId:"s",revision:"1",visibility:"shared",excerpt:"Synthetic evidence"}]};
  return {db,host,incident,review,reserve};
}

test.each(["incident","different"])("independent Guardian hosts share one slot for %s",async id=>{
  const {db,host,incident,review,reserve}=fixture();
  const out=await Promise.all([guardianSubmit(host(),incident),
    guardianSubmit(host(),{...incident,incidentId:id})]);
  expect(review).toHaveBeenCalledTimes(1);
  expect(reserve).toHaveBeenCalledTimes(1);
  expect(out.some(r=>r.result.outcome.kind==="human_review")).toBe(true);
  await guardianSubmit(host(),{...incident,incidentId:"next"});
  expect(review).toHaveBeenCalledTimes(2);
  db.close();
});

test("a warm worker observes isolation persisted by a different worker",async()=>{
  const {db,host,incident,review}=fixture();
  const warm=host();
  await guardianSubmit(warm,incident);
  const other=host();
  other.defaults.settings.limits.isolateAfterFailures=1;
  review.mockRejectedValueOnce(Error("synthetic error"));
  await guardianSubmit(other,{...incident,incidentId:"fail"});
  const next=await guardianSubmit(warm,{...incident,incidentId:"after"});
  expect(next.result.outcome).toMatchObject({kind:"human_review",reason:"guardian_isolated"});
  expect(review).toHaveBeenCalledTimes(2);
  db.close();
});
