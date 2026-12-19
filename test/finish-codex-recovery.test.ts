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
