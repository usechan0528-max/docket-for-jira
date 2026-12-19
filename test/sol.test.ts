import {expect,test,vi} from "vitest";
import {ALL_ROLES} from "../src/domain/library/catalog";
import {complete,runRole,projectModel,reserve,selection} from "../src/forge/sol";
const reply=(json:object)=>({status:"completed",usage:{input_tokens:203,output_tokens:41},
  output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(json)}]}]});
const output={conclusion:"Pending",uncertainty:"Unknown",nextAction:"Check evidence",sourceIds:["sample"]};

test("all catalog roles use Sol with bounded, distinct instructions and validated evidence",async()=>{
  const send=vi.fn(async (_body:any)=>reply(output));
  for(const role of ALL_ROLES){
    const result=await runRole(role.id,send);
    expect(result.output?.sourceIds).toEqual(["sample"]);
  }
  expect(send).toHaveBeenCalledTimes(ALL_ROLES.length);
  for(const [b] of send.mock.calls){
    expect(b).toMatchObject({model:"gpt-6.2-sol",store:false,reasoning:{effort:"low"}});
    expect(b.input).toMatch(/json/i);
    expect(b.tools).toBeUndefined();
  }
  expect(new Set(send.mock.calls.map(([b])=>b.instructions)).size).toBe(ALL_ROLES.length);
  await expect(runRole("unknown",send)).rejects.toThrow();
  expect((await runRole("PM",async()=>reply({...output,sourceIds:["private"]}))).output).toBeNull();
});

test("shared cap accounts for failed requests and rejects unapproved prices",async()=>{
  expect(reserve(19)).toBe(20);
  for(const n of [-1,0.5,20,NaN])expect(()=>reserve(n)).toThrow();
  expect(selection.maxCost*20).toBeLessThanOrEqual(500000);
  await expect(complete({...selection,inputRate:0},"test","{}",async()=>reply(output))).rejects.toThrow();
  await expect(complete(selection,"test","{}",async()=>({status:"incomplete"}))).rejects.toThrow();
});

test("project grant sends no Jira identifiers, author, comments or private instructions",async()=>{
  const send=vi.fn(async (_body:any)=>reply({candidates:[],claims:[]}));
  const port=projectModel(send);
  const source={id:"title",revision:"sensitive-revision",authorId:"private-account",createdAt:"2026",text:"Docket QA – Completion Check",references:[],mentions:[]};
  const input={issueKey:"DEMO-1",policyVersion:"1",sources:[source]};
  await port.interpreter.interpret(input);
  expect(send.mock.calls[0][0].instructions).toMatch(/title alone/i);
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/private-account|sensitive-revision|DEMO-1/);
  for(const extra of [{issueKey:"OTHER-1"},{sources:[source,{...source,id:"comment:3"}]},{instructions:"sensitive"},{sources:[{...source,text:"edited"}]}])
    await expect(port.interpreter.interpret({...input,...extra})).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  const hallucinated=projectModel(async()=>reply({candidates:[{quote:"not present"}],claims:[]}));
  await expect(hallucinated.interpreter.interpret(input)).rejects.toThrow();
});

test("trial records failed dispatch before the next attempt and keeps usage",async()=>{
  const {trialSender,trialState}=await import("../src/forge/sol");
  let ledger=trialState();
  const store={transition:async(_:unknown,_r:unknown,_i:unknown,reduce:any)=>{
    const next=reduce(ledger);ledger=next.state;return next.result;
  }};
  const send=vi.fn().mockRejectedValueOnce(Error("failure")).mockResolvedValueOnce(reply(output));
  const dispatch=trialSender(store as any,"i","PM",async()=>{},send);
  await expect(dispatch({})).rejects.toThrow();
  await dispatch({});
  expect(ledger.used).toBe(2);
  expect(ledger.calls.map(x=>x.ok)).toEqual([false,true]);
  expect(ledger.calls[1].output).toBe(41);
});

test("authorized shared review drops identifiers from metadata and fences source edits",async()=>{
  const {sharedInterpreter}=await import("../src/forge/sol-project");
  const source={id:"comment:9",revision:"2",authorId:"account-secret",createdAt:"2026",text:"Please review",references:[],mentions:[]};
  const input={issueKey:"ABC-2",policyVersion:"1",sources:[source]};
  const send=vi.fn(async (_body:any)=>reply({candidates:[],claims:[]}));
  const model=sharedInterpreter(async()=>input,send);
  await expect(model.interpret(input)).resolves.toEqual({candidates:[],claims:[]});
  expect(send.mock.calls[0][0].input).not.toContain("account-secret");
  await expect(model.interpret({...input,sources:[]})).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  const read=vi.fn().mockResolvedValueOnce(input).mockResolvedValueOnce(null);
  await expect(sharedInterpreter(read,send).interpret(input)).rejects.toThrow();
});

test("trial access withdrawn after reservation consumes an attempt without sending",async()=>{
  const {trialSender,trialState}=await import("../src/forge/sol");
  let ledger=trialState();
  const store={transition:async(_:unknown,_r:unknown,_i:unknown,reduce:any)=>{
    const next=reduce(ledger);ledger=next.state;return next.result;
  }};
  const send=vi.fn();
  const check=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("STOPPED"));
  await expect(trialSender(store as any,"i","QA Engineer",check,send)({})).rejects.toThrow("STOPPED");
  expect(ledger.used).toBe(1);
  expect(send).not.toHaveBeenCalled();
});

test("production grant does not carry across projects, generations, or expiry",async()=>{
  const {authorizedProject}=await import("../src/forge/sol-project");
  const scope={installationId:"i",accountId:"user",generation:3,projectId:"p"};
  const config={...scope,expiresAt:Date.now()+10000,dailyCalls:10,dailyMicroUsd:200000};
  const load=()=>authorizedProject({} as any,scope,{} as any,vi.fn(),vi.fn());
  try{
    vi.stubEnv("DOCKET_SOL_GRANTS","enabled");
    vi.stubEnv("OPENAI_API_KEY","fake");
    for(const patch of [{projectId:"q"},{accountId:"other"},{generation:4},{expiresAt:1},{dailyCalls:0}]){
      vi.stubEnv("DOCKET_SOL_PROJECT_GRANT",JSON.stringify({...config,...patch}));
      expect(load()).toBeUndefined();
    }
    vi.stubEnv("DOCKET_SOL_PROJECT_GRANT",JSON.stringify(config));
    expect(load()?.interpreter.modelVersion).toBe("gpt-6.2-sol");
  }finally{vi.unstubAllEnvs();}
});

test("a project grant with an issue allow-list holds other issues before any model input is built",async()=>{
  const {authorizedProject}=await import("../src/forge/sol-project");
  const scope={installationId:"i",accountId:"user",generation:3,projectId:"p"};
  const config={...scope,expiresAt:Date.now()+10000,dailyCalls:10,dailyMicroUsd:200000,issueIds:["101","102"]};
  const jira={getIssue:vi.fn()};
  const resolve=vi.fn(async()=>"103");
  try{
    vi.stubEnv("DOCKET_SOL_GRANTS","enabled");
    vi.stubEnv("OPENAI_API_KEY","fake");
    vi.stubEnv("DOCKET_SOL_PROJECT_GRANT",JSON.stringify(config));
    const model=authorizedProject({} as any,scope,jira as any,async()=>({enabled:true,paused:false,dailyLimit:null}) as any,resolve)!;
    const request={role:"reviewer",estimateUnits:1};
    expect(model.budget.reserve({...request,rootTaskId:"project:p:103"})).toEqual({ok:false,reason:"not_authorized"});
    expect(model.budget.reserve({...request,rootTaskId:"project:p:101"}).ok).toBe(true);
    // Even with a reservation, the input for an issue outside the list is never read or sent.
    await expect(model.interpreter.interpret({issueKey:"P-3",policyVersion:"1",sources:[]})).rejects.toThrow();
    expect(jira.getIssue).not.toHaveBeenCalled();
    for(const issueIds of [[],["x"],"101"]){
      vi.stubEnv("DOCKET_SOL_PROJECT_GRANT",JSON.stringify({...config,issueIds}));
      expect(authorizedProject({} as any,scope,jira as any,vi.fn(),vi.fn())).toBeUndefined();
    }
  }finally{vi.unstubAllEnvs();}
});

test("trial usage only shows the currently authorized issue phase",async()=>{
  const {trialPhases}=await import("../src/forge/sol");
  const tracked=[{issueId:"1",phase:"current"},{issueId:"2",phase:"pending"}];
  expect(trialPhases(tracked,"1")).toEqual(["current"]);
  expect(trialPhases(tracked,"3")).toEqual([]);
});
