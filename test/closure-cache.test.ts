import {expect, test} from "vitest";
import {SharedAnalysis, type Snapshot} from "../src/domain/facts";

const snapshot = (i:number):Snapshot => ({
  installationId:"i",area:"project",scopeId:"p",projectId:"p",
  visibilityKey:"v",issueId:String(i),revision:"1",complete:true
});
const roles = ["QA","PM","Reporter","Tech","Risk"].map(role=>({role,instructions:"1",rules:"1",model:"1"}));

test("5,000 simultaneous snapshots preserve every role result and coalesce duplicate reads",async()=>{
  let processed=0;
  const engine=new SharedAnalysis({
    allow:async()=>true,preprocess:async s=>{processed++;return s.issueId;},
    decide:id=>id,infer:async()=>{throw Error("unexpected inference");}
  });
  const items=Array.from({length:5000},(_,i)=>snapshot(i));
  const results=await Promise.all([...items,items[0]!].map(s=>engine.evaluate(s,roles,0)));
  expect(results.filter(r=>r===null)).toHaveLength(0);
  expect(processed).toBe(5000);
  expect(results.every((r,i)=>r?.length===5 && r.every(v=>v.value===String(i%5000)))).toBe(true);
  await engine.evaluate(items[0]!,roles,0);
  expect(processed).toBe(5001);
});

test("an invalidated pending read cannot replace a newer decision after completion",async()=>{
  let release!:(v:string)=>void;
  const blocked=new Promise<string>(resolve=>{release=resolve;});
  let started!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  let calls=0;
  const engine=new SharedAnalysis({
    allow:async()=>true,preprocess:async()=>{if(++calls===1){started();return blocked;}return "new";},
    decide:v=>v,infer:async()=>{throw Error("unexpected inference");}
  });
  const s=snapshot(0);
  const stale=engine.evaluate(s,roles,0);
  await ready;
  engine.invalidate(s);
  const fresh=await engine.evaluate(s,roles,0);
  release("old");
  expect(await stale).toBeNull();
  expect(fresh?.[0]?.value).toBe("new");
  expect(await engine.evaluate(s,roles,0)).toEqual(fresh);
  expect(calls).toBe(2);
});
