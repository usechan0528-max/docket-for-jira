import {afterEach,beforeEach,expect,test,vi} from "vitest";
import {reviewCompletion} from "../src/forge/model";

// Live QA (DVQ-66): the responder wrote "No QA results are provided." and the request to share
// the QA results was closed as fulfilled. A reply that says the item is absent delivers nothing.
const context=vi.hoisted(()=>({environmentType:"DEVELOPMENT"}));
vi.mock("@forge/api",()=>({getAppContext:()=>context}));
const http=vi.fn();
const model="claude-test-1";
const policy={model,mode:"Standard" as const,inputRate:1,outputRate:2,maxInputTokens:8192,maxOutputTokens:100,maxCost:8392};
const response={model,type:"message",role:"assistant",stop_reason:"end_turn",
  content:[{type:"text",text:JSON.stringify({candidates:[],claims:[]})}],usage:{input_tokens:20,output_tokens:5}};

beforeEach(()=>{
  vi.stubGlobal("fetch",http.mockReset());
  vi.stubEnv("DOCKET_ANTHROPIC_ENABLED","true");
  vi.stubEnv("ANTHROPIC_API_KEY",crypto.randomUUID());
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

test("the extraction instruction keeps a reply that reports the item as absent out of fulfillment",async()=>{
  http.mockImplementation(async()=>Response.json(response));
  await reviewCompletion(policy,"qa",{sources:[]},vi.fn()).catch(()=>undefined);
  expect(http).toHaveBeenCalledTimes(1);
  const system=String(JSON.parse(http.mock.calls[0]![1].body).system);
  expect(system).toMatch(/not provided, missing or unavailable is acknowledgement, never fulfillment or rejection/);
});
