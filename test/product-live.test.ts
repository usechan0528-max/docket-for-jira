import {expect,test} from "vitest";
import {activation,writeLayer} from "../src/forge/activation";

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
