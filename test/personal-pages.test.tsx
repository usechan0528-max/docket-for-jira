import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,test,vi} from "vitest";
import {
  ApprovalInbox, ApprovalList, MyTasks, TaskList, loadApprovals, loadTasks, submitTask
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

test("the inbox reads only, preserving untrusted diffs as text without decision controls",async()=>{
  invoke.mockClear();
  invoke.mockResolvedValueOnce({ok:true,data:{total:1,items:[{
    id:"a",status:"pending",action:"post_comment",reason:"Check build",risk:"medium",expiresAt:1700000000000,
    target:{projectId:"12",issueKey:"ABC-1"},diff:[{field:"comment",before:null,after:"<script>"}],
    requirements:[{awaiting:["Alex"]}],canDecide:true
  }]}});
  const html=renderToStaticMarkup(<ApprovalList items={await loadApprovals()}/>);
  expect(html).toContain("ABC-1");
  expect(html).toContain("Alex");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/<button|<script>/);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("approval.call",{action:"list"});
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
