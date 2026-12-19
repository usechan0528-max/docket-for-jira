import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {RevisionStore,schema} from "../dist/forge/storage.js";
import {jiraActionsHost} from "../dist/forge/hosts/jira-actions.js";
import {approvalsHost} from "../dist/forge/hosts/approvals.js";
import {layer,LIMITS} from "./fixtures/policy-scenario.mjs";
import {fakeJira} from "./fixtures/fake-jira.mjs";

test("a server-scoped pilot consumes one approved draft and recovers its marker after reload",async t=>{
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
  const approvals={revisions,access:actor=>({accountId:actor.accountId,current:()=>true}),ports:{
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
  const {approval}=data(await act({action:"requestApproval",...binding,idempotencyKey:"approval-1",reason:"Review synthetic note"}));
  let expectedVersion=approval.version;
  for(const accountId of ["owner","lead"]){
    const decision=data(await approvalsHost(approvals,{...caller,accountId},{action:"decide",scope:{kind:"project",projectId},
      requestId:approval.id,decision:"approve",expectedVersion,idempotencyKey:"approve-"+accountId}));
    expectedVersion=decision.version;
  }
  jira.loseNextResponses();
  assert.equal((await act({...confirm,idempotencyKey:"confirm-2"})).code,"RESULT_UNKNOWN");
  const reload=input=>jiraActionsHost({...deps,gates:{jiraWrites:false,guardian:false}},caller,input);
  assert.equal(data(await reload({action:"pending"})).length,1);
  assert.equal(data(await reload({action:"reconcile",actionId,draftVersion})).status,"succeeded");
  assert.deepEqual(data(await reload({action:"pending"})),[]);
  assert.equal(jira.writes.length,1);
});
