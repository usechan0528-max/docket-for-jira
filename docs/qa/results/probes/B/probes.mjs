import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const load = path => import(pathToFileURL(resolve(path)).href);
const {policy,ctx,layer,MINA,JIN} = await load('test/fixtures/policy-scenario.mjs');
const {decideAction,LEADER_PRESETS}=await load('dist/domain/policy/index.js');
const {approvalHandlers}=await load('dist/domain/approvals/index.js');
const {minaAgent,minaUser,jinUser,draft,key,harness}=await load('test/fixtures/approval-scenario.mjs');
const ok = r => {assert.equal(r.ok,true,JSON.stringify(r));return r.value};
test('001/002/003/040 deny at skill and project boundaries',()=>{
 for(const a of ['analyze','post_comment','create_issue','change_assignee'])
   assert.equal(decideAction(policy(),ctx(a)).outcome,a==='analyze'?'allow':'require_approval');
 for(const a of ['delete_issue','change_permission','approve_on_behalf'])
   assert.equal(decideAction(policy(),ctx(a)).code,'ACTION_FORBIDDEN');
 const leader={preset:'director',delegatedActions:['post_comment']};
 const deny=decideAction(policy([layer('stop-skill','skill',{post_comment:'disabled'})]),ctx('post_comment',{leader}));
 assert.equal(deny.outcome,'deny'); assert.ok(deny.appliedRules.some(r=>r.id==='stop-skill'));
 for(const preset of Object.keys(LEADER_PRESETS)){
   const via={leader:{...leader,preset}};
   const rules=policy([layer('proj','project',{post_comment:'disabled'})]);
   assert.equal(decideAction(rules,ctx('post_comment',via)).outcome,'deny');
   assert.equal(decideAction(rules,ctx('analyze',via)).outcome,'allow');
 }
});
test('004 three surfaces agree on date and immutable approval fields',async()=>{
 const api=approvalHandlers(harness().ports);
 const created=ok(await api.create(minaAgent,draft({action:'change_due',before:{due:'2026-12-17'},after:{due:'2026-12-18'}})));
 for(const f of [{filter:'awaiting_me'},{taskId:'task-7'},{conversationId:'conv-3'}]){
  const v=ok(await api.list(minaUser,f)).items[0];
  assert.deepEqual(v.diff,[{field:'due',before:'2026-12-17',after:'2026-12-18'}]);
  for(const k of ['id','changeHash','expiresAt'])assert.equal(v[k],created[k]);
 }
});
test('007 priority revision invalidates original hash and votes',async()=>{
 const api=approvalHandlers(harness({layers:[layer('proj','project',{}, {approvals:{change_priority:{id:'lead',mode:'single',approvers:[JIN]}}})]}).ports);
 let v=ok(await api.create(minaAgent,draft({action:'change_priority',before:{priority:'Medium'},after:{priority:'High'}})));
 const hash=v.changeHash;
 for(const [actor,decision] of [[minaUser,'approve'],[jinUser,'request_changes']])
   v=ok(await api.decide(actor,{requestId:v.id,decision,expectedVersion:v.version,idempotencyKey:key(),comment:'Change priority'}));
 v=ok(await api.revise(minaAgent,{requestId:v.id,expectedVersion:v.version,idempotencyKey:key(),after:{priority:'Low'}}));
 assert.notEqual(v.changeHash,hash);assert.equal(v.status,'pending');
 assert.ok(v.requirements.every(x=>!x.approvedBy.length));
});
test('022 end of pages, old issue and duplicate events',async()=>{
 const {ProjectRuntime,MemoryResultStore}=await load('dist/forge/project/index.js');
 const {at,comment,JIN,SCRIPT,scriptedModel,fakeBudget,POLICY}=await load('test/fixtures/request-scenario.mjs');
 const {fakeProjectJira,fakeClock}=await load('test/fixtures/project-jira.mjs');
 for(const n of [25,26]){
  const jira=fakeProjectJira('PAY',{pageSize:10}),store=new MemoryResultStore(),model=scriptedModel(SCRIPT);
  const runtime=new ProjectRuntime({projectId:'PAY',installationId:'install-1',jira,store,interpreter:model,budget:fakeBudget(),policy:POLICY,clock:fakeClock(at('10:00')).now});
  const old=new Date(Date.parse(at('10:00'))-60*86400000).toISOString();
  for(let i=1;i<=n;i++){
   const id='OPS-'+i,note=comment('N'+i,id,'09:00',JIN,'Build note '+i);
   jira.add(id,i===n?{category:'done',updatedAt:old,sources:[{...note,createdAt:old}]}:{category:'indeterminate',sources:[note]});
  }
  runtime.enable();await runtime.reconcile();await runtime.runPending({max:n});
  const before=await store.list();
  assert.equal(new Set(before.map(r=>r.assessment.issueId)).size,n);
  const last='OPS-'+n;assert.ok(before.some(r=>r.assessment.issueId===last));
  await runtime.reconcile();await runtime.runPending({max:n});
  assert.equal(model.calls.length,n);assert.deepEqual(await store.list(),before);
 }
});
test('033 Guardian reserves the quoted cost only at the threshold or above',async()=>{
 const {Guardian,resolvePolicy}=await load('dist/domain/guardian/index.js');
 const {fakeBudget,fakeReviewer,incident,deps,installationPolicy,PROJECT_A}=await load('test/fixtures/guardian-scenario.mjs');
 for(const balance of [9,10,11]){
  const reviewer=fakeReviewer({quote:10,actualCost:10}),budget=fakeBudget(),reserve=budget.reserve;
  budget.reserve=req=>{budget.setAllow(req.maxCost<=balance);return reserve(req)};
  const g=new Guardian(deps({reviewer,budget}));
  await g.reviewIncident(incident(),resolvePolicy(installationPolicy(),null,PROJECT_A));
  assert.equal(reviewer.calls.length,Number(balance>=10));assert.equal(budget.reservations.length,reviewer.calls.length);
  assert.ok(budget.settled.reduce((a,b)=>a+b.actualCost,0)<=balance);
 }
});
test('039 four personal task modes and owner boundary',async()=>{
 const {setup,mutation,ok,minaCtx,alexCtx,scopeOf,PM,QA,COACH}=await load('test/fixtures/workspace-scenario.mjs');
 const {ws}=setup();
 ok(await ws.setDefaultTeam(minaCtx,mutation({teamId:PM.teamId})));
 for(const [config,allow] of [[{mode:'none'},[]],[{mode:'default_team'},[PM,QA]],[{mode:'teams',teamIds:[COACH.teamId]},[COACH]],[{mode:'agents',agentIds:[QA.agentId]},[QA]]]){
  const task=ok(await ws.createTask(minaCtx,mutation({title:'Duplicate title'})));
  ok(await ws.setTaskAccess(minaCtx,mutation({taskId:task.id,...config},task.version)));
  for(const agent of [PM,QA,COACH])assert.equal((await ws.ai.decide(scopeOf(minaCtx),agent,task.id)).allowed,allow.includes(agent));
 }
 assert.equal(ok(await ws.listTasks(minaCtx,{requestId:'one'})).items.length,4);
 assert.equal(ok(await ws.listTasks(alexCtx,{requestId:'two'})).items.length,0);
});
test('006 two named people including the requester',async()=>{
 const {ALEX}=await load('test/fixtures/policy-scenario.mjs');
 const {alexUser}=await load('test/fixtures/approval-scenario.mjs');
 const results=[];
 for(const mode of ['all','any','sequential']){
  const api=approvalHandlers(harness({layers:[layer('project','project',{}, {approvals:{post_comment:{id:'group',mode,approvers:[MINA,ALEX]}}})]}).ports);
  let v=ok(await api.create(minaAgent,draft()));
  for(const actor of [alexUser,minaUser,alexUser]){
    if(v.status==='approved')break;
    const result=await api.decide(actor,{requestId:v.id,decision:'approve',expectedVersion:v.version,idempotencyKey:key()});
    if(result.ok)v=result.value;
    const group=v.requirements.find(r=>r.id==='group');
    if(actor===alexUser && v.status!=='approved'){
      assert.equal(group.satisfied,mode==='any');
      assert.equal(v.requirements.find(r=>r.id==='default').satisfied,false);
      assert.deepEqual(group.approvedBy,mode==='sequential'?[]:[ALEX]);
    }
    if(v.status==='approved')assert.equal(group.approvedBy.length,mode==='any'?1:2);
    results.push(mode+':'+(result.ok?v.status:result.code));
  }
 }
 console.log(results);
 assert.deepEqual(results,['all:pending','all:approved','any:pending','any:approved','sequential:NOT_YOUR_TURN','sequential:pending','sequential:approved']);
});
