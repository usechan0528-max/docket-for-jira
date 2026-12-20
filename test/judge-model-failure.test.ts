import {DatabaseSync} from "node:sqlite";
import {afterEach,expect,test,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {handle} from "../src/forge/judging";
import {judgeModel} from "../src/forge/judge-model";
import {extractShared} from "../src/forge/shared-evidence";
import {modelSources,shareableSources} from "../src/domain/requests";
vi.mock("@forge/api",()=>({getAppContext:()=>({environmentType:"PRODUCTION"}),fetch:(...args:any[])=>globalThis.fetch(...args as [string,RequestInit])}));

// Judge install verification D-03: reviewer runs failed intermittently and left no trace of why.
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.restoreAllMocks();});
function world(reply:(url:string)=>Response|Promise<Response>){
  vi.stubEnv("DOCKET_JUDGE_START",String(Date.now()-60000));
  vi.stubEnv("DOCKET_JUDGE_SECRET","x".repeat(48));
  vi.stubEnv("DOCKET_JUDGE_HUB","hub");
  vi.stubEnv("DOCKET_JUDGE_URL","https://test.hello.atlassian-dev.net/x1/test");
  vi.stubEnv("OPENAI_API_KEY","fake");
  vi.stubEnv("ANTHROPIC_API_KEY","fake");
  const sql=new DatabaseSync(":memory:");
  sql.exec(schema);
  const db=new RevisionStore({read:async(q,args)=>sql.prepare(q).get(...args) as any,
    write:async(q,args)=>Number(sql.prepare(q).run(...args).changes)});
  const scope={cloudId:"cloud",installationId:"site",projectId:"1",issueId:"2"};
  const facts={...scope,issueKey:"EX-1",complete:true,sources:[{visibility:"public",id:"c1",issueId:"2",revision:"1",
    authorId:"private-user",mentions:[],references:[],createdAt:"2026-01-01",blocks:[{kind:"text",text:"SECRET-TEXT review this"}]}]};
  const input={issueKey:"EX-1",policyVersion:"1",sources:modelSources(shareableSources(facts as any))};
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    if(url===process.env.DOCKET_JUDGE_URL){
      const r=await handle(db,"hub","PRODUCTION",{method:"POST",body:init.body});
      return new Response(r.body,{status:r.statusCode});
    }
    return reply(url);
  });
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>undefined);
  const run=(id:"openai"|"claude")=>judgeModel(id,scope,{getIssue:async()=>({kind:"facts",facts,labels:[]})} as any,
    (async()=>({enabled:true,paused:false,excludedLabels:[],policy:{version:"1"}})) as any).interpreter.interpret(input);
  return {run,warn};
}
const claude=(over:object)=>Response.json({model:"claude-opus-5-5",type:"message",role:"assistant",stop_reason:"end_turn",
  usage:{input_tokens:100,output_tokens:20},content:[{type:"text",text:JSON.stringify({candidates:[],claims:[]})}],...over});

test.each([
  ["http_529",()=>new Response("SECRET-BODY",{status:529})],
  ["empty_reply",()=>claude({stop_reason:"max_tokens"})],
  ["invalid_json",()=>claude({content:[{type:"text",text:"I cannot do that. SECRET-BODY"}]})],
  ["invalid_evidence",()=>claude({content:[{type:"text",text:JSON.stringify({candidates:[[0,"not in the source","answer","unknown",[],"x"]],claims:[]})}]})]
] as const)("a failed Claude run logs the reason code %s and nothing from the exchange",async(code,reply)=>{
  const {run,warn}=world(reply);
  await expect(run("claude")).rejects.toThrow();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]).toEqual(["Docket reviewer analysis failed","claude",code]);
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET|private-user|fake/);
});

test("a successful run logs nothing",async()=>{
  const {run,warn}=world(()=>claude({}));
  await expect(run("claude")).resolves.toEqual({candidates:[],claims:[]});
  expect(warn).not.toHaveBeenCalled();
});

test.each([
  "```json\n{\"candidates\":[],\"claims\":[]}\n```",
  "Here is the JSON:\n{\"candidates\":[],\"claims\":[]}"
])("a reply that wraps the JSON object is still read: %j",async text=>{
  await expect(extractShared({issueKey:"EX-1",policyVersion:"1",sources:[]},async()=>text)).resolves.toEqual({candidates:[],claims:[]});
});
