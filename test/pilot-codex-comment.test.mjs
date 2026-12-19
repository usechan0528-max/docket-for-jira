import test from "node:test";
import assert from "node:assert/strict";
import {executeAction,hashPayload,reconcileAction} from "../dist/domain/actions/index.js";
import {fakeJira,caller,fakeClock,fakePolicy,fakeApprovals,fakeSafety,memoryStore} from "./fixtures/fake-jira.mjs";

function setup(){
  const jira=fakeJira(), user=caller(), clock=fakeClock(), approvals=fakeApprovals(), safety=fakeSafety();
  jira.addIssue("31",{key:"TEST-1",projectId:"22",version:7});
  const payload={kind:"comment",issueId:"31",body:"Synthetic review note"};
  const binding={actionId:"pilot-1",draftVersion:1,payloadHash:hashPayload(payload)};
  const draft={...binding,installationId:user.installationId,ownerAccountId:user.accountId,
    payload,proposedBy:"user",sourceVersion:"7"};
  const grant={...binding,installationId:user.installationId,accountId:user.accountId,projectId:"22",issueId:"31",
    expiresAt:Date.parse(clock.now())+60000,currentProject:async()=>jira.issues.get("31").projectId};
  const deps={jira:jira.gateway,clock,approvals,safety,store:memoryStore(),policy:fakePolicy(),commentPilot:grant};
  approvals.grant(draft.actionId,1,draft.payloadHash);
  const submit=(extra={})=>executeAction({caller:user,draft,confirmation:{...binding,confirmed:true,idempotencyKey:"pilot-key",...extra}},deps);
  return {jira,submit,deps,grant,draft,user};
}

test("the pilot binding narrows a confirmed comment to one installation, account, project, issue and reviewed revision",async()=>{
  for(const patch of [{installationId:"other"},{accountId:"other"},{projectId:"99"},{issueId:"32"},
    {actionId:"different"},{draftVersion:2},{payloadHash:"other"},{expiresAt:0},{currentProject:async()=>null}]){
    const {grant,submit,jira}=setup();
    Object.assign(grant,patch);
    assert.equal((await submit()).ok,false);
    assert.equal(jira.writes.length,0);
  }
});
test("no comment without confirmation, valid approval and a current version",async()=>{
  for(const mode of ["unconfirmed","revoked","stale","stopped","automatic"]){
    const {deps,submit,jira}=setup();
    if(mode==="revoked") deps.approvals.revoke("pilot-1",1);
    if(mode==="stale") jira.touch("31");
    if(mode==="stopped") deps.safety.state.stopped=true;
    if(mode==="automatic") deps.policy.modes.comment="automatic";
    assert.equal((await submit({confirmed:mode!=="unconfirmed"})).ok,false,mode);
    assert.equal(jira.writes.length,0);
  }
});
test("a move, edit, revoked permission or expired grant during admission blocks dispatch",async()=>{
  for(const mode of ["move","edit","permission","expire","approval"]){
    const {deps,submit,jira,user}=setup();
    deps.safety.admit=async()=>{
      if(mode==="move") jira.issues.get("31").projectId="99";
      if(mode==="edit") jira.touch("31");
      if(mode==="permission") jira.setPermission(user.accountId,"comment",{type:"issue",issueId:"31"},null);
      if(mode==="expire") deps.clock.advance(60000);
      if(mode==="approval") deps.approvals.revoke("pilot-1",1);
      return {ok:true};
    };
    assert.equal((await submit()).ok,false,mode);
    assert.equal(jira.writes.length,0);
  }
});
test("two confirmations and a lost reply lead to one write and marker recovery",async()=>{
  const {deps,submit,jira,user}=setup();
  jira.loseNextResponses();
  await Promise.all([submit(),submit({idempotencyKey:"second"})]);
  assert.equal(jira.writes.length,1);
  assert.equal(jira.writes[0].accountId,user.accountId);
  assert.equal((await submit()).code,"WRITE_UNKNOWN");
  const result=await reconcileAction({caller:user,actionId:"pilot-1",draftVersion:1},deps);
  assert.equal(result.ok,true);
  assert.equal(jira.writes.length,1);
});
test("a replacement approval cannot take over a claimed comment",async()=>{
  const {deps,submit,jira}=setup();
  deps.safety.admit=async()=>{
    deps.approvals.verify=async()=>({valid:true,approvalId:"replacement"});
    return {ok:true};
  };
  assert.equal((await submit()).code,"APPROVAL_REQUIRED");
  assert.equal(jira.writes.length,0);
});
test("an incomplete approval response never authorizes a pilot",async()=>{
  const {deps,submit,jira}=setup();
  deps.approvals.verify=async()=>({valid:true});
  assert.equal((await submit()).code,"APPROVAL_REQUIRED");
  assert.equal(jira.writes.length,0);
});
