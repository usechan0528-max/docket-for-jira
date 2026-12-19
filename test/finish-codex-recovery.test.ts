import {reconcileAction,type ActionDeps} from "../src/domain/actions";
import {jiraActionsHost,type JiraActionsHostDeps} from "../src/forge/hosts/jira-actions";
import {expect,test} from "vitest";
import {trackPending} from "../src/forge/pending-actions";

const draft={actionId:"a",draftVersion:1,payloadHash:"hash"};
test("recovery index keeps only opaque references and prevents parallel duplicate drafts",()=>{
  const input={...draft,body:"private"};
  const first=trackPending([],input);
  expect(first).toEqual([draft]);
  expect(trackPending(first,draft)).toEqual(first);
  expect(()=>trackPending(first,{...draft,actionId:"b"})).toThrow();
  expect(trackPending(first,draft,true)).toEqual([]);
});

test("unknown create permission prevents marker lookup after refresh",async()=>{
  let lookups=0;
  const caller={accountId:"me",installationId:"site",actor:"user" as const};
  const record={...caller,actionId:"convert:t",draftVersion:1,kind:"create_issue",dispatchId:"marker",
    target:{type:"project",projectId:"22"},status:"unknown"};
  const deps={store:{read:async()=>({record,version:1}),write:async()=>true},clock:{now:()=>new Date().toISOString()},
    jira:{asUser:()=>({readTarget:async()=>({}),hasPermission:async()=>null,
      findDispatch:async()=>{lookups++;return {found:true,resultId:"123"};}})}} as unknown as ActionDeps;
  expect(await reconcileAction({caller,actionId:"convert:t",draftVersion:1},deps)).toMatchObject({ok:false});
  expect(lookups).toBe(0);
});

test("a refreshed inbox rechecks owner and Jira permission before returning even a count",async()=>{
  let allowed:boolean|null=true;
  const caller={installationId:"site",accountId:"me",cloudId:"c",moduleKey:"docket-global"};
  const stored={...draft,installationId:"site",ownerAccountId:"me",updatedAt:"2026-01-01",
    payload:{kind:"comment",issueId:"123",body:"private text"}};
  const deps={
    revisions:{read:async(_scope:unknown,key:string)=>({value:key==="jira-actions:pending"?[draft]:stored})},
    dispatches:()=>({read:async()=>({record:{dispatchId:"marker",accountId:"me",status:"unknown"}})}),
    jira:{asUser:()=>({readTarget:async()=>({}),hasPermission:async()=>allowed})}
  } as unknown as JiraActionsHostDeps;
  const list=(accountId="me")=>jiraActionsHost(deps,{...caller,accountId},{action:"pending"});
  expect(await list()).toEqual({ok:true,data:[{actionId:"a",draftVersion:1,kind:"comment",updatedAt:"2026-01-01"}]});
  expect(await list("other")).toEqual({ok:true,data:[]});
  allowed=null;
  expect(await list()).toMatchObject({ok:false,code:"RESULT_UNKNOWN"});
  allowed=false;
  expect(await list()).toEqual({ok:true,data:[]});
});
