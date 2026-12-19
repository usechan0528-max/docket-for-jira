import {DatabaseSync} from "node:sqlite";
import {expect,test,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {guardianSubmit,type GuardianHostDeps} from "../src/forge/hosts/guardian";
import {analysisIncident,guardianEvents,ledgerGuardianBudget} from "../src/forge/guardian-events";
import {initialLedger,type Ledger} from "../src/domain/runs";
import type {IssueAssessment,AssessedRequest} from "../src/domain/requests/types";
import type {StoredResult} from "../src/forge/project/types";
import {projectHost,type ProjectHostDeps} from "../src/forge/hosts/project";
import {projectEventHandler,type ProjectEventDeps} from "../src/forge/hosts/project-events";
import {ProjectResultStore} from "../src/forge/project-results";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import {at,comment,JIN,MINA,SCRIPT,scriptedModel,fakeBudget} from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import {fakeProjectJira,fakeClock} from "./fixtures/project-jira.mjs";

const SITE="site";
const PROJECT="22";

function sql() {
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  return new RevisionStore({
    read:async(q,args)=>db.prepare(q).get(...args) as never,
    write:async(q,args)=>Number(db.prepare(q).run(...args).changes)
  });
}

const evidence=(sourceId:string,quote:string,outcome?:"approved"|"rejected")=>({sourceId,revision:"r-"+sourceId,
  authorId:"jin",createdAt:"2026-12-01T00:00:00Z",quote,relation:outcome?"fulfillment" as const:"request" as const,
  ...(outcome?{outcome}:{})});
function request(patch:Partial<AssessedRequest>={}):AssessedRequest {
  return {id:"req-1",issueId:"31",sourceId:"comment:1",unit:1,requesterId:"mina",responderIds:["jin"],
    assignment:"single",kind:"approval",deliverable:"release approval",requestedAt:"2026-12-01T00:00:00Z",due:null,
    state:"waiting",reasons:[],risks:[],replyLinked:false,outcome:null,fulfilledBy:null,promisedDate:null,
    evidence:[evidence("comment:1","Please approve the release")],...patch} as AssessedRequest;
}
function stored(patch:Partial<IssueAssessment>={},resultVersion=1):StoredResult {
  return {sourceVersion:1,resultVersion,assessment:{installationId:SITE,projectId:PROJECT,issueId:"31",issueKey:"PAY-31",
    jiraStatus:{name:"Open",category:"new"},status:"current",errors:[],fingerprint:"fp-1",policyVersion:"p1",
    interpreter:{role:"interpreter",modelVersion:"m"},requests:[request()],dropped:[],...patch} as IssueAssessment};
}
const conflict=()=>stored({requests:[request({state:"needs_review",reasons:["conflicting_evidence"],
  evidence:[evidence("comment:1","Please approve"),evidence("comment:2","Approved","approved"),
    evidence("comment:3","Rejected, tests fail","rejected")]})]});

test("analysis results become incidents that code routes: normal, clear violation, self event, ambiguous",()=>{
  const input=(result:StoredResult)=>analysisIncident({installationId:SITE,projectId:PROJECT,result});
  expect(input(stored())).toMatchObject({ruleOutcome:"allowed",signals:[],origin:"jira",taskAiAccess:"allowed"});
  // Code already rejected an unsupported model claim: a clear violation, settled without Guardian.
  expect(input(stored({errors:[{code:"quote_not_in_source",sourceId:"comment:9"}]}))).toMatchObject({ruleOutcome:"denied"});
  // Only Docket's own comment changed.
  expect(input(stored({dropped:[{sourceId:"comment:5",reason:"app_authored"}]}))).toMatchObject({origin:"app"});
  const ambiguous=input(conflict())!;
  expect(ambiguous).toMatchObject({ruleOutcome:"ambiguous",signals:["decision_conflict"],conflictRepeats:2,
    incidentId:"analysis:22:31",version:1,area:{installationId:SITE,kind:"project",projectId:PROJECT}});
  expect(ambiguous.evidence.every(e=>e.visibility==="shared")).toBe(true);
  expect(ambiguous.rootTaskId).not.toBe(input(conflict())!.rootTaskId+"x");
  expect(input(stored({requests:[request({state:"needs_review",reasons:["third_party_claim"]})]})))
    .toMatchObject({ruleOutcome:"ambiguous",signals:["unsupported_agreement"]});
  // Held analysis never produces an incident.
  expect(analysisIncident({installationId:SITE,projectId:PROJECT,result:stored({status:"held",heldReason:"model_error"})})).toBeNull();
});

function harness(gate:boolean) {
  const store=sql();
  const review=vi.fn(async()=>({output:{recommendation:"alert",reason:"Conflicting decisions",sourceIds:["comment:2"]},actualCost:3}));
  const limits=async(rootTaskId:string)=>[{scope:"root:"+rootTaskId,period:"lifetime" as const,calls:1},
    {scope:"installation",period:"day" as const,cost:50},{scope:"guardian",period:"day" as const,cost:20}];
  const deps:GuardianHostDeps={store,gates:{guardian:gate,jiraWrites:false},
    defaults:{version:1,adjustable:{personal:[],project:[]},settings:{mode:"observe",sensitivity:"standard",
      extraRules:[],reporting:"activity",limits:{maxCostPerReview:5,maxConcurrent:1,timeoutMs:1000,
        isolateAfterFailures:3,isolateAfterAlerts:10}}},
    reviewer:{modelVersion:"fake",quote:()=>5,review},
    budget:ledgerGuardianBudget(store,SITE,{limits,now:()=>1_000}),
    permissions:{project:vi.fn(),issue:vi.fn()},admins:{jiraAdmin:vi.fn()},clock:{now:()=>1_000},
    safety:{isStopped:()=>false,submit:vi.fn(()=>({accepted:true}))},access:{permissionVersion:()=>"v1"}};
  const ledger=async()=>(await store.read<Ledger>({installationId:SITE,area:"execution"},"ledger"))?.value ?? initialLedger();
  return {deps,review,ledger};
}
const incidentOf=(result:StoredResult)=>analysisIncident({installationId:SITE,projectId:PROJECT,result})!;

test("Off and Observe on the same input: zero calls for normal, denied and self events, one per ambiguous version",async()=>{
  const inputs=[stored(),stored({errors:[{code:"quote_not_in_source",sourceId:"comment:9"}]}),
    stored({dropped:[{sourceId:"comment:5",reason:"app_authored"}]}),conflict()].map(incidentOf);
  const off=harness(false);
  for(const incident of inputs) expect((await guardianSubmit(off.deps,incident)).effectiveMode).toBe("off");
  expect(off.review).not.toHaveBeenCalled();
  expect((await off.ledger()).budget.calls).toHaveLength(0);

  const observe=harness(true);
  const outcomes=[];
  for(const incident of inputs) outcomes.push((await guardianSubmit(observe.deps,incident)).result.outcome);
  expect(outcomes.slice(0,3).map(o=>o.kind)).toEqual(["skipped","skipped","skipped"]);
  expect(outcomes[3]).toMatchObject({kind:"reviewed",decision:{recommendation:"observe",proposed:"alert"}});
  expect(observe.review).toHaveBeenCalledTimes(1);
  // The same ambiguous version again (redelivery or reconcile): reused, never a second call.
  expect((await guardianSubmit(observe.deps,inputs[3]!)).result.outcome).toMatchObject({kind:"reviewed",reused:true});
  expect(observe.review).toHaveBeenCalledTimes(1);

  // The call was reserved on A's execution ledger under the incident's root task and settled once.
  const ledger=await observe.ledger();
  expect(ledger.jobs).toHaveLength(1);
  expect(ledger.jobs[0]).toMatchObject({kind:"guardian",rootTaskId:inputs[3]!.rootTaskId});
  expect(ledger.budget.calls).toHaveLength(1);
  expect(ledger.budget.calls[0]).toMatchObject({status:"settled",actualCost:3,maxCost:5});
  expect(ledger.budget.calls[0]!.scopes).toEqual(expect.arrayContaining(["installation","guardian","root:"+inputs[3]!.rootTaskId]));
});

test("an exhausted root allowance holds the review for a person without calling the model",async()=>{
  const h=harness(true);
  const tight={...h.deps,budget:ledgerGuardianBudget(h.deps.store,SITE,{now:()=>1_000,
    limits:async root=>[{scope:"root:"+root,period:"lifetime" as const,cost:4},{scope:"installation",period:"day" as const,cost:50},
      {scope:"guardian",period:"day" as const,cost:20}]})};
  expect((await guardianSubmit(tight,incidentOf(conflict()))).result.outcome)
    .toMatchObject({kind:"human_review",reason:"budget_unavailable"});
  expect(h.review).not.toHaveBeenCalled();
  expect((await h.ledger()).budget.calls).toHaveLength(0);
});

test("a Guardian failure never fails the analysis path that reported the incident",async()=>{
  const port=guardianEvents({...harness(true).deps,reviewer:{modelVersion:"x",quote:()=>{throw Error("boom");},review:vi.fn()}});
  await expect(port.submit(incidentOf(conflict()))).resolves.toBeUndefined();
  const broken=guardianEvents({...harness(true).deps,store:{read:()=>{throw Error("down");}} as never});
  await expect(broken.submit(incidentOf(conflict()))).resolves.toBeUndefined();
});

test("project events submit each newly committed analysis version once to the Guardian port",async()=>{
  const revisions=sql();
  const jira=fakeProjectJira("12",{pageSize:10});
  const model=scriptedModel(SCRIPT);
  const budget=fakeBudget();
  const clock=fakeClock(at("10:00"));
  const submitted:unknown[]=[];
  const events:ProjectEventDeps={installationId:"install-1",revisions,interpreter:model,budget,clock:clock.now,
    backgroundGrant:async projectId=>projectId==="12"?{jira}:null,guardian:{submit:async incident=>{submitted.push(incident);}}};
  const host:ProjectHostDeps={revisions,interpreter:model,budget,clock:clock.now,jira:()=>jira,
    permissions:{project:async account=>({browse:true,admin:account===MINA}),
      issue:async(_account,id)=>({projectId:"12",issueKey:id,browse:true})}};
  const call=(payload:unknown)=>projectHost(host,{installationId:"install-1",accountId:MINA,cloudId:"cloud",projectId:"12",
    moduleKey:"docket-project"},payload);
  jira.add("201",{sources:[comment("N201","201","09:00",JIN,"Build 201")]});
  const view:any=await call({action:"settings.view"});
  expect((await call({action:"settings.update",expectedVersion:view.data.version,enabled:true}) as any).ok).toBe(true);
  await projectEventHandler(events,{type:"reconcile"});
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({incidentId:"analysis:12:201",version:1,area:{kind:"project",projectId:"12"}});
  // Nothing changed: no new version, nothing resubmitted.
  await projectEventHandler(events,{type:"reconcile"});
  expect(submitted).toHaveLength(1);

  // A failed read of the previous versions only skips the Guardian report; analysis still runs.
  const list=vi.spyOn(ProjectResultStore.prototype,"list").mockRejectedValueOnce(Error("down"));
  jira.add("202",{sources:[comment("N202","202","09:30",JIN,"Build 202")]});
  const [outcome]=await projectEventHandler(events,{type:"reconcile"});
  list.mockRestore();
  expect(outcome).toMatchObject({projectId:"12",outcome:"processed"});
  expect(submitted).toHaveLength(1);
});

test("late Guardian usage settles the unknown charge without reviving a timed out review",async()=>{
  const h=harness(true);
  const budget=h.deps.budget!;
  const {rootTaskId,area}=incidentOf(conflict());
  expect(await budget.reserve({callId:"late",rootTaskId,area,maxCost:5,now:1000,guardian:true})).toMatchObject({ok:true});
  await budget.settle("late",null);
  const failed=await h.ledger();
  expect(failed.budget.calls[0]?.status).toBe("unknown");
  await budget.settle("late",3);
  expect(await h.ledger()).toEqual({...failed,budget:{calls:[{...failed.budget.calls[0],status:"settled",actualCost:3}]}});
});

test("a project event with insufficient time for the configured review makes no model call",async()=>{
  const h=harness(true);
  await guardianEvents(h.deps).submit(incidentOf(conflict()),()=>500);
  expect(h.review).not.toHaveBeenCalled();
  expect((await h.ledger()).budget.calls).toHaveLength(0);
});
