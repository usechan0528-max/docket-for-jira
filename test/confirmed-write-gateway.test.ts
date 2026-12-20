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

test("choice lookup only returns named values for the current project and issue",async()=>{
  const {jiraChoices}=await import("../src/forge/hosts/jira-write-forge");
  const project={id:"33",key:"REL"};
  const reply=(data:unknown)=>({ok:true,status:200,json:async()=>data});
  requestJira.mockClear();
  requestJira.mockResolvedValueOnce(reply({fields:{project}}));
  expect(await jiraChoices("42","priority","34","REL")).toBeNull();
  expect(requestJira).toHaveBeenCalledTimes(1);
  requestJira.mockResolvedValueOnce(reply({fields:{project}})).mockResolvedValueOnce(reply({fields:{}}))
    .mockResolvedValueOnce(reply([{id:"2",name:"High",secret:"omit"},{id:"bad",name:"Invalid"}]));
  expect(await jiraChoices("42","priority","33","REL")).toEqual([{id:"2",name:"High"}]);
  expect(requestJira.mock.lastCall?.[0]).toBe("/rest/api/3/priority");
  requestJira.mockResolvedValueOnce(reply({fields:{project}})).mockResolvedValueOnce(reply({
    transitions:[{id:"31",name:"Start",to:{name:"In progress"}},{id:"42",name:"Unavailable",isAvailable:false}]
  }));
  expect(await jiraChoices("42","transition","33","REL")).toEqual([{id:"31",name:"Start → In progress"}]);
  expect(requestJira.mock.calls.every(call=>!call[1].method)).toBe(true);
});

test("fresh judging installations require current project admin rights and an active write window",async()=>{
  const {writeAccess}=await import("../src/forge/activation");
  const caller={installationId:"fresh",accountId:"admin"};
  const user=forgeJiraGateway(caller).asUser(caller)!;
  const payload={kind:"comment" as const,issueId:"42",body:"Review"};
  const marker={dispatchId:"dsp-"+"b".repeat(32)};
  const reply=(data:unknown)=>({ok:true,status:200,json:async()=>data});
  const target=reply({fields:{project:{id:"33",key:"NEW"}}});
  const rights=(admin:boolean,browse=true)=>reply({permissions:{
    ADMINISTER_PROJECTS:{havePermission:admin},BROWSE_PROJECTS:{havePermission:browse}}});
  vi.useFakeTimers();
  try{
    vi.setSystemTime(2000);
    vi.stubEnv("DOCKET_JUDGING",undefined);
    vi.stubEnv("DOCKET_JUDGE_START","1000");
    vi.stubEnv("DOCKET_JUDGE_WRITES","6");
    expect(writeAccess("fresh","33")?.writes).toBe(6);
    expect(writeAccess("another","44")?.writes).toBe(6);
    for(const permission of [rights(false),rights(true,false)]){
      requestJira.mockReset().mockResolvedValueOnce(target).mockResolvedValueOnce(permission);
      expect(await user.write(payload,marker)).toMatchObject({status:"failed"});
      expect(requestJira.mock.calls.some(c=>c[1].method)).toBe(false);
    }
    requestJira.mockReset().mockResolvedValueOnce(target).mockResolvedValueOnce(rights(true)).mockResolvedValueOnce(reply({id:"99"}));
    expect(await user.write(payload,marker)).toMatchObject({status:"succeeded"});
    expect(requestJira.mock.calls[1]![0]).toContain("projectId=33");
    expect(requestJira.mock.calls[2]![1].method).toBe("POST");
    vi.stubEnv("DOCKET_READ_ONLY_REVIEW","true");
    expect(writeAccess("fresh","33")).toBeNull();
    vi.stubEnv("DOCKET_READ_ONLY_REVIEW",undefined);
    vi.stubEnv("DOCKET_JUDGING","{}");
    expect(writeAccess("fresh","33")).toBeNull();
    vi.stubEnv("DOCKET_JUDGING",undefined);
    vi.setSystemTime(1000+60*86400000);
    expect(writeAccess("fresh","33")).toBeNull();
  }finally{vi.useRealTimers();vi.unstubAllEnvs();}
});
