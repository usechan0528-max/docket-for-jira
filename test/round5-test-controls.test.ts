import {DatabaseSync} from "node:sqlite";
import {expect,test,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {ReleaseTeamStore} from "../src/forge/release-store";
import {releaseReviewHost} from "../src/forge/hosts/release-review";
import {reviewQueue,consumeReview,type ReviewGrant} from "../src/forge/review-runtime";
import {projectHost} from "../src/forge/hosts/project";
import {queuedProjectEvent,projectEventHandler,type ProjectEventDeps} from "../src/forge/hosts/project-events";
import {ProjectResultStore} from "../src/forge/project-results";
import {consumeProject} from "../src/forge/project-queue";
import {eventControls,testControls,testEventsHost,withReviewFault,type TestControls} from "../src/forge/test-controls";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import {at,comment,JIN,MINA,SCRIPT,scriptedModel,fakeBudget} from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import {fakeProjectJira,fakeClock} from "./fixtures/project-jira.mjs";

const hour=3600000;
function memory() {
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  return new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
}

test("test controls stay off outside a development environment, a valid scope and a short window",()=>{
  const now=1_000_000;
  const base={installationId:"install",projectId:"12",accountId:"owner",expiresAt:now+hour,events:true};
  const read=(value:unknown,environment="DEVELOPMENT")=>testControls(environment,JSON.stringify(value),now);
  const pair=JSON.stringify([base,{...base,installationId:"qa",projectId:"44"}]);
  expect(testControls("DEVELOPMENT",pair,now,"qa")?.projectId).toBe("44");
  expect(testControls("DEVELOPMENT",pair,now,"third")).toBeNull();
  expect(testControls("PRODUCTION",pair,now,"qa")).toBeNull();
  expect(testControls("DEVELOPMENT",JSON.stringify([base,base]),now,"install")).toBeNull();
  expect(read(base)).toMatchObject({projectId:"12",events:true});
  expect(testControls("DEVELOPMENT",undefined,now)).toBeNull();
  expect(read(base,"PRODUCTION")).toBeNull();
  expect(read(base,"STAGING")).toBeNull();
  expect(read({...base,expiresAt:now})).toBeNull();
  expect(read({...base,expiresAt:now+49*hour})).toBeNull();
  expect(read({...base,extra:true})).toBeNull();
  expect(read({...base,projectId:"*"})).toBeNull();
  expect(read({...base,review:{stage:"pm",mode:"error",attempts:[1]}})).toBeNull();
  expect(testControls("DEVELOPMENT","not json",now)).toBeNull();
});

// --- Release review faults ------------------------------------------------------------------------

const actor={installationId:"install",accountId:"owner",projectId:"123",cloudId:"cloud",moduleKey:"docket-project"};
async function review() {
  const store=memory();
  const release=new ReleaseTeamStore(store,actor);
  const now=new Date().toISOString();
  await release.putTeam({installationId:"install",ownerAccountId:"owner",projectId:"123",teamId:"team",
    templateId:"release-review-preset",name:"Review",normalizedName:"review",reportFormat:"brief",
    members:[{role:"pm",title:"PM",leader:true},{role:"qa",title:"QA",leader:false}],version:1,createdAt:now,updatedAt:now},null);
  const tickets:unknown[]=[];
  const queue=reviewQueue(store,actor,async ticket=>{tickets.push(ticket);});
  const qa=vi.fn(async()=>({candidates:[],claims:[]}));
  const pm=vi.fn(async()=>({summary:"Check",questions:[]}));
  const grant:ReviewGrant={
    reader:{canBrowseProject:async()=>true,canViewIssue:async()=>true,effectivePolicy:async()=>({version:"1"}),
      readIssue:async()=>({installationId:"install",projectId:"123",issueId:"22",issueKey:"PAY-22",
        status:{name:"Done",category:"done"},complete:true,sources:[{
          id:"ref",issueId:"22",kind:"comment",revision:"1",authorId:"owner",createdAt:now,
          visibility:"public",blocks:[{kind:"text",text:"Please share QA results."}],mentions:[],references:[]}]})},
    current:()=>true,unitCost:1,
    limits:[{scope:"installation",period:"day",cost:1000000},{scope:"root:task-id",period:"lifetime",calls:4}],
    model:{qaModelVersion:"fake-qa",pmModelVersion:"fake-pm",interpret:qa,synthesize:pm}
  };
  const host=(payload:unknown)=>releaseReviewHost({store:()=>release,reader:()=>grant.reader,queue,
    ids:{next:prefix=>prefix+"-id"},clock:{now:()=>new Date().toISOString()}},actor,payload);
  expect((await host({action:"review.start",issueKey:"PAY-22",idempotencyKey:"review-test-1"})).ok).toBe(true);
  const controls=(review:TestControls["review"],extra:Partial<TestControls>={}):TestControls=>({
    installationId:"install",projectId:"123",accountId:"owner",expiresAt:Date.now()+hour,review,...extra});
  const run=(ticket:unknown,active:TestControls|null)=>consumeReview(store,"install",ticket,
    async task=>withReviewFault(grant,task,active));
  return {store,release,host,tickets,qa,pm,grant,controls,run};
}

test("T03: an injected QA failure never reaches the provider, blocks PM and is retried once as QA only",async()=>{
  const w=await review();
  const fault=w.controls({stage:"qa",mode:"error",attempts:[1]});
  expect(await w.run(w.tickets[0],fault)).toBe("processed");
  expect(w.qa).not.toHaveBeenCalled();
  expect(w.pm).not.toHaveBeenCalled();
  const failed=await w.release.getTask("install","task-id");
  expect(failed).toMatchObject({state:"partial",stages:{qa:{status:"failed",attempts:1,retryable:true},pm:{status:"blocked"}}});
  expect(failed?.qa).toBeUndefined();
  const partial=await w.host({action:"review.status",taskId:"task-id"});
  expect(JSON.stringify(partial)).not.toMatch(/"verdict"|"report":\{/);

  const retry={action:"review.retry",taskId:"task-id",expectedVersion:failed!.version,idempotencyKey:"retry-qa-1"};
  const a=await w.host(retry);const b=await w.host(retry);
  expect(a.ok && b.ok).toBe(true);
  expect(w.tickets).toHaveLength(2);
  const again=()=>w.run(w.tickets[1],fault);
  expect((await Promise.all([again(),again()])).sort()).toEqual(["processed","skipped"]);
  expect(w.qa).toHaveBeenCalledTimes(1);
  expect(w.pm).toHaveBeenCalledTimes(1);
  expect(await w.release.getTask("install","task-id")).toMatchObject({state:"done",modelCalls:3,
    stages:{qa:{status:"done",attempts:2},pm:{status:"done",attempts:1}}});
  // The failed attempt keeps its reservation as an unknown bill; the retry is a separate, settled call.
  const ledger=await w.store.read<any>({installationId:"install",area:"execution"},"ledger");
  expect(ledger?.value.budget.calls.map((c:any)=>c.status)).toEqual(["unknown","settled","settled"]);
  expect(ledger?.value.jobs.map((j:any)=>j.target+":"+j.phase)).toEqual(["qa:failed","qa:completed","pm:completed"]);
});

test("T03: a fault scoped to another project, account or attempt leaves the review untouched",async()=>{
  const w=await review();
  for(const other of [w.controls({stage:"qa",mode:"error",attempts:[1]},{projectId:"999"}),
    w.controls({stage:"qa",mode:"error",attempts:[1]},{accountId:"someone"}),
    w.controls({stage:"qa",mode:"error",attempts:[2,3]}),w.controls(undefined)]) {
    const task=(await w.release.getTask("install","task-id"))!;
    expect(withReviewFault(w.grant,task,other)).toBe(w.grant);
  }
  expect(withReviewFault(null,(await w.release.getTask("install","task-id"))!,
    w.controls({stage:"qa",mode:"error",attempts:[1]}))).toBeNull();
});

test("T03: a stalled QA attempt stays working until recovery closes it as interrupted with no QA result",async()=>{
  const w=await review();
  const fault=w.controls({stage:"qa",mode:"stall",attempts:[1]});
  await w.run(w.tickets[0],fault);
  expect(await w.release.getTask("install","task-id")).toMatchObject({state:"working",
    stages:{qa:{status:"running",attempts:1}}});
  const now=Date.now();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now+245000);
  try {
    const active={...fault,expiresAt:Date.now()+hour};
    await w.store.transition<any,void>({installationId:"install",area:"execution"},
      "review-ticket:"+(w.tickets[0] as {key:string}).key,null,value=>({state:{...value,status:"claimed"},result:undefined}));
    expect(await w.run(w.tickets[0],active)).toBe("processed");
    const task=await w.release.getTask("install","task-id");
    expect(task).toMatchObject({state:"partial",stages:{qa:{status:"failed",failure:"interrupted"},pm:{status:"blocked"}}});
    expect(task?.qa).toBeUndefined();
    expect(w.qa).not.toHaveBeenCalled();
    expect(w.pm).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();}
});

// --- Project event controls -----------------------------------------------------------------------

const INSTALL="install-1";
const PROJECT="12";
function project(count:number) {
  const store=memory();
  const jira=fakeProjectJira(PROJECT,{pageSize:10});
  const model=scriptedModel(SCRIPT);
  const clock=fakeClock(at("10:00"));
  const ids=Array.from({length:count},(_,i)=>String(301+i));
  for(const id of ids) jira.add(id,{sources:[comment("N"+id,id,"09:00",JIN,"Build "+id)]});
  const deps:ProjectEventDeps={installationId:INSTALL,revisions:store,interpreter:model,budget:fakeBudget(),clock:clock.now,
    backgroundGrant:async id=>id===PROJECT?{jira}:null};
  const caller={installationId:INSTALL,accountId:MINA,cloudId:"cloud",projectId:PROJECT,moduleKey:"docket-settings"};
  const call=(payload:unknown)=>projectHost({revisions:store,interpreter:model,budget:fakeBudget(),clock:clock.now,jira:()=>jira,
    permissions:{project:async()=>({browse:true,admin:true}),
      issue:async(_a:string,id:string)=>({projectId:PROJECT,issueKey:id,browse:true})}},caller,payload);
  const controls:TestControls={installationId:INSTALL,projectId:PROJECT,accountId:MINA,expiresAt:Date.now()+hour,events:true};
  const pushed:unknown[]=[];
  const queued:unknown[]=[];
  const consume=(body:unknown,active:TestControls|null=controls)=>consumeProject({store,installationId:INSTALL,controls:active,
    clock:clock.now,push:async next=>{queued.push(next);},projects:async()=>[PROJECT],
    process:(event,observe)=>projectEventHandler({...deps,observe},event)},body);
  const delivery=(type:string,issueId:string,stamp:number)=>queuedProjectEvent({eventType:"avi:jira:"+type,
    issue:{id:issueId,fields:{project:{id:PROJECT},updated:jira.issues.get(issueId)?.updatedAt}},timestamp:stamp});
  const panel=eventControls(store,INSTALL,PROJECT,clock.now);
  const act=(input:unknown)=>testEventsHost(panel,{projectId:PROJECT,push:async body=>{pushed.push(body);},
    issueId:async key=>jira.issues.has(key.split("-")[1]!)?key.split("-")[1]!:null},input);
  const results=()=>new ProjectResultStore(store,{installationId:INSTALL,area:"project",projectId:PROJECT}).list();
  const enable=async()=>{
    const view:any=await call({action:"settings.view"});
    expect((await call({action:"settings.update",expectedVersion:view.data.version,enabled:true}) as any).ok).toBe(true);
  };
  return {store,jira,model,ids,deps,consume,delivery,panel,act,pushed,queued,results,enable,clock};
}

test("without controls the queue consumer is the product path: no log and no hold",async()=>{
  const w=project(2);
  await w.enable();
  await w.panel.hold(w.ids[0]!,1);
  const before=await w.panel.view();
  expect(await w.consume(w.delivery("created:issue",w.ids[0]!,1),null)).toEqual([{projectId:PROJECT,outcome:"processed"}]);
  expect(await w.consume({junk:true},null)).toBeNull();
  expect(await w.consume({type:"reconcile",projectId:PROJECT,extra:1},null)).toBeNull();
  expect(await w.consume({type:"reconcile",projectId:PROJECT,hop:65},null)).toBeNull();
  // Controls for another installation are the same as none.
  const other={installationId:"other",projectId:PROJECT,accountId:MINA,expiresAt:Date.now()+hour,events:true};
  expect(await w.consume({type:"reconcile",projectId:PROJECT},other)).toEqual([{projectId:PROJECT,outcome:"processed"}]);
  expect(await w.panel.view()).toEqual(before);
  expect(await w.results()).toHaveLength(2);
});

test("M03: the hourly check fans out per project and a project that is not enabled does nothing",async()=>{
  const w=project(1);
  expect(await w.consume({type:"reconcile"},null)).toEqual([]);
  expect(w.queued).toEqual([{type:"reconcile",projectId:PROJECT,hop:0}]);
  expect(await w.consume(w.queued[0],null)).toEqual([{projectId:PROJECT,outcome:"ignored"}]);
  expect(w.queued).toHaveLength(1);
  expect(w.model.calls).toHaveLength(0);
});

test("T06: an invocation stops at its work deadline, saves what it analysed and queues the rest, up to the hop limit",async()=>{
  const w=project(7);
  await w.enable();
  // Each analysis takes 30 seconds of wall clock; the invocation may work for 75.
  let wall=0;
  const interpret=w.deps.interpreter.interpret.bind(w.deps.interpreter);
  w.deps.interpreter={...w.deps.interpreter,interpret:async(input:Parameters<typeof interpret>[0])=>{
    wall+=30_000;
    return interpret(input);
  }} as ProjectEventDeps["interpreter"];
  w.deps.now=()=>wall;
  expect(await w.consume({type:"reconcile",projectId:PROJECT})).toEqual([{projectId:PROJECT,outcome:"processed"}]);
  expect(await w.results()).toHaveLength(3);
  expect(w.queued).toEqual([{type:"reconcile",projectId:PROJECT,hop:1}]);
  expect((await w.panel.view()).log.at(-1)).toMatchObject({outcome:"processed",attempts:3,retryLimit:0,pending:4});
  await w.consume(w.queued[0]);
  expect(await w.results()).toHaveLength(6);
  expect(w.queued[1]).toEqual({type:"reconcile",projectId:PROJECT,hop:2});
  await w.consume(w.queued[1]);
  expect(await w.results()).toHaveLength(7);
  expect(w.queued).toHaveLength(2);
  expect(w.model.calls).toHaveLength(7);

  // At the hop limit nothing more is queued even when work remains.
  const capped=project(7);
  await capped.enable();
  let later=0;
  const base=capped.deps.interpreter.interpret.bind(capped.deps.interpreter);
  capped.deps.interpreter={...capped.deps.interpreter,interpret:async(input:Parameters<typeof base>[0])=>{
    later+=80_000;
    return base(input);
  }} as ProjectEventDeps["interpreter"];
  capped.deps.now=()=>later;
  await capped.consume({type:"reconcile",projectId:PROJECT,hop:8});
  expect(await capped.results()).toHaveLength(1);
  expect(capped.queued).toEqual([]);
});

test("read-only event delivery leaves unrelated backlog to reconciliation",async()=>{
  const w=project(4);
  await w.enable();
  w.deps.guardianFor=()=>undefined;
  w.deps.limits={maxAnalyses:0};
  await w.consume({type:"reconcile",projectId:PROJECT});
  delete w.deps.limits;
  await w.consume(w.delivery("commented:issue",w.ids[0]!,2));
  expect((await w.panel.view()).log.at(-1)).toMatchObject({attempts:1,pending:3});
});

test("M03: nothing is queued again when an invocation analysed nothing",async()=>{
  const w=project(3);
  await w.enable();
  w.deps.limits={maxAnalyses:0};
  await w.consume({type:"reconcile",projectId:PROJECT});
  expect((await w.panel.view()).log.at(-1)).toMatchObject({attempts:0,pending:3});
  expect(w.queued).toEqual([]);
});

test("T06: held deliveries replay duplicated and reversed, a discarded one is recovered by reconcile, with one result each",async()=>{
  const w=project(4);
  await w.enable();
  const [a,b,c,d]=w.ids as [string,string,string,string];
  expect(await w.act({action:"test.events.hold",issueKey:"R5A-"+a,count:1})).toMatchObject({holds:{[a]:1}});
  await w.act({action:"test.events.hold",issueKey:"R5A-"+b,count:1});
  expect(await w.act({action:"test.events.hold",issueKey:"R5A-999",count:1})).toBeNull();
  expect(await w.act({action:"test.events.hold",issueKey:"R5A-"+a,count:6})).toBeNull();
  expect(await w.consume(w.delivery("created:issue",a,1))).toEqual([]);
  expect(await w.consume(w.delivery("created:issue",b,2))).toEqual([]);
  expect(await w.results()).toHaveLength(0);
  expect((await w.panel.view()).captured.map(e=>e.issueId)).toEqual([a,b]);

  // Reversed and duplicated: b, b, a, a. Each issue is analysed once.
  const view=await w.act({action:"test.events.release",order:"lifo",copies:2});
  expect(w.pushed.map((e:any)=>e.issue.id)).toEqual([b,b,a,a]);
  expect(view?.captured).toEqual([]);
  const outcomes=[];
  for(const body of w.pushed) outcomes.push((await w.consume(body))?.[0]?.outcome);
  expect(outcomes).toEqual(["processed","duplicate","processed","duplicate"]);
  for(const [id,stamp] of [[a,1],[b,2]] as const){
    const rows=(await w.panel.view()).log.filter(row=>row.issueId===id);
    expect(rows.map(row=>row.outcome)).toEqual(["held","released","released","processed","duplicate"]);
    expect([...new Set(rows.map(row=>row.eventId))]).toEqual([w.delivery("created:issue",id,stamp)!.timestamp]);
  }
  const analysed=()=>w.results().then(rows=>rows.map(row=>row.assessment.issueId).sort());
  expect(await analysed()).toEqual([a,b]);
  const calls=w.model.calls.length;

  // A missed event: c is held then discarded, d never had one. Reconcile finds both.
  await w.act({action:"test.events.hold",issueKey:"R5A-"+c,count:1});
  expect(await w.consume(w.delivery("created:issue",c,3))).toEqual([]);
  w.pushed.length=0;
  await w.act({action:"test.events.release",order:"discard",copies:1});
  expect(w.pushed).toEqual([]);
  expect(await analysed()).toEqual([a,b]);
  await w.act({action:"test.reconcile"});
  expect(w.pushed).toEqual([{type:"reconcile",projectId:PROJECT}]);
  expect(await w.consume(w.pushed[0])).toEqual([{projectId:PROJECT,outcome:"processed"}]);
  expect(await analysed()).toEqual([a,b,c,d]);
  expect(w.model.calls.length).toBe(calls+2);
  await w.consume(w.pushed[0]);
  expect(w.model.calls.length).toBe(calls+2);

  const log=(await w.panel.view()).log;
  expect(log.map(r=>r.outcome).filter(o=>["held","released","discarded","duplicate"].includes(o))).toEqual(
    ["held","held","released","released","released","released","duplicate","duplicate","held","discarded"]);
  // The log holds ids, digests and counts only.
  expect(JSON.stringify(log)).not.toMatch(/Build|R5A-/);
  expect(log.every(r=>r.attempts===null || r.attempts<=50)).toBe(true);
});

test("M03: one invocation attempts at most 50 analyses including its retry pass and logs the count",async()=>{
  const w=project(60);
  await w.enable();
  let fail=true;
  const interpret=w.deps.interpreter.interpret.bind(w.deps.interpreter);
  w.deps.interpreter={...w.deps.interpreter,interpret:async(input:Parameters<typeof interpret>[0])=>{
    if(fail) throw Error("NOT_AVAILABLE");
    return interpret(input);
  }} as ProjectEventDeps["interpreter"];
  await w.consume({type:"reconcile",projectId:PROJECT});
  const first=(await w.panel.view()).log.at(-1)!;
  expect(first.eventType).toBe("reconcile");
  expect(first.attempts!+first.retryLimit!).toBeLessThanOrEqual(50);
  expect(first.attempts).toBeGreaterThan(0);
  fail=false;
  for(let i=0;i<4;i++) await w.consume({type:"reconcile",projectId:PROJECT});
  expect(await w.results()).toHaveLength(60);
  for(const row of (await w.panel.view()).log) expect((row.attempts ?? 0)+(row.retryLimit ?? 0)).toBeLessThanOrEqual(50);
});

test("P19 resumes a partial listing even when the current page has no pending analyses",async()=>{
  const w=project(21);
  await w.enable();
  w.deps.limits={maxPages:1};
  const start={type:"reconcile",projectId:PROJECT};
  await w.consume(start,null);
  expect(w.queued).toEqual([{...start,hop:1}]);
  await w.consume(w.queued.shift(),null);
  await w.consume(w.queued.shift(),null);
  expect(w.queued).toHaveLength(0);
  expect(await w.results()).toHaveLength(21);
  const spent=w.model.calls.length;
  w.jira.touch(w.ids[20],{});
  w.jira.reads.length=0;
  await w.consume(start,null);
  expect(w.queued).toHaveLength(1);
  await w.consume(w.queued.shift(),null);
  await w.consume(w.queued.shift(),null);
  expect(w.queued).toHaveLength(0);
  expect(new Set(w.jira.reads)).toEqual(new Set([w.ids[20]]));
  expect(w.model.calls).toHaveLength(spent);
});

test("P19 runs 1,000 rule-only issues across bounded queue passes and reads only one changed issue again",async()=>{
  const w=project(1000);
  for(const id of w.ids) w.jira.add(id,{sources:[]});
  await w.enable();
  const reconcile=async()=>{
    await w.consume({type:"reconcile",projectId:PROJECT},null);
    let hops=0;
    while(w.queued.length){
      expect(++hops).toBeLessThanOrEqual(8);
      await w.consume(w.queued.shift(),null);
    }
  };
  // A scheduled full check restarts at hop zero after the per-chain bound.
  for(let pass=0;pass<3;pass++) await reconcile();
  expect(await w.results()).toHaveLength(1000);
  expect(new Set(w.jira.reads).size).toBe(1000);
  w.jira.reads.length=0;
  w.jira.touch(w.ids[843],{});
  await reconcile();
  expect(new Set(w.jira.reads)).toEqual(new Set([w.ids[843]]));
  expect(w.model.calls).toHaveLength(0);
},60000);
