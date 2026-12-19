import {afterEach,expect,test,vi} from "vitest";
import {createHash} from "node:crypto";
import {workflowRuntime} from "../src/forge/workflow-runtime";
import type {Job} from "../src/domain/runs";
const sdk=vi.hoisted(()=>({list:vi.fn(),chat:vi.fn()}));
vi.mock("../src/forge/anthropic",()=>sdk);
const actor={installationId:"site",accountId:"owner"};
const scope={area:"personal" as const,installationId:"site",ownerId:"owner"};
const location={scopeKey:"key",roomId:"room",messageId:"msg"};
const root=createHash("sha256").update(JSON.stringify(["site","owner","team","room","msg"])).digest("hex");
const sourceId="message:"+root;
const job:Job={callId:"c",kind:"model",rootTaskId:root,taskId:root,teamId:"team",target:"qa",
  runId:"r",skillRunId:"s",agentRunId:"a",path:["qa"],action:"review",sourceRefs:[sourceId],
  inputVersion:"1",deadline:Date.now()+100000,stopEpoch:0};
const facts=[{sourceId,text:"Check build"}];
const policy={externalTransfer:"anthropic",...actor,teamId:"team",area:"personal",roomId:"room",targets:["qa"],expiresAt:Date.now()+60000,
  model:"claude-approved",inputRate:1,outputRate:2,maxInputTokens:1024,maxOutputTokens:64,
  dailyCost:5000,dailyCalls:10,rootCost:2500,rootCalls:2,allowDraft:false};
const enable=(patch={})=>vi.stubEnv("DOCKET_MODEL_GRANT",JSON.stringify({...policy,...patch}));
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
test("report scheduling honors only trusted time settings and never grants draft authority",async()=>{
  const schedule={offsetMinutes:540,quiet:{startMinute:1320,endMinute:420},
    urgentOverride:true,reminderMs:60000,escalateAfterMs:300000,snoozeUntil:123456};
  enable({reportSchedule:schedule});
  const runtime=await workflowRuntime(actor,location,scope);
  expect(runtime?.reports).toEqual({...schedule,allowDraft:false});
  enable();
  expect(runtime?.current()).toBe(false);
  expect((await workflowRuntime(actor,location,scope))?.reports).toEqual({allowDraft:false,offsetMinutes:0});
  for (const reportSchedule of [{allowDraft:true},{offsetMinutes:841},{offsetMinutes:-841},
    {quiet:{startMinute:0,endMinute:1440}},{reminderMs:-1},{snoozeUntil:1.5},{escalateAfterMs:-1}]) {
    enable({reportSchedule});
    expect(await workflowRuntime(actor,location,scope)).toBeNull();
  }
  expect(sdk.list).not.toHaveBeenCalled();
  expect(sdk.chat).not.toHaveBeenCalled();
});
test("no paid capability without an exact unexpired policy, owner, room and quote",async()=>{
  for(const patch of [{externalTransfer:undefined},{inputRate:0},{expiresAt:0},{inputRate:null},{installationId:"foreign"},{roomId:"other"},{accountId:"other"},
    {inputRate:0,outputRate:0},{rootCost:1},{unknown:true}]){
    enable(patch);
    expect(await workflowRuntime(actor,location,scope)).toBeNull();
  }
  enable();
  expect(await workflowRuntime(actor,location,{...scope,ownerId:"other"})).toBeNull();
  expect(sdk.list).not.toHaveBeenCalled();
});
test("read-only authority binds the original source and ledger scopes and fences revocation",async()=>{
  enable();
  sdk.list.mockResolvedValue({models:[{model:"claude-approved",status:"active"}]});
  const runtime=(await workflowRuntime(actor,location,scope))!;
  expect(await runtime.authority({...job,target:"pm"},facts)).toBeNull();
  expect(await runtime.authority({...job,rootTaskId:"other"},facts)).toBeNull();
  expect(await runtime.authority(job,[{sourceId:"foreign",text:"secret"}])).toBeNull();
  const prior="run:"+"1".repeat(64);
  const chain={...job,sourceRefs:[sourceId,prior]};
  expect(await runtime.authority(chain,[...facts,{sourceId:prior,text:"Prior result"}])).toBeTruthy();
  expect(await runtime.authority(chain,[...facts,{sourceId:"run:foreign",text:"Wrong"}])).toBeNull();
  const permission=(await runtime.authority(job,facts))!;
  expect(permission.maxCost).toBe(1152);
  expect(permission.limits.map(l=>l.scope)).toEqual(expect.arrayContaining(["installation","root:"+root,"team:team","agent:qa"]));
  sdk.chat.mockResolvedValue({usage:{input_tokens:60,output_tokens:15},choices:[{finish_reason:"stop",
    message:{role:"assistant",content:JSON.stringify({sourceIds:[sourceId],conclusion:"Pending",uncertainty:"Unverified",nextAction:"Review"})}}]});
  const meter=vi.fn();
  expect(await permission.execute(undefined,meter)).toMatchObject({cost:90,result:{sourceIds:[sourceId]}});
  expect(meter).toHaveBeenCalledWith({model:"claude-approved",inputTokens:60,outputTokens:15});
  enable({dailyCalls:1});
  expect(permission.current()).toBe(false);
  expect((await permission.execute()).result).toBeNull();
  expect(sdk.chat).toHaveBeenCalledTimes(1);
});

test("release prompts reject tool outputs and retain usage on invalid JSON",async()=>{
  const {reviewCompletion}=await import("../src/forge/model");
  const selected={model:"claude-approved",mode:"Standard" as const,inputRate:1,outputRate:2,
    maxInputTokens:5000,maxOutputTokens:64,maxCost:5128};
  const record=vi.fn();
  sdk.chat.mockResolvedValue({usage:{input_tokens:125,output_tokens:5},choices:[{finish_reason:"stop",
    message:{role:"assistant",content:"not JSON",tool_calls:[{}]}}]});
  await expect(reviewCompletion(selected,"qa",{sources:[]},record)).rejects.toThrow();
  expect(record).toHaveBeenCalledWith({model:"claude-approved",inputTokens:125,outputTokens:5});
  sdk.chat.mockResolvedValue({choices:[{finish_reason:"stop",message:{role:"assistant",content:"{}"}}]});
  await expect(reviewCompletion(selected,"pm",{},record)).rejects.toThrow();
  expect(record).toHaveBeenCalledTimes(1);
});

test("an absent model never borrows a provider or a price from another grant",async()=>{
  enable({model:undefined});
  expect(await workflowRuntime(actor,location,scope)).toBeNull();
  expect(sdk.list).not.toHaveBeenCalled();
  expect(sdk.chat).not.toHaveBeenCalled();
});
