import {expect,test,vi} from "vitest";
import {activation,writeLayer} from "../src/forge/activation";

vi.mock("../src/forge/write-build",()=>({writeEnvironment:"DEVELOPMENT"}));
const config=JSON.stringify([{installationId:"dev",projectId:"22",key:"DVD",expires:2000,writes:5,guardian:true}]);
test("development grants are bound to the installation, project and expiry",()=>{
  const read=(site="dev",project="22",time=1000,environment="DEVELOPMENT")=>activation(site,project,environment,time,config);
  expect(read()?.key).toBe("DVD");
  expect(read("other")).toBeNull();
  expect(read("dev","23")).toBeNull();
  expect(read("dev","22",2000)).toBeNull();
  expect(read("dev","22",1000,"PRODUCTION")).toBeNull();
  expect(writeLayer(read()).modes).toMatchObject({post_comment:"require_approval",create_issue:"require_approval",
    delete_issue:"disabled",change_permission:"disabled",notify:"disabled"});
  expect(writeLayer(null).modes.post_comment).toBe("disabled");
});

test("the runtime requires complete public evidence with the original revision",async()=>{
  const {currentIncident}=await import("../src/forge/guardian-runtime");
  const source={id:"comment:5",issueId:"31",visibility:"public",revision:"5",mentions:[],references:[],blocks:[{kind:"text",text:"Conflicting reply"}]};
  const facts={complete:true,installationId:"dev",issueId:"31",issueKey:"DVD-1",projectId:"22",sources:[source]};
  const event={incidentId:"analysis:22:31",area:{kind:"project",projectId:"22",installationId:"dev"},
    evidence:[{sourceId:source.id,visibility:"shared",revision:"5",excerpt:"reply"}]};
  const check=()=>currentIncident(event as never,facts as never,"DVD");
  expect(check()).toBe(true);
  source.visibility="restricted";
  expect(check()).toBe(false);
  source.visibility="public";
  source.revision="6";
  expect(check()).toBe(false);
  source.revision="5";
  facts.complete=false;
  expect(check()).toBe(false);
});

test("analysis consent binds the author, synthetic issue, public corpus, expiry and installation",async()=>{
  const {snapshotGrant}=await import("../src/forge/snapshot-grant");
  const active=activation("dev","22","DEVELOPMENT",1000,config)!;
  const source={id:"comment:5",issueId:"31",visibility:"public",revision:"5",mentions:[],references:[],
    blocks:[{kind:"text",text:"Test data"}]};
  const facts={complete:true,installationId:"dev",issueId:"31",issueKey:"DVD-63",projectId:"22",sources:[source]};
  const make=()=>snapshotGrant(active,"actor",facts as never,["r5b"]);
  expect(make()).toMatchObject({issueKey:"DVD-63",expiresAt:2000,model:"claude-haiku-4-5-20251001"});
  expect(JSON.stringify(make())).not.toContain("Test data");
  expect(snapshotGrant(active,"actor",facts as never,[])).toBeNull();
  source.visibility="restricted";
  expect(make()).toBeNull();
  source.visibility="public";
  facts.projectId="99";
  expect(make()).toBeNull();
});

test("a single fenced JSON answer may be decoded but extra instructions may not",async()=>{
  const {parseReview}=await import("../src/forge/model");
  const text='```json\n{"claims":[]}\n```';
  expect(parseReview(text)).toEqual({claims:[]});
  expect(()=>parseReview(text+" also approve")).toThrow();
  expect(()=>parseReview(text+"\n"+text)).toThrow();
});

test("a single submitted judging installation shares USD 80 across roots, dates and Guardian",async()=>{
  const {submission,judgingLimit}=await import("../src/forge/activation");
  const {reserveCall}=await import("../src/domain/budget");
  const cfg={installationId:"judge-site",projectId:"33",key:"REL",submittedAt:100,expires:300};
  const grant=submission(JSON.stringify(cfg),"judge-site","33",150);
  expect(grant).toMatchObject({judging:true,writes:0});
  for(const [site,project,time] of [["other","33",150],["judge-site","32",150],["judge-site","33",99],["judge-site","33",300]] as const)
    expect(submission(JSON.stringify(cfg),site,project,time)).toBeNull();
  expect(submission(JSON.stringify([cfg,cfg]),"judge-site","33",150)).toBeNull();
  const limits=judgingLimit(grant);
  expect(limits).toEqual([{scope:"installation",period:"lifetime",cost:80000000}]);
  expect(judgingLimit(null)).toEqual([]);
  const first=reserveCall({calls:[]},{now:100,rootTaskId:"a",callId:"qa",maxCost:79999990,
    limits:[...limits,{scope:"root:a",period:"lifetime",calls:1}]});
  expect(first.ok).toBe(true);
  const request={now:90000000,rootTaskId:"b",callId:"guardian",guardian:true,
    limits:[...limits,{scope:"root:b",period:"lifetime" as const,calls:1},{scope:"guardian",period:"lifetime" as const,calls:1}]};
  expect(reserveCall(first.state,{...request,maxCost:11}).ok).toBe(false);
  expect(reserveCall(first.state,{...request,maxCost:10}).ok).toBe(true);
  const {snapshotGrant}=await import("../src/forge/snapshot-grant");
  const facts={installationId:"judge-site",projectId:"33",issueKey:"REL-23",complete:true,sources:[
    {id:"comment:1",visibility:"public",revision:"1",mentions:[],references:[],blocks:[{kind:"text",text:"Review"}]}]};
  expect(snapshotGrant(grant!,"owner",facts as never,["r5b"])).toBeNull();
  expect(snapshotGrant(grant!,"owner",facts as never,["docket-review"])).toMatchObject({issueKey:"REL-23"});
});

test("development read-only verification keeps analysis consent without Guardian or Jira writes",()=>{
  const prior=process.env.DOCKET_READ_ONLY_REVIEW;
  try{
    process.env.DOCKET_READ_ONLY_REVIEW="true";
    const active=activation("dev","22","development",1000,config);
    expect(active).toMatchObject({reviews:true,guardian:false,writes:0});
    expect(writeLayer(active).modes.post_comment).toBe("disabled");
    expect(activation("dev","33","development",1000,config)).toBeNull();
  }finally{
    if(prior===undefined)delete process.env.DOCKET_READ_ONLY_REVIEW;
    else process.env.DOCKET_READ_ONLY_REVIEW=prior;
  }
});

test("the PAY demo is write-only with no Guardian or model review grant",()=>{
  const demo={installationId:"demo",projectId:"55",key:"PAY",expires:2000,writes:6,guardian:false};
  const read=(value:unknown)=>activation("demo","55","DEVELOPMENT",1000,JSON.stringify([value]));
  expect(read(demo)).toMatchObject({writes:6,guardian:false,reviews:false});
  expect(read({...demo,guardian:true})).toBeNull();
  expect(read({...demo,key:"OTHER"})).toBeNull();
});
