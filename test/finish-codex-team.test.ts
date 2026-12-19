import {DatabaseSync} from "node:sqlite";
import {test,expect} from "vitest";
import {approvalsHost,type ApprovalsHostDeps} from "../src/forge/hosts/approvals";
import {RevisionStore,schema} from "../src/forge/storage";
import {FIRST_INTEGRATION_LAYER} from "../src/domain/policy";

test("team requests copy only server-read text and require a separate approval",async()=>{
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as never,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const caller={installationId:"site",accountId:"me",projectId:"22",moduleKey:"docket-project",cloudId:"c"};
  const deps:ApprovalsHostDeps={revisions,access:()=>({accountId:"me",current:()=>true}),
    teamMessage:async()=>({text:"Verified source",evidence:{sourceId:"message:m",revision:"r"}}),
    ports:{clock:{now:()=>1000},ids:{next:()=>"approval"},targets:{currentVersion:async()=>"project"},
      permissions:{canViewTarget:async()=>"granted",jiraPermission:async()=>"granted",isEligibleApprover:async()=>true},
      policy:{load:async()=>({policy:{layers:[FIRST_INTEGRATION_LAYER],rules:[],limits:{
        maxJiraWritesPerWindow:0,maxNotificationsPerWindow:0}},usage:{jiraWritesInWindow:0,notificationsInWindow:0,ruleRuns:{}}})}}};
  const input={action:"requestTeamMemory",roomId:"room",messageId:"m",idempotencyKey:"test-request",confirmed:true};
  expect(await approvalsHost(deps,caller,{...input,text:"untrusted"})).toMatchObject({ok:false});
  expect(await approvalsHost(deps,caller,input)).toMatchObject({ok:true,data:{visibility:"team",status:"pending",
    diff:[{after:"Verified source"}]}});
  db.close();
});
