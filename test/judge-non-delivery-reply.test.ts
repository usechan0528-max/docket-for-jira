import {expect,test} from "vitest";
import {extractShared} from "../src/forge/shared-evidence";

// Judge install verification (KAN-3, Production major 4): the request "Please share the QA results."
// followed by "No QA results are provided." was shown as fulfilled by both judging models.
// The reviewer path uses the shared extraction instruction, which must carry the same
// non-delivery rule as the standard path (see non-delivery-reply.test.ts), and must not
// depend on the model obeying it.
const requester="acct-requester", responder="acct-responder";
const source=(id:string,authorId:string,text:string,mentions:string[]=[],references:string[]=[])=>
  ({id,revision:"1",authorId,createdAt:"2026-12-20T05:00:00.000Z",text,mentions,references});
const thread=(reply:string,references:string[]=[],request="@["+responder+"] Please share the QA results.")=>({
  issueKey:"KAN-3",policyVersion:"policy-1",
  sources:[source("c1",requester,request,[responder]),source("c2",responder,reply,[],references)]});
// The model claims fulfillment for whatever the responder wrote.
const eager=(reply:string,kind="answer",outcome="answered",ref:number|null=null)=>async(_system:string,data:string)=>{
  const request=(JSON.parse(data) as {sources:{text:string}[]}).sources[0]!.text;
  return JSON.stringify({candidates:[[0,request,kind,"single",[1],"QA results"]],
    claims:[[1,reply,0,"fulfillment",outcome,...(ref===null?[]:[ref])]]});
};

test("the shared extraction instruction keeps a reply that reports the item as absent out of fulfillment",async()=>{
  let system="";
  await extractShared({sources:[]} as unknown as Parameters<typeof extractShared>[0],async instruction=>{
    system=instruction;
    return JSON.stringify({candidates:[],claims:[]});
  }).catch(()=>undefined);
  expect(system).toMatch(/not provided, missing or unavailable is acknowledgement, never fulfillment or rejection/);
});

test.each([
  "No QA results are provided.",
  "The QA results are not available yet.",
  "QA results have not been shared.",
  "The QA results are still missing.",
  "QA results are unavailable.",
  "We don't have the QA results.",
  "QA 결과를 아직 받지 못했습니다."
])("a model fulfillment claim for the non-delivery reply %j is recorded as acknowledgement",async reply=>{
  const value=await extractShared(thread(reply),eager(reply));
  expect(value.claims).toEqual([expect.objectContaining({sourceId:"c2",quote:reply,relation:"acknowledgement"})]);
  expect(value.claims[0]).not.toHaveProperty("outcome");
});

test.each([
  "QA results are attached.",
  "All 42 QA cases passed. No defects are open.",
  "Here are the QA results: nothing is missing from the checklist."
])("a delivering reply %j stays a fulfillment",async reply=>{
  const value=await extractShared(thread(reply),eager(reply));
  expect(value.claims).toEqual([expect.objectContaining({relation:"fulfillment",outcome:"answered"})]);
});

test("a reply that carries the requested reference stays a fulfillment even when it mentions a gap",async()=>{
  const reply="The load results are not available, but the QA results are attached.";
  const value=await extractShared(thread(reply,["attachment:10001"]),eager(reply,"delivery","provided",0));
  expect(value.claims).toEqual([expect.objectContaining({relation:"fulfillment",reference:"attachment:10001"})]);
});

test("an explicit approval is unaffected by the non-delivery guard",async()=>{
  const value=await extractShared(thread("Approved.",[],"@["+responder+"] Please approve the deployment."),
    eager("Approved.","approval","approved"));
  expect(value.claims).toEqual([expect.objectContaining({relation:"fulfillment",outcome:"approved"})]);
});
