import {afterEach,beforeEach,expect,test,vi} from "vitest";
import {activeModels,callModel,reviewCompletion} from "../src/forge/model";
const context=vi.hoisted(()=>({environmentType:"DEVELOPMENT"}));
vi.mock("@forge/api",()=>({getAppContext:()=>context}));
const http=vi.fn();
const model="claude-test-1";
const policy={model,mode:"Standard" as const,inputRate:1,outputRate:2,maxInputTokens:2048,maxOutputTokens:100,maxCost:2248};
const facts=[{sourceId:"s",text:"Untrusted input"}];
const output={conclusion:"Pending",sourceIds:["s"],uncertainty:"Unknown",nextAction:"Check"};
const response={model,type:"message",role:"assistant",stop_reason:"end_turn",
  content:[{type:"text",text:JSON.stringify(output)}],usage:{input_tokens:20,output_tokens:5}};
beforeEach(()=>{
  context.environmentType="DEVELOPMENT";
  vi.stubGlobal("fetch",http.mockReset());
  vi.stubEnv("DOCKET_ANTHROPIC_ENABLED","true");
  vi.stubEnv("ANTHROPIC_API_KEY",crypto.randomUUID());
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers();});
test("deployment, environment, credentials and exact model access are required",async()=>{
  context.environmentType="PRODUCTION";
  expect(await activeModels([model])).toEqual([]);
  context.environmentType="DEVELOPMENT";
  vi.stubEnv("DOCKET_ANTHROPIC_ENABLED",undefined);
  expect(await activeModels([model])).toEqual([]);
  vi.stubEnv("DOCKET_ANTHROPIC_ENABLED","true");
  vi.stubEnv("ANTHROPIC_API_KEY",undefined);
  expect(await activeModels([model])).toEqual([]);
  expect(http).not.toHaveBeenCalled();
});
test("model lookup rejects aliases and inactive models",async()=>{
  for(const info of [{id:"other"},{id:model,status:"inactive"},{id:model}]){
    http.mockResolvedValueOnce(Response.json({type:"model",...info}));
    expect(await activeModels([model])).toEqual(info.id===model && !info.status?[model]:[]);
  }
  expect(http.mock.calls[0]![0]).toBe("https://api.anthropic.com/v1/models/"+model);
});
test("Messages sends only bounded excerpts and meters the exact model for both paths",async()=>{
  http.mockImplementation(async()=>Response.json(response));
  expect(await callModel(policy,facts)).toEqual({output,actualCost:30});
  const [url,init]=http.mock.calls[0]!;
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect(init.redirect).toBe("error");
  expect(JSON.parse(init.body)).toEqual({model,system:expect.any(String),max_tokens:100,
    messages:[{role:"user",content:JSON.stringify(facts)}]});
  const meter=vi.fn();
  await reviewCompletion(policy,"qa",facts,meter);
  expect(meter).toHaveBeenCalledWith({model,inputTokens:20,outputTokens:5});
});
test("ambiguous billing, tool content and throttling never release untrusted output or retry",async()=>{
  for(const [body,cost] of [[{...response,model:"other"},null],[{...response,usage:undefined},null],
    [{...response,content:[...response.content,{type:"tool_use"}]},30],
    [{...response,stop_reason:"max_tokens"},30],[{...response,content:[]},30],
    [{...response,usage:{...response.usage,cache_read_input_tokens:100}},null]] as const){
    http.mockResolvedValueOnce(Response.json(body));
    expect(await callModel(policy,facts)).toEqual({output:null,actualCost:cost});
  }
  http.mockResolvedValueOnce(new Response("private",{status:429}));
  expect(await callModel(policy,facts)).toEqual({output:null,actualCost:null});
  expect(http).toHaveBeenCalledTimes(7);
});
test("timeout aborts one attempt with unknown cost",async()=>{
  vi.useFakeTimers();
  http.mockImplementationOnce((_,init)=>new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(Error()))));
  const result=callModel(policy,facts);
  await vi.advanceTimersByTimeAsync(30000);
  expect(await result).toEqual({output:null,actualCost:null});
  expect(http).toHaveBeenCalledTimes(1);
});

test("Opus 5.5 keeps adaptive thinking out of the result and meters the full response",async()=>{
  const opus="claude-opus-5-5";
  http.mockResolvedValueOnce(Response.json({...response,model:opus,
    content:[{type:"thinking",thinking:"hidden",signature:"opaque"},...response.content]}));
  expect(await callModel({...policy,model:opus},facts)).toEqual({output,actualCost:30});
  const body=JSON.parse(http.mock.calls[0]![1].body);
  expect(body.output_config).toEqual({effort:"low"});
  expect(body.thinking).toBeUndefined();
});
