import {afterEach,expect,test,vi} from "vitest";
import {approvedReview,authorizeRelease} from "../src/forge/review-grant";
import type {ReleaseTask} from "../src/domain/release-team";
const mock=vi.hoisted(()=>({getIssue:vi.fn(),check:vi.fn(),settings:vi.fn(),list:vi.fn(),chat:vi.fn()}));
vi.mock("@forge/api",()=>({default:{asUser:()=>({})},getAppContext:()=>({environmentType:"DEVELOPMENT"})}));
vi.mock("../src/forge/anthropic",()=>({list:mock.list,chat:mock.chat}));
vi.mock("../src/forge/jira-evidence",()=>({backgroundProjectAccess:mock.check,reader:()=>({})}));
vi.mock("../src/forge/project-evidence",()=>({projectEvidence:()=>({getIssue:mock.getIssue})}));
vi.mock("../src/forge/hosts/project",()=>({
  ProjectRecords:class {settings=mock.settings;},runtimeSettings:(s:unknown)=>s
}));
const task={installationId:"site",ownerAccountId:"owner",teamId:"team",projectId:"123",issueId:"1",
  issueKey:"PAY-1",rootTaskId:"root"} as ReleaseTask;
const policy={externalTransfer:"anthropic",installationId:"site",accountId:"owner",teamId:"team",projectId:"123",issueId:"1",generation:3,
  expiresAt:Date.now()+60000,model:"claude-approved",inputRate:2,outputRate:3,maxInputTokens:4000,maxOutputTokens:200,
  dailyCost:50000,dailyCalls:8,rootCost:22000,rootCalls:2};
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.resetAllMocks();});
test("personal consent expires independently of persistent project activation",async()=>{
  vi.useFakeTimers();
  vi.stubEnv("DOCKET_REVIEW_GRANT","");
  vi.stubEnv("DOCKET_ACTIVATION",JSON.stringify([{installationId:"site",projectId:"123",key:"DVD",
    persistentReviews:true,guardian:true,writes:0}]));
  const work={...task,issueKey:"DVD-65",state:"working"} as ReleaseTask;
  const facts={...work,complete:true,sourceVersion:1,sources:[{kind:"comment",visibility:"public",
    id:"comment:1",issueId:"1",revision:"1",authorId:"owner",mentions:[],references:[],blocks:[{kind:"text",text:"Review"}]}]};
  mock.getIssue.mockResolvedValue({kind:"facts",facts,labels:["r5b"]});
  mock.check.mockResolvedValue(true);
  mock.list.mockResolvedValue({models:[{model:"claude-haiku-4-5-20251001",status:"active"}]});
  mock.settings.mockResolvedValue({value:{generation:3,enabled:true,paused:false,policy:{version:"1"},excludedLabels:[]}});
  let value:unknown;
  const store={read:async()=>({value}),transition:async(_a:unknown,_b:unknown,_c:unknown,fn:()=>{state:unknown})=>{
    value=fn().state;
  }} as never;
  expect(await authorizeRelease(store,work)).toBe(true);
  const grant=await approvedReview(store,work);
  expect(grant?.current()).toBe(true);
  expect(grant?.limits.every(l=>l.calls===undefined && !!l.cost)).toBe(true);
  vi.setSystemTime(Date.now()+86400000);
  expect(grant?.current()).toBe(false);
  expect(await approvedReview(store,work)).toBeNull();
});
test("only a scoped review grant with current evidence and policy can activate the release model",async()=>{
  const resolve=()=>approvedReview({} as never,task);
  vi.stubEnv("DOCKET_REVIEW_GRANT","");
  expect(await resolve()).toBeNull();
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...policy,accountId:"other"}));
  expect(await resolve()).toBeNull();
  expect(mock.list).not.toHaveBeenCalled();
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify(policy));
  mock.check.mockResolvedValue(true);
  mock.list.mockResolvedValue({models:[{model:"claude-approved",status:"active"}]});
  mock.settings.mockResolvedValue({value:{generation:3,enabled:true,paused:false,policy:{version:"1"},excludedLabels:["skip"]}});
  const facts={...task,complete:true,sources:[],sourceVersion:1};
  mock.getIssue.mockResolvedValue({kind:"facts",facts,labels:[]});
  const grant=await resolve();
  expect(grant?.quote).toBe(8600);
  expect(await grant?.reader.canViewIssue("other","site","1")).toBe(false);
  expect(await grant?.reader.canViewIssue("owner","site","1")).toBe(true);
  mock.getIssue.mockResolvedValue({kind:"facts",facts:{...facts,sourceVersion:2},labels:[]});
  expect(await grant?.reader.canViewIssue("owner","site","1")).toBe(false);
  mock.getIssue.mockResolvedValue({kind:"facts",facts,labels:["skip"]});
  expect(await resolve()).toBeNull();
  expect(mock.chat).not.toHaveBeenCalled();
});

test("a missing model identity cannot activate a release review",async()=>{
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...policy,model:undefined}));
  expect(await approvedReview({} as never,task)).toBeNull();
  expect(mock.check).not.toHaveBeenCalled();
  expect(mock.settings).not.toHaveBeenCalled();
  expect(mock.chat).not.toHaveBeenCalled();
});

test("an OpenAI review grant accepts only the named OpenAI model and is priced by its own ceiling",async()=>{
  const openai={...policy,externalTransfer:"openai",model:"gpt-6.2-sol",inputRate:2,outputRate:10,rootCost:60000,dailyCost:60000};
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...openai,model:"claude-approved"}));
  expect(await approvedReview({} as never,task)).toBeNull();
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...policy,model:"gpt-6.2-sol"}));
  expect(await approvedReview({} as never,task)).toBeNull();
  expect(mock.check).not.toHaveBeenCalled();
  mock.check.mockResolvedValue(true);
  mock.settings.mockResolvedValue({value:{generation:3,enabled:true,paused:false,policy:{version:"1"},excludedLabels:[]}});
  mock.getIssue.mockResolvedValue({kind:"facts",facts:{...task,complete:true,sources:[],sourceVersion:1},labels:[]});
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify(openai));
  // Without the provider key and its own switch the model is not listed, so nothing activates.
  expect(await approvedReview({} as never,task)).toBeNull();
  vi.stubEnv("OPENAI_API_KEY","test-key");
  vi.stubEnv("DOCKET_SOL_GRANTS","enabled");
  const grant=await approvedReview({} as never,task);
  expect(grant?.quote).toBe(2*4000+10*200);
  expect(grant?.model.qaModelVersion).toBe("gpt-6.2-sol");
  expect(mock.list).not.toHaveBeenCalled();
  expect(mock.chat).not.toHaveBeenCalled();
});

test("a personal model consent cannot be replayed on a different task or user",async()=>{
  const {releaseConsentKey}=await import("../src/forge/review-grant");
  const a={...task,taskId:"one"};
  expect(releaseConsentKey(a)).not.toBe(releaseConsentKey({...a,taskId:"two"}));
  expect(releaseConsentKey(a)).not.toBe(releaseConsentKey({...a,ownerAccountId:"other"}));
});
