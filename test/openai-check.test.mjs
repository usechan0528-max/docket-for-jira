import test from "node:test";
import assert from "node:assert/strict";
import { verifyAnalysis, reserveAttempt } from "../dist/forge/openai-check.js";

const issue = {key:"DEMO-1",id:"22",fields:{project:{id:"11"},summary:"Docket QA – Completion Check",
  status:{name:"미해결"},description:"private",comment:"hidden"}};
function fixture(){
  const calls=[];
  const ports={issueId:"22",projectId:"11",read:async()=>issue,epoch:async()=>0,
    reserve:async()=>calls.push("reserve"),send:async body=>{
      calls.push(body);
      return {status:"completed",usage:{input_tokens:250,output_tokens:45},
        output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({
          completed:false,approvalEvidence:false,missing:"acceptance_evidence"})}]}]};
    }};
  return {calls,ports};
}

test("manual check sends only the approved synthetic fields and meters one response",async()=>{
  const {ports,calls}=fixture();
  const result=await verifyAnalysis(ports);
  assert.equal(result.missing,"acceptance_evidence");
  assert.equal(result.input,250);
  assert.equal(calls.length,2);
  assert.equal(calls[0],"reserve");
  assert.equal(calls[1].store,false);
  assert.equal(calls[1].model,"gpt-6.2-sol");
  assert.equal(calls[1].reasoning.effort,"low");
  assert.equal(calls[1].max_output_tokens,256);
  assert.deepEqual(JSON.parse(calls[1].input),{title:issue.fields.summary,status:"미해결"});
  assert.doesNotMatch(JSON.stringify(calls[1]),/private|hidden|DEMO-1/);
});

test("changed source, lost access and stop block dispatch or disclosure",async()=>{
  for(const change of [{issueId:"23"},{projectId:"12"},{epoch:async()=>null},
      {read:async()=>({...issue,fields:{...issue.fields,summary:"other"}})}]){
    const {ports,calls}=fixture();
    await assert.rejects(verifyAnalysis({...ports,...change}));
    assert.equal(calls.length,0);
  }
  const {ports,calls}=fixture();
  await assert.rejects(verifyAnalysis({...ports,read:async()=>calls.length===2?null:issue}));
  await assert.rejects(verifyAnalysis({...ports,send:async()=>({status:"incomplete"})}));
  const bad=await ports.send({});
  bad.output[0].content[0].text='{"completed":true,"approvalEvidence":true,"missing":"acceptance_evidence"}';
  await assert.rejects(verifyAnalysis({...ports,send:async()=>bad}));
});

test("three attempts exhaust the shared cap even on transport failure",()=>{
  assert.equal(reserveAttempt(2),3);
  for(const n of [3,-1,0.5,NaN])assert.throws(()=>reserveAttempt(n));
});
