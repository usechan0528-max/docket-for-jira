import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {RevisionStore,schema} from "../dist/forge/storage.js";
import {jiraActionsHost} from "../dist/forge/hosts/jira-actions.js";
import {approvalsHost} from "../dist/forge/hosts/approvals.js";
import {layer,LIMITS} from "./fixtures/policy-scenario.mjs";
import {fakeJira} from "./fixtures/fake-jira.mjs";

for(const scenario of ["recover","cancel","sink failure","revoked","changed","paused"]) test("server-scoped pilot and approval reporting: "+scenario,async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec(schema);
  const revisions=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args),
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const jira=fakeJira(), projectId="22",issueId="31",installationId="site";
  jira.addIssue(issueId,{key:"TEST-1",projectId,version:7});
  const caller={accountId:"owner",installationId,cloudId:"cloud",moduleKey:"docket-global"};
  const layers=[layer("review","project",{},{approvals:{post_comment:{id:"lead",mode:"single",approvers:["lead"]}}})];
  const now=Date.UTC(2026,11,17);
  const events=[];
  const approvals={revisions,reportSink:{submit:async event=>{events.push(event);if(scenario==="sink failure") throw Error("offline");return {status:"submitted"};}},access:actor=>({accountId:actor.accountId,current:()=>true}),ports:{
    clock:{now:()=>now},ids:{next:()=>"request-1"},targets:{currentVersion:async()=>String(jira.issues.get(issueId).version)},
    permissions:{canViewTarget:async()=>"granted",jiraPermission:async()=>"granted",isEligibleApprover:async()=>true},
    policy:{load:async()=>({policy:{layers,rules:[],limits:LIMITS},usage:{jiraWritesInWindow:0,notificationsInWindow:0,ruleRuns:{}}})}
  }};
  const deps={gates:{jiraWrites:true,guardian:false},jira:jira.gateway,revisions,approvals,
    controls:{get:async()=>({installationId,revision:0,stopEpoch:0,scopes:{}})},
    resolver:{resolve:async()=>({projectId,issueKey:"TEST-1"})}};
  const act=input=>jiraActionsHost(deps,caller,input);
  const data=r=>{assert.equal(r.ok,true,r.code);return r.data;};
  const {actionId,draftVersion,payloadHash}=data(await act({action:"draft",idempotencyKey:"new-draft",
    payload:{kind:"comment",issueId,body:"Synthetic check"}}));
  const binding={actionId,draftVersion,payloadHash};
  deps.commentPilot={...binding,installationId,accountId:caller.accountId,projectId,issueId,expiresAt:now+60000};
  const confirm={action:"confirm",...binding,idempotencyKey:"confirm-1",confirmed:true};
  assert.equal((await act({...confirm,commentPilot:deps.commentPilot})).code,"INVALID_INPUT");
  assert.equal((await act(confirm)).code,"APPROVAL_REQUIRED");
  if(scenario==="paused"){
    await revisions.transition({area:"execution",installationId},"ledger",{},()=>({
      state:{safety:{stopped:true,stopEpoch:1}},result:null
    }));
  }
  const originalWrite=revisions.transition.bind(revisions);
  revisions.transition=async(...args)=>{
    const result=await originalWrite(...args);
    if(args[1]==="approvals-v1"){
      if(scenario==="revoked") approvals.ports.permissions.canViewTarget=async()=>"denied";
      if(scenario==="changed") jira.touch(issueId);
    }
    return result;
  };
  const {approval}=data(await act({action:"requestApproval",...binding,idempotencyKey:"approval-1",reason:"Review synthetic note"}));
  if(["paused","revoked","changed"].includes(scenario)){
    assert.deepEqual(events,[]);
    assert.equal(jira.writes.length,0);
    return;
  }
  assert.equal(events.length,1);
  assert.deepEqual(events[0].owner,{installationId,accountId:"owner"});
  assert.deepEqual(events[0].issueKeys,["TEST-1"]);
  assert.equal(events[0].type,"approval_needed");
  assert.equal(events[0].version,approval.version);
  assert.ok(!JSON.stringify(events).includes("Synthetic check"));
  if(scenario!=="recover"){
    const cancellation={action:"cancel",scope:{kind:"project",projectId},requestId:approval.id,
      expectedVersion:approval.version,idempotencyKey:"cancel-one"};
    for(let i=0;i<2;i++) assert.equal(data(await approvalsHost(approvals,caller,cancellation)).status,"cancelled");
    assert.deepEqual(events.map(e=>e.type),["approval_needed","approval_withdrawn"]);
    assert.equal(jira.writes.length,0);
    return;
  }
  let expectedVersion=approval.version;
  for(const accountId of ["owner","lead"]){
    const decision=data(await approvalsHost(approvals,{...caller,accountId},{action:"decide",scope:{kind:"project",projectId},
      requestId:approval.id,decision:"approve",expectedVersion,idempotencyKey:"approve-"+accountId}));
    expectedVersion=decision.version;
  }
  // A control change for a different user must not revoke this scoped pilot.
  let revision=0;
  deps.controls.get=async()=>({installationId,revision:++revision,stopEpoch:revision,scopes:{
    "personal:other":{state:"paused",version:revision}
  }});
  jira.loseNextResponses();
  assert.equal((await act({...confirm,idempotencyKey:"confirm-2"})).code,"RESULT_UNKNOWN");
  const reload=input=>jiraActionsHost({...deps,gates:{jiraWrites:false,guardian:false}},caller,input);
  assert.equal(data(await reload({action:"pending"})).length,1);
  assert.equal(data(await reload({action:"reconcile",actionId,draftVersion})).status,"succeeded");
  assert.deepEqual(data(await reload({action:"pending"})),[]);
  assert.equal(jira.writes.length,1);
  assert.equal(events.length,1);
});
