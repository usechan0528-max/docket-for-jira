import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,test,vi} from "vitest";
import {loadPersonal,submitTask} from "../ui/shell/PersonalPages";
import {WorkView,workSnapshot} from "../ui/shell/WorkView";

const invoke=vi.hoisted(()=>vi.fn());
const getContext=vi.hoisted(()=>vi.fn());
vi.mock("@forge/bridge",()=>({invoke,view:{getContext}}));
const row={itemId:"jira:42",kind:"jira",taskId:null,issueKey:"PAY-42",title:"Review <release>",
  status:"in_progress",jiraStatus:{name:"In review"},dueDate:"2026-12-19",due:"today",
  relations:[{type:"assigned"},{type:"promised"}],priority:{score:30,
    factors:[{factor:"urgency",value:1,contribution:30},{factor:"promise",value:null,contribution:0}]}};
const base={today:"2026-12-19",timeZone:"UTC",assumedUtc:true,versions:{settings:4},defaultTeamId:null,
  dayPreview:{date:"2026-12-19",capacityMinutes:480,totalMinutes:60,
    suggestions:[{itemId:"jira:42",estimateMinutes:60}],defer:[],conflicts:[]},
  list:{rows:[row]},coverage:{jiraComplete:false},myDay:[],conflicts:[],total:1,smartLists:[]};
const snapshots=[
  {...base,view:"list"},
  {...base,view:"board",board:{columns:[{id:"in_progress",itemIds:["jira:42"]}]}},
  {...base,view:"calendar",calendar:{days:[{date:base.today,entries:[{itemId:"jira:42"}]},
    {date:"2026-12-20",entries:[{itemId:"jira:42"}]}],outside:[],unscheduled:[]}},
  {...base,view:"timeline",timeline:{bars:[{itemId:"jira:42",start:base.today,end:base.today}],unscheduled:[]}}
];

test.each(snapshots)("renders the authorized $view snapshot without counting occurrences twice",value=>{
  const html=renderToStaticMarkup(<WorkView work={workSnapshot.parse(value)} filter="all"
    onView={()=>{}} onPlan={()=>{}} personal={()=>null}/>);
  expect(html).toContain("Plan My Day");
  expect(html).toContain("60 min");
  expect(html).toContain("PAY-42");
  expect(html).toContain("Review &lt;release&gt;");
  expect(html).toContain("1 of 1");
  expect(html).toContain("UTC");
  expect(html).toContain("Jira results may be incomplete");
  expect(html).not.toContain("Mark done");
  expect(html).not.toContain("Edit task order");
});

test("manual order is only editable from the complete unfiltered list",()=>{
  const work=workSnapshot.parse({...base,view:"list",sort:"manual",coverage:{jiraComplete:true}});
  const display=(filter:string,filtered:boolean)=>renderToStaticMarkup(<WorkView work={work}
    filter={filter} filtered={filtered} onSort={()=>{}} onPlan={()=>{}} onView={()=>{}} personal={()=>null}/>);
  expect(display("all",false)).toContain("Use recommended order");
  expect(display("open",false)).not.toContain("Use recommended order");
  expect(display("all",true)).not.toContain("Use recommended order");
});

test("rejects duplicate work and missing projections",()=>{
  expect(workSnapshot.safeParse({...base,view:"board"}).success).toBe(false);
  expect(workSnapshot.safeParse({...base,view:"list",total:2,list:{rows:[row,row]}}).success).toBe(false);
});

test("only the calendar hint travels from Forge context to time-sensitive workspace calls",async()=>{
  getContext.mockResolvedValue({timezone:"Asia/Seoul",accountId:"untrusted",cloudId:"other"});
  invoke.mockResolvedValue({ok:true,data:{items:[]}});
  await loadPersonal();
  expect(invoke).toHaveBeenCalledWith("workspace.call",{action:"myTasks",timeZone:"Asia/Seoul",filters:{statuses:["todo","in_progress","done"]}});
  await submitTask({action:"quickAdd",expectedVersion:0,input:{text:"Review today"}});
  expect(invoke).toHaveBeenLastCalledWith("workspace.call",{action:"quickAdd",timeZone:"Asia/Seoul",
    expectedVersion:0,input:{text:"Review today"},idempotencyKey:expect.any(String)});
  getContext.mockReset();
});

test("reloads the saved server view and saves changes against the displayed settings version",async()=>{
  invoke.mockImplementation(async (_,payload)=>({ok:true,data:payload.action==="myTasks"?snapshots[1]:{items:[]}}));
  const data=await loadPersonal();
  expect(data.work?.view).toBe("board");
  expect(invoke).toHaveBeenCalledWith("workspace.call",{action:"myTasks",filters:{statuses:["todo","in_progress","done"]}});
  await loadPersonal("sl-one");
  expect(invoke).toHaveBeenCalledWith("workspace.call",{action:"myTasks",smartListId:"sl-one"});
  await submitTask({action:"savePreferences",expectedVersion:4,input:{lastView:"timeline"}});
  expect(invoke).toHaveBeenLastCalledWith("workspace.call",{action:"savePreferences",expectedVersion:4,
    input:{lastView:"timeline"},idempotencyKey:expect.any(String)});
  invoke.mockImplementation(async (_,payload)=>payload.action==="myTasks"?{ok:false,data:snapshots[1]}:
    {ok:true,data:{items:[],defaults:{teamId:"personal",version:8}}});
  expect(await loadPersonal()).toMatchObject({work:null,defaults:{teamId:"personal",version:8}});
});

test("relationship counts include each visible work item once",()=>{
  const relations=[{type:"waiting"},{type:"waiting"},{type:"needs_review"}];
  const work=workSnapshot.parse({...base,view:"list",list:{rows:[{...row,relations}]}});
  const display=(filter:string)=>renderToStaticMarkup(<WorkView work={work} filter={filter}
    onView={()=>{}} onPlan={()=>{}} personal={()=>null}/>);
  expect(display("all")).toContain("Waiting on others 1 · Needs review 1");
  expect(display("done")).toContain("Waiting on others 0 · Needs review 0");
});

test("shows capacity, dependency dates and weighted priority without disclosing a hidden dependency",()=>{
  const work=workSnapshot.parse({...base,view:"list",list:{rows:[{...row,priority:{score:30,
    factors:[{factor:"urgency",value:1,weight:30,contribution:30}]}}]},conflicts:[
    {type:"overload",date:base.today,itemIds:[row.itemId],minutes:130,capacityMinutes:90},
    {type:"dependency_order",itemId:row.itemId,dependsOn:"SECRET-2",dueDate:base.today,dependencyDueDate:"2026-12-21"}]});
  const html=renderToStaticMarkup(<WorkView work={work} filter="all" onView={()=>{}} onPlan={()=>{}} personal={()=>null}/>);
  expect(html).toContain("40 min over capacity");
  expect(html).toContain("30 of 30 points");
  expect(html).not.toMatch(/SECRET-2|2026-12-21/);
});
