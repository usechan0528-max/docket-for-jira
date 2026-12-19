import {expect,test,vi} from "vitest";
import {forgeJiraGateway} from "../src/forge/hosts/jira-write-forge";
import type {ActionPayload} from "../src/domain/actions";

const requestJira=vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:()=>({requestJira})},route:String.raw,getAppContext:()=>({environmentType:"PRODUCTION"})
}));
vi.mock("../src/forge/write-build",()=>({writeEnvironment:"PRODUCTION"}));

test("the user gateway rechecks project identity and expiry before each Jira dispatch",async()=>{
  const caller={installationId:"site",accountId:"user"};
  const gateway=forgeJiraGateway(caller);
  const user=gateway.asUser(caller)!;
  const project={id:"33",key:"REL"};
  const marker={dispatchId:"dsp-"+"a".repeat(32)};
  const payloads:ActionPayload[]=[
    {kind:"comment",issueId:"42",body:"Follow up"},
    {kind:"create_issue",projectId:"33",issueTypeId:"1",fields:{summary:"Test"}},
    {kind:"assignee",issueId:"42",accountId:"user"},
    {kind:"priority",issueId:"42",priorityId:"2"},
    {kind:"due_date",issueId:"42",dueDate:"2027-01-01"},
    {kind:"transition",issueId:"42",transitionId:"11"}
  ];
  const reply=(data:unknown)=>({ok:true,status:200,json:async()=>data});
  vi.useFakeTimers();
  try {
    vi.setSystemTime(150);
    vi.stubEnv("DOCKET_JUDGING",JSON.stringify({installationId:"site",projectId:"33",key:"REL",submittedAt:100,expires:300,writes:10}));
    expect(gateway.asUser({...caller,accountId:"other"})).toBeNull();
    for(const payload of payloads){
      requestJira.mockResolvedValueOnce(reply(payload.kind==="create_issue"?project:{fields:{project}}))
        .mockResolvedValueOnce(reply({id:"42"}));
      expect(await user.write(payload,marker)).toMatchObject({status:"succeeded"});
      expect(requestJira.mock.lastCall?.[1].body).toContain(marker.dispatchId);
    }
    requestJira.mockClear();
    requestJira.mockResolvedValueOnce(reply({fields:{project:{...project,key:"OTHER"}}}));
    expect(await user.write(payloads[0]!,marker)).toMatchObject({code:"NOT_AVAILABLE"});
    requestJira.mockImplementationOnce(async()=>{vi.setSystemTime(300);return reply(project);});
    expect(await user.write(payloads[1]!,marker)).toMatchObject({code:"DISABLED"});
    expect(requestJira.mock.calls.map(call=>call[1].method)).toEqual([undefined,undefined]);
  } finally {vi.useRealTimers();vi.unstubAllEnvs();}
});
