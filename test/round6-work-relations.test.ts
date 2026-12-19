import {expect,test,vi} from "vitest";
import {forgeJiraWorkPort} from "../src/forge/hosts/jira-write-forge";
import {createWorkspace,InMemoryRecordStore,InMemoryDerivedLedger,ManualClock} from "../src/domain/workspace";
// @ts-expect-error Synthetic workspace fixtures are plain JS.
import {fakeDirectory,fakeRunControl,fakeRequests} from "./fixtures/workspace-scenario.mjs";

const request=vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:()=>({requestJira:request})},
  route:(parts:TemplateStringsArray,...values:string[])=>String.raw(parts,...values)
}));
const actor={installationId:"site",accountId:"me"};
function issue(id:string,owner:string,extra:Record<string,unknown>={},project="12"){
  return {id,key:"WORK-"+id,fields:{project:{id:project},assignee:{accountId:owner},summary:"Work "+id,
    status:{name:"Open",statusCategory:{key:"new"}},...extra}};
}
const type={name:"Blocks",outward:"blocks",inward:"is blocked by"};
const response=(issues:unknown[])=>({ok:true,json:async()=>({issues,isLast:true})});
const primary=issue("10","me",{issuelinks:[
  {type,outwardIssue:{id:"21"}},{type,outwardIssue:{id:"21"}},{type,inwardIssue:{id:"22"}},
  {type,outwardIssue:{id:"23"}},{type,outwardIssue:{id:"24"}},
  {type,outwardIssue:{id:"25"}},{type,outwardIssue:{id:"26"}},
  {type:{...type,outward:"relates to"},outwardIssue:{id:"27"}},
  {type,inwardIssue:{id:"28 OR true"}}
]});
const watched=issue("11","owner",{watches:{isWatching:true,watchers:[{accountId:"private-user"}]}});
const sources=[primary,watched,issue("12","owner",{watches:{watchCount:2}})];
function setup(){
  const ws=createWorkspace({store:new InMemoryRecordStore(),ledger:new InMemoryDerivedLedger(),
    clock:new ManualClock("2026-12-18T00:00:00.000Z"),directory:fakeDirectory(),runs:fakeRunControl(),
    jira:forgeJiraWorkPort(),requests:fakeRequests()});
  return async()=>{
    const result=await ws.listMyTasks(actor,{requestId:"read"});
    if(!result.ok) throw Error(result.code);
    return result.data;
  };
}
test("My Tasks rechecks watched and linked issues in the viewer scope and drops revoked contributions",async()=>{
  const load=setup();
  request.mockReset().mockResolvedValueOnce(response(sources)).mockResolvedValueOnce(response([
    ...sources,issue("21","other"),issue("22","other"),issue("24","me"),issue("25",""),issue("26","other")
  ]));
  const first=await load();
  expect(first.total).toBe(2);
  const rows=first.list!.rows;
  expect(rows.find(r=>r.issueKey==="WORK-11")?.relations).toEqual([{type:"watching",issueId:"11"}]);
  const assigned=rows.find(r=>r.issueKey==="WORK-10")!;
  expect(assigned.relations).toEqual([
    {type:"assigned",issueId:"10"},{type:"blocking_others",issueId:"21"},
    {type:"blocking_others",issueId:"26"},{type:"dependency",issueId:"22"}
  ]);
  expect(JSON.stringify(first)).not.toContain("private-user");
  expect(request).toHaveBeenCalledTimes(2);
  const calls=request.mock.calls.map(c=>JSON.parse(c[1].body));
  expect(calls[0].fields).toEqual(expect.arrayContaining(["watches","issuelinks"]));
  expect(calls[1].jql).toMatch(/^id in \([0-9, ]+\)$/i);
  expect(calls[1].jql).not.toMatch(/27|28/);
  request.mockResolvedValueOnce(response(sources)).mockResolvedValueOnce(response([primary]));
  const after=await load();
  expect(after.total).toBe(1);
  expect(after.list!.rows[0]?.relations).toEqual([{type:"assigned",issueId:"10"}]);
  expect(after.list!.rows[0]!.priority.score).toBeLessThan(assigned.priority.score);
});

test("a failed recheck returns partial coverage without stale Jira rows",async()=>{
  request.mockReset().mockResolvedValueOnce(response(sources)).mockResolvedValueOnce({ok:false});
  expect(await setup()()).toMatchObject({total:0,coverage:{jiraComplete:false}});
});

test("rechecks at most 100 IDs per request and keeps a malformed first page marked incomplete",async()=>{
  const items=Array.from({length:101},(_,i)=>issue(String(1000+i),"me"));
  request.mockReset().mockResolvedValueOnce({ok:true,json:async()=>({
    issues:[null,...items.slice(0,99)],isLast:false,nextPageToken:"more"
  })}).mockResolvedValueOnce(response(items.slice(99)))
    .mockResolvedValueOnce(response(items.slice(0,100))).mockResolvedValueOnce(response(items.slice(100)));
  const snapshot=await setup()();
  expect(snapshot.total).toBe(101);
  expect(snapshot.coverage.jiraComplete).toBe(false);
  const bodies=request.mock.calls.map(c=>JSON.parse(c[1].body));
  expect(bodies[1].nextPageToken).toBe("more");
  expect(bodies.slice(2).map(b=>b.jql.split(",").length)).toEqual([100,1]);
});
