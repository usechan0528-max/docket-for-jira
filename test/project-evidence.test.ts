import { beforeEach, expect, test, vi } from "vitest";
import { projectEvidence } from "../src/forge/project-evidence";

const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default:{ asUser:()=>({ requestJira:request }) },
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args.map(encodeURIComponent))
}));
const scope = {installationId:"site", projectId:"12"};
const updated = "2026-12-18T08:30:00.000+0900";
const fields = {
  status:{ name:"Open", statusCategory:{key:"new"} }, labels:["qa"], project:{id:"12"}, updated,
  creator:{accountId:"user"},created:updated,description:null
};
const issue = {id:"31",key:"PAY-31",fields};
const response = (data:unknown,status=200) => request.mockResolvedValueOnce({ok: status===200,status,json:async()=>data});
const empty = {startAt:0,total:0,comments:[]};
beforeEach(()=>request.mockReset());

test("read-only enhanced JQL search filters metadata and follows opaque page tokens",async()=>{
  const port = projectEvidence(scope);
  response({issues:[issue],nextPageToken:"A&1",isLast:false});
  response({issues:[],isLast:true});
  const page = await port.listIssues("12",null);
  expect(page).toEqual({next:"A&1",issues:[{issueId:"31",issueKey:"PAY-31",projectId:"12",
    statusCategory:"new",updatedAt:updated,labels:["qa"]}]});
  expect(await port.listIssues("12",page.next)).toEqual({issues:[],next:null});
  const url = new URL(request.mock.calls[1]![0],"https://example.test");
  expect(url.pathname).toBe("/rest/api/3/search/jql");
  expect(url.searchParams.get("nextPageToken")).toBe("A&1");
  expect(url.searchParams.get("jql")).toContain("project = 12");
});

test("unreadable listings and malformed pages cannot complete reconciliation",async()=>{
  const port = projectEvidence(scope);
  await expect(port.listIssues("12 OR 1=1",null)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  for(const [page,status] of [
    [{issues:[],isLast:false},200], [{issues:[],nextPageToken:"same"},200],
    [{issues:[{...issue,fields:{...fields,project:{id:"42"}}}]},200],
    [{issues:[{...issue,fields:{...fields,labels:[null]}}]},200],
    [{issues:[]},403],[{issues:[]},500]
  ] as const){
    response(page,status);
    await expect(port.listIssues("12","same")).rejects.toThrow();
  }
});

test("project fetching includes labels, status and the Jira millisecond version",async()=>{
  response(issue);response(empty);response(issue);
  const result = await projectEvidence(scope).getIssue("31");
  expect(result).toMatchObject({kind:"facts",labels:["qa"],facts:{
    installationId:"site",projectId:"12",issueId:"31",issueKey:"PAY-31",
    status:{name:"Open",category:"new"},sourceVersion:Date.parse(updated),sources:[],complete:true
  }});
  expect(request.mock.calls[0]?.[0]).toContain("labels");
  expect(request).toHaveBeenCalledTimes(3);
});

test("permission loss, issue move and transient failures are distinct across collection",async()=>{
  const port = projectEvidence(scope);
  for(const status of [401,403,404]){
    response(null,status);
    expect(await port.getIssue("31")).toEqual({kind:"unavailable"});
  }
  response(null,503);
  await expect(port.getIssue("31")).rejects.toThrow();
  response(issue);response(null,429);
  expect(await port.getIssue("31")).toMatchObject({kind:"facts",facts:{complete:false,failedStage:"comments",sources:[]}});
  response(issue);response(null,403);
  expect(await port.getIssue("31")).toEqual({kind:"unavailable"});
  response(issue);response(empty);response(null,403);
  expect(await port.getIssue("31")).toEqual({kind:"unavailable"});
  const moved = {...issue, fields:{...fields,project:{id:"77"}}};
  response(moved);
  expect(await port.getIssue("31")).toEqual({kind:"moved",projectId:"77"});
  response(issue);response(empty);response(moved);
  expect(await port.getIssue("31")).toEqual({kind:"moved",projectId:"77"});
});
