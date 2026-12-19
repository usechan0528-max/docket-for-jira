import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,test,vi} from "vitest";
import {
  ApprovalInbox, ApprovalList, MyTasks, TaskList, loadApprovals, loadTasks, readFailure, submitTask
} from "../ui/shell/PersonalPages";

const invoke=vi.hoisted(()=>vi.fn());
vi.mock("@forge/bridge",()=>({invoke}));

test("personal pages withhold content until checked and reject unavailable snapshots",async()=>{
  expect(renderToStaticMarkup(<MyTasks/>)).toContain("Loading");
  expect(renderToStaticMarkup(<ApprovalInbox/>)).toContain("Loading");
  invoke.mockResolvedValueOnce({ok:false,data:{items:[{title:"Secret"}]}});
  await expect(loadTasks()).rejects.toThrow();
  invoke.mockResolvedValueOnce({ok:true,data:{items:[{id:"incomplete"}]}});
  await expect(loadApprovals()).rejects.toThrow();
});

test("task rows expose only permitted fields and updates send the displayed version once",async()=>{
  const task={id:"private",version:8,title:"<private>",dueDate:null,status:"open",trackedMinutes:12,
    timer:null,access:{mode:"teams",teamIds:["qa"]},notes:"Sensitive note"};
  invoke.mockResolvedValueOnce({body:{ok:true,data:{items:[task]}}});
  const items=await loadTasks();
  const html=renderToStaticMarkup(<TaskList tasks={items} onSave={()=>{}} teams={[]}/>);
  expect(html).toContain("&lt;private&gt;");
  expect(html).toContain("Revoke AI access");
  expect(html).not.toContain("Sensitive note");
  invoke.mockClear();
  invoke.mockResolvedValueOnce({ok:false,code:"VERSION_CONFLICT"});
  await expect(submitTask({action:"command",taskId:"private",expectedVersion:8,command:{type:"complete"}})).rejects.toThrow();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("workspace.call",{
    action:"command",taskId:"private",expectedVersion:8,idempotencyKey:expect.any(String),command:{type:"complete"}
  });
});

test("an unconfirmed approval read hides data without claiming access was revoked",()=>{
  expect(readFailure("approvals","NOT_AVAILABLE")).toBe("revoke");
  expect(readFailure("approvals","RESULT_UNKNOWN")).toMatch(/could not confirm/i);
  expect(readFailure("tasks","NOT_AVAILABLE")).toMatch(/could not be verified/i);
});

test("the inbox reads only, preserving untrusted diffs as text without decision controls",async()=>{
  invoke.mockClear();
  invoke.mockResolvedValueOnce({ok:true,data:{total:1,items:[{
    id:"a",status:"pending",action:"post_comment",reason:"Check build",risk:"medium",expiresAt:1700000000000,
    target:{projectId:"12",issueKey:"ABC-1"},diff:[{field:"comment",before:null,after:"<script>"}],
    requirements:[{id:"default",mode:"single",approvedBy:[],awaiting:["Alex"],satisfied:false}],canDecide:true
  }]}});
  const html=renderToStaticMarkup(<ApprovalList items={await loadApprovals()}/>);
  expect(html).toContain("ABC-1");
  expect(html).toContain("Alex");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/<button|<script>/);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("approval.call",{action:"list"});
});

test("A007: view the same task fields through a read-only request from My Tasks",async()=>{
  const {assignmentText,readAssignment}=await import("../ui/messenger/Assignment");
  const assignment={target:"PAY-142",members:["qa"],recurrence:"weekly",schedule:"Monday 10:00 KST",
    deadline:Date.parse("2026-12-21T01:00:00Z"),completion:"verify report link",threadId:"thread"};
  invoke.mockResolvedValueOnce({ok:true,workflow:{taskId:"task",status:"running",assignment}});
  const result=await readAssignment({roomId:"room",scopeKey:"session",messageId:"m"});
  expect(result).toContain(assignmentText(assignment));
  for(const value of ["task","PAY-142","qa","Monday 10:00 KST","verify report link","thread","2026-12-21"])
    expect(result).toContain(value);
  expect(invoke).toHaveBeenLastCalledWith("messenger.apply",expect.objectContaining({
    action:{type:"workflow",event:"details",messageId:"m"}}));
});

test("B-006: the inbox shows a completed Any vote and pending requester confirmation independently",async()=>{
  const request={id:"a",status:"pending",action:"post_comment",reason:"Check build",risk:"medium",
    expiresAt:1700000000000,target:{projectId:"12",issueKey:"ABC-1"},diff:[],
    requirements:[
      {id:"default",mode:"single",approvedBy:[],awaiting:["Mina"],satisfied:false},
      {id:"<review>",mode:"any",approvedBy:["Alex"],awaiting:[],satisfied:true}
    ]};
  invoke.mockResolvedValueOnce({ok:true,data:{items:[request]}});
  const html=renderToStaticMarkup(<ApprovalList items={await loadApprovals()}/>);
  expect(html).toContain("pending");
  expect(html).toContain("Requester confirmation");
  expect(html).toContain("Waiting on Mina");
  expect(html).toContain("Any one");
  expect(html).toContain("&lt;review&gt;");
  expect(html).toContain("Satisfied");
  expect(html).toContain("Approved by Alex");
  expect(html).not.toMatch(/Waiting on Alex|<button|<review>/);
});

test("the inbox shows only the current step of a sequential rule and no stale wait after expiry",async()=>{
  const request={id:"b",status:"pending",action:"post_comment",reason:"Review",risk:"medium",
    expiresAt:1700000000000,target:{projectId:"12"},diff:[],
    requirements:[{id:"release",mode:"sequential",approvers:["Mina","Alex","Jin"],
      approvedBy:["Mina"],awaiting:["Alex"],satisfied:false}]};
  invoke.mockResolvedValueOnce({ok:true,data:{items:[request]}});
  const html=renderToStaticMarkup(<ApprovalList items={await loadApprovals()}/>);
  expect(html).toContain("In order");
  expect(html).toContain("Approved by Mina");
  expect(html).toContain("Waiting on Alex");
  expect(html).not.toContain("Jin");
  invoke.mockResolvedValueOnce({ok:true,data:{items:[{...request,status:"expired"}]}});
  expect(renderToStaticMarkup(<ApprovalList items={await loadApprovals()}/>)).not.toContain("Waiting on");
});

test("failure envelopes preserve safe host codes without successful response data", async()=>{
  const {hostCall} = await import("../ui/shell/ProjectPages");
  invoke.mockResolvedValueOnce({body:{ok:false,code:"DISABLED"}});
  await expect(hostCall("project.call",{action:"analysis.analyzeNow"})).rejects.toThrow("DISABLED");
  invoke.mockResolvedValueOnce({ok:false,code:"VERSION_CONFLICT"});
  await expect(loadTasks()).rejects.toThrow("VERSION_CONFLICT");
  invoke.mockResolvedValueOnce({ok:true});
  await expect(hostCall("project.call",{action:"settings.view"})).rejects.toThrow();
});

test("personal controls distinguish manual entries, timers and occurrence history without showing notes",async()=>{
  const task={id:"mine",version:2,title:"Daily review",dueDate:null,status:"open",trackedMinutes:60,
    timer:null,access:{mode:"none",teamIds:[]},notes:"Private body",recurrence:{freq:"daily",interval:1},
    occurrences:{"2026-12-16":"skipped"},checklist:[{id:"c",text:"<evidence>",done:true}],
    timeEntries:["manual","timer"].map(source=>({source,id:source,start:"2026-12-16T01:00:00Z",end:"2026-12-16T01:30:00Z"}))};
  invoke.mockResolvedValueOnce({ok:true,data:{items:[task]}});
  const tasks=await loadTasks();
  const html=renderToStaticMarkup(<TaskList tasks={tasks} teams={[]} onSave={()=>{}}/>);
  for(const label of ["Checklist · 1 of 1","&lt;evidence&gt;","Manual · 30 min","Timer · 30 min",
    "2026-12-16 · skipped","Reopen occurrence","Complete series"]) expect(html).toContain(label);
  expect(html).toContain("Confirm deletion");
  expect(html).not.toContain("Private body");
  expect(html).not.toContain("Mark done");
});
