import {afterEach,expect,test,vi} from "vitest";
import {approvedReview} from "../src/forge/review-grant";
import type {ReleaseTask} from "../src/domain/release-team";
const mock=vi.hoisted(()=>({getIssue:vi.fn(),check:vi.fn(),settings:vi.fn(),list:vi.fn(),chat:vi.fn()}));
vi.mock("@forge/api",()=>({default:{asUser:()=>({})}}));
vi.mock("@forge/llm",()=>({list:mock.list,chat:mock.chat}));
vi.mock("../src/forge/jira-evidence",()=>({backgroundProjectAccess:mock.check,reader:()=>({})}));
vi.mock("../src/forge/project-evidence",()=>({projectEvidence:()=>({getIssue:mock.getIssue})}));
vi.mock("../src/forge/hosts/project",()=>({
  ProjectRecords:class {settings=mock.settings;},runtimeSettings:(s:unknown)=>s
}));
const task={installationId:"site",ownerAccountId:"owner",teamId:"team",projectId:"123",issueId:"1",
  issueKey:"PAY-1",rootTaskId:"root"} as ReleaseTask;
const policy={installationId:"site",accountId:"owner",teamId:"team",projectId:"123",issueId:"1",generation:3,
  expiresAt:Date.now()+60000,model:"approved",inputRate:2,outputRate:3,maxInputTokens:4000,maxOutputTokens:200,
  dailyCost:50000,dailyCalls:8,rootCost:22000,rootCalls:2};
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
test("only a scoped review grant with current evidence and policy can activate the release model",async()=>{
  const resolve=()=>approvedReview({} as never,task);
  vi.stubEnv("DOCKET_REVIEW_GRANT","");
  expect(await resolve()).toBeNull();
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...policy,accountId:"other"}));
  expect(await resolve()).toBeNull();
  expect(mock.list).not.toHaveBeenCalled();
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify(policy));
  mock.check.mockResolvedValue(true);
  mock.list.mockResolvedValue({models:[{model:"approved",status:"active"}]});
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

test("an omitted review model selects GPT-6.2-Sol for both roles only when available",async()=>{
  vi.stubEnv("DOCKET_REVIEW_GRANT",JSON.stringify({...policy,model:undefined}));
  mock.check.mockResolvedValue(true);
  mock.settings.mockResolvedValue({value:{generation:3,enabled:true,paused:false,policy:{version:"1"},excludedLabels:[]}});
  mock.getIssue.mockResolvedValue({kind:"facts",facts:{...task,complete:true,sources:[],sourceVersion:1},labels:[]});
  mock.list.mockResolvedValueOnce({models:[{model:"approved",status:"active"}]});
  expect(await approvedReview({} as never,task)).toBeNull();
  mock.list.mockResolvedValueOnce({models:[{model:"gpt-6.2-sol",status:"active"}]});
  const grant=await approvedReview({} as never,task);
  expect(grant?.model).toMatchObject({qaModelVersion:"gpt-6.2-sol",pmModelVersion:"gpt-6.2-sol"});
  expect(mock.chat).not.toHaveBeenCalled();
});
