import {DatabaseSync} from "node:sqlite";
import {expect,test,vi,afterEach} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {debit,empty,prices,providers,reserve,handle} from "../src/forge/judging";
import {judgeModel} from "../src/forge/judge-model";
import {EXTRACTION_RULES} from "../src/forge/shared-evidence";
import {modelSources,shareableSources} from "../src/domain/requests";
import {ProjectRecords,PROJECT_RESOURCES} from "../src/forge/hosts/project";
vi.mock("@forge/api",()=>({getAppContext:()=>({environmentType:"PRODUCTION"}),fetch:(...args:any[])=>globalThis.fetch(...args as [string,RequestInit])}));

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const site="a".repeat(64);
function setup(){
  vi.stubEnv("DOCKET_JUDGE_START",String(Date.now()-60000));
  vi.stubEnv("DOCKET_JUDGE_SECRET","x".repeat(48));
  vi.stubEnv("DOCKET_JUDGE_HUB","hub");
  vi.stubEnv("DOCKET_JUDGE_URL","https://test.hello.atlassian-dev.net/x1/test");
  vi.stubEnv("OPENAI_API_KEY","fake");
  vi.stubEnv("ANTHROPIC_API_KEY","fake");
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  return new RevisionStore({read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)});
}
test("fresh projects support manual analysis and respect explicit disable",async()=>{
  const records=new ProjectRecords(setup(),"site","1");
  const current=await records.settings(()=>"today");
  expect(current.value).toMatchObject({enabled:true,mode:"manual"});
  await records.save(records.project,PROJECT_RESOURCES.settings,current,{...current.value,enabled:false});
  expect((await records.settings(()=>"today")).value.enabled).toBe(false);
});
test.each(["openai","claude"] as const)("%s accepts only fresh shared evidence after central authorization",async id=>{
  const db=setup();
  const scope={cloudId:"cloud",installationId:"site",projectId:"1",issueId:"2"};
  const facts={...scope,issueKey:"EX-1",complete:true,sources:["public","restricted"].map(visibility=>({
    visibility,id:visibility,issueId:"2",revision:"1",authorId:"private-user",mentions:[],references:[],
    createdAt:"2026-01-01",blocks:[{kind:"text",text:visibility==="public"?"Review this":"PRIVATE"}]}))};
  const jira={getIssue:vi.fn(async()=>({kind:"facts",facts,labels:[]}))};
  const input={issueKey:"EX-1",policyVersion:"1",sources:modelSources(shareableSources(facts as any))};
  const cfg=async()=>({enabled:true,paused:false,excludedLabels:[],policy:{version:"1"}});
  const model=()=>judgeModel(id,scope,jira as any,cfg as any);
  let sent=0,revoked=false;
  vi.stubGlobal("fetch",async (url:string,init:RequestInit)=>{
    if(url===process.env.DOCKET_JUDGE_URL){
      const r=await handle(db,"hub","PRODUCTION",{method:"POST",body:init.body});
      if(revoked)facts.complete=false;
      return new Response(r.body,{status:r.statusCode});
    }
    expect(String(init.body)).not.toMatch(/PRIVATE|private-user/);
    expect(new URL(url).host).toBe(id==="openai"?"api.openai.com":"api.anthropic.com");
    expect(JSON.parse(String(init.body))).toMatchObject(id==="openai"
      ? {model:"gpt-6.2-sol",reasoning:{effort:"medium"}}
      : {model:"claude-opus-5-5",output_config:{effort:"medium"}});
    sent++;
    const text=JSON.stringify({candidates:[],claims:[]}),usage={input_tokens:100,output_tokens:20};
    return Response.json(id==="openai"?{model:"gpt-6.2-sol",status:"completed",usage,
      output:[{type:"message",content:[{type:"output_text",text}]}]}:
      {model:"claude-opus-5-5",type:"message",role:"assistant",stop_reason:"end_turn",usage,content:[{type:"text",text}]});
  });
  await expect(model().interpreter.interpret(input)).resolves.toEqual({candidates:[],claims:[]});
  // The extraction rules revision is part of the identity, so a rules fix is never answered from
  // an interpretation stored under older rules (judge install verification D-11).
  expect(model().interpreter.modelVersion).toBe((id==="openai"?"gpt-6.2-sol":"claude-opus-5-5")+":medium:"+EXTRACTION_RULES);
  expect(EXTRACTION_RULES).toMatch(/^r[2-9]\d*$/);
  revoked=true;
  await expect(model().interpreter.interpret(input)).rejects.toThrow();
  expect(sent).toBe(1);
});
test("each provider has its own lifetime $80 and sites share a $3 allowance",()=>{
  for(const provider of ["openai","claude"] as const){
    const state=empty();
    state[provider]=80000000-prices[provider];
    const last=debit(state,site,provider);
    expect(last[provider]).toBe(80000000);
    expect(()=>debit(last,"b".repeat(64),provider)).toThrow();
    expect(()=>debit(last,site,provider==="openai"?"claude":"openai")).not.toThrow();
    state.sites[site]=3000000;
    expect(()=>debit(state,site,provider)).toThrow();
  }
});
test("provider keys, production and expiry gate availability",()=>{
  setup();
  expect(providers("DEVELOPMENT")).toEqual([]);
  expect(providers("PRODUCTION")).toEqual(["openai","claude"]);
  vi.stubEnv("OPENAI_API_KEY","");
  expect(providers("PRODUCTION")).toEqual(["claude"]);
  vi.stubEnv("DOCKET_JUDGE_START",String(Date.now()-60*86400000));
  expect(providers("PRODUCTION")).toEqual([]);
});
test("only the signed central installation can authorize concurrent reservations",async()=>{
  const db=setup();
  const scope={area:"execution" as const,installationId:"hub"};
  await db.transition(scope,"judge-budget-v1",empty(),s=>({state:{...s,openai:80000000-prices.openai},result:true}));
  const http=vi.fn(async (_url:string,init:RequestInit)=>{
    expect(String(init.body)).not.toContain("private-cloud");
    const event={method:"POST",body:init.body};
    expect((await handle(db,"other","PRODUCTION",event)).statusCode).toBe(403);
    const result=await handle(db,"hub","PRODUCTION",event);
    return new Response(result.body,{status:result.statusCode});
  });
  vi.stubGlobal("fetch",http);
  const results=await Promise.allSettled(["1","2"].map(id=>reserve("private-cloud"+id,"openai")));
  expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  await reserve("private-cloud","claude");
  vi.stubGlobal("fetch",async()=>new Response("ok"));
  await expect(reserve("private-cloud","openai")).rejects.toThrow();
  expect((await handle(db,"hub","PRODUCTION",{method:"POST",body:"{}"})).statusCode).toBe(403);
});
