import {expect,test,vi} from "vitest";
import {tick} from "../src/delivery";
import {forgeJiraGateway} from "../src/forge/hosts/jira-write-forge";
import {FIRST_INTEGRATION_GATES} from "../src/forge/hosts/common";

const fake=vi.hoisted(()=>({reportsDue:vi.fn(),dispatch:vi.fn(),request:vi.fn()}));
vi.mock("@forge/api",()=>({
  getAppContext:()=>({installationAri:{installationId:"site"}}),
  default:{asUser:()=>({requestJira:fake.request})},route:()=>"/fake"
}));
vi.mock("../src/workflow",()=>({reportsDue:fake.reportsDue}));
vi.mock("../src/forge/database",()=>({revisions:{}}));
vi.mock("../src/forge/channel-sources",()=>({channelSources:vi.fn()}));
vi.mock("../src/forge/jira-evidence",()=>({backgroundAccountAccess:vi.fn(),backgroundProjectAccess:vi.fn()}));
vi.mock("../src/forge/scheduled",()=>({dispatchDue:fake.dispatch}));

test("the registered delivery tick supplies the bounded report pass",async()=>{
  await tick();
  expect(fake.dispatch.mock.calls[0]?.[5]).toBe(fake.reportsDue);
});
test("ambiguous Jira creation markers cannot link an arbitrary issue",async()=>{
  const owner={installationId:"site",accountId:"me"};
  const client=forgeJiraGateway(owner).asUser(owner)!;
  fake.request.mockResolvedValueOnce({ok:true,json:async()=>({issues:[{id:"11"},{id:"12"}]})});
  expect(await client.findDispatch({type:"project",projectId:"22"},"dsp-"+"a".repeat(32))).toBeNull();
});
test("production writes and Guardian remain disabled",()=>{
  expect(FIRST_INTEGRATION_GATES).toEqual({jiraWrites:false,guardian:false});
});
