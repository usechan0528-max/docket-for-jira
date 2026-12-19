import {reconcileAction,type ActionDeps} from "../src/domain/actions";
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
