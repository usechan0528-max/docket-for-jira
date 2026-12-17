import { test, expect, vi } from "vitest";
import { SharedAnalysis, type Snapshot } from "../src/domain/facts";
const base: Snapshot = { installationId:"a",projectId:"p",area:"project",scopeId:"p",
  visibilityKey:"acl-a",issueId:"0",revision:"1",dueAt:5,complete:true };
const roles = ["QA","PM","Reporter","Tech","Risk"].map(role=>({
  role, instructions:"1", rules:"1", model:"auto"
}));
function fixture() {
  const preprocess = vi.fn(async (s:Snapshot)=>({issue:s.issueId, revision:s.revision}));
  const infer = vi.fn(async ()=>"proposal");
  const allow = vi.fn(async (_: Snapshot)=>true);
  const decide = vi.fn((_facts:unknown, _role:unknown, overdue:boolean):string|null=>overdue?"late":"known");
  const engine = new SharedAnalysis({preprocess,decide,infer,allow});
  return {engine,preprocess,infer,allow,decide};
}
test("1000 issues and five roles process facts once and do not call models",async()=>{
  const {engine,preprocess,infer,decide} = fixture();
  const issues = Array.from({length:1000},(_,i)=>({...base,issueId:String(i)}));
  await Promise.all(issues.map(s=>engine.evaluate(s,roles,0)));
  expect(preprocess).toHaveBeenCalledTimes(1000);
  expect(decide).toHaveBeenCalledTimes(5000);
  await Promise.all(issues.map(s=>engine.evaluate(s.issueId==="8"?{...s,revision:"2"}:s,roles,0)));
  expect(preprocess).toHaveBeenCalledTimes(1001);
  expect(decide).toHaveBeenCalledTimes(5005);
  expect(infer).not.toHaveBeenCalled();
});
test("parallel analysis coalesces, partitions authorization and invalidates only affected decisions",async()=>{
  const {engine,preprocess,decide,infer} = fixture();
  decide.mockReturnValue(null);
  await Promise.all([engine.evaluate(base,roles,0),engine.evaluate(base,roles,0)]);
  expect(preprocess).toHaveBeenCalledTimes(1);
  expect(infer).toHaveBeenCalledTimes(5);
  await engine.evaluate(base,[{...roles[0]!,rules:"changed"}],0);
  expect(infer).toHaveBeenCalledTimes(6);
  await engine.evaluate({...base,visibilityKey:"other"},roles,0);
  await engine.evaluate({...base,area:"personal",scopeId:"u"},roles,0);
  expect(preprocess).toHaveBeenCalledTimes(3);
  engine.invalidate(base);
  await engine.evaluate(base,roles,0);
  expect(preprocess).toHaveBeenCalledTimes(4);
});
test("deadline, incomplete collection, revoked access and stale in-flight work cannot leak results",async()=>{
  const {engine,allow,preprocess} = fixture();
  expect((await engine.evaluate(base,roles,4))?.[0]?.value).toBe("known");
  expect((await engine.evaluate(base,roles,5))?.[0]?.value).toBe("late");
  expect(preprocess).toHaveBeenCalledTimes(1);
  expect(await engine.evaluate({...base,complete:false},roles,6)).toBeNull();
  allow.mockResolvedValue(false);
  expect(await engine.evaluate(base,roles,6)).toBeNull();
  allow.mockResolvedValue(true);
  preprocess.mockImplementationOnce(async s=>{
    engine.invalidate(s);
    return {issue:s.issueId, revision:s.revision};
  });
  expect(await engine.evaluate(base,roles,7)).toBeNull();
});
