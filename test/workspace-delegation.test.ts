import {DatabaseSync} from "node:sqlite";
import {expect,test} from "vitest";
import type {PersonalTask,TeamInfo} from "../src/domain/workspace";
import {RevisionStore} from "../src/forge/storage";
import {WorkspaceDelegation,type WorkspaceGrantSource,type WorkspaceDelegationRequest} from "../src/forge/workspace-delegation";

const at="2026-01-01T00:00:00Z";
function setup(overrides:Partial<WorkspaceDelegationRequest>={}) {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const task:PersonalTask={id:"todo",ownerId:"owner",installationId:"site",status:"open",
    title:"Private title",description:"Private description",notes:"Private notes",
    attachments:[{id:"a",name:"Private file",objectKey:"secret-key"}],
    priority:null,startDate:null,dueDate:null,dueTime:null,estimateMinutes:null,tags:[],checklist:[],
    recurrence:null,occurrences:{},block:null,reminders:[],timeEntries:[],timer:null,jiraIssueId:null,
    links:{issueIds:[],requestIds:[],candidateIds:[]},seq:1,createdAt:at,updatedAt:at,
    accessVersion:1,access:{mode:"teams",teamIds:["blue"],agentIds:[],grantedAt:{blue:at},
      consents:[],fields:{notes:true,attachments:true}}};
  const team:TeamInfo={ownerId:"owner",installationId:"site",teamId:"blue",scope:"personal",active:true,
    members:[{agentId:"qa",role:"leader",joinedAt:at},{agentId:"pm",role:"member",joinedAt:at}]};
  const current:WorkspaceGrantSource={task,team,enabled:true,now:1,deadline:9000,stopEpoch:0,
    approvalValid:true,approvalVersion:1,budgetAvailable:true};
  const request:WorkspaceDelegationRequest={installationId:"site",accountId:"owner",taskId:"todo",
    teamId:"blue",members:["qa"],deadline:9000,...overrides};
  const open=()=>new WorkspaceDelegation(store,request,()=>current);
  return {task,team,current,db,open,entry:open(),request};
}

test("claimed inputs are scoped, minimal and never persisted in a plan",async()=>{
  const {entry,open,db,request}=setup();
  const receipt=await entry.start("one");
  expect(await open().start("one")).toEqual(receipt);
  const id=receipt.pending[0]!;
  await expect(entry.inputFor(id)).rejects.toThrow();
  expect(await entry.collaboration.claim(id)).toMatchObject({rootTaskId:"todo",target:"qa",deadline:9000});
  expect(await open().inputFor(id)).toEqual({taskId:"todo",accessVersion:1,title:"Private title"});
  request.fields=["notes"];
  await expect(open().inputFor(id)).rejects.toThrow();
  expect(JSON.stringify(db.prepare("SELECT body FROM docket_state").all())).not.toMatch(/Private|secret-key/);
});

test("only explicitly selected authorized fields reach the model, never object keys",async()=>{
  const {entry,task}=setup({fields:["attachments","notes"]});
  task.access.fields.notes=false;
  await expect(entry.start("one")).rejects.toThrow();
  task.access.fields.notes=true;
  const id=(await entry.start("one")).pending[0]!;
  await entry.collaboration.claim(id);
  expect(await entry.inputFor(id)).toEqual({taskId:"todo",accessVersion:1,title:task.title,
    notes:task.notes,attachments:[{id:"a",name:"Private file"}]});
  task.access.fields.attachments=false;
  await expect(entry.inputFor(id)).rejects.toThrow();
});

test("leaders need consent after joining and every participant must still be eligible",async()=>{
  const {entry,task,team}=setup({members:["qa","pm"]});
  team.members[0]!.joinedAt="2026-02-01T00:00:00Z";
  await expect(entry.start("one")).rejects.toThrow();
  task.access.consents.push("blue/qa");
  const id=(await entry.start("one")).pending[0]!;
  team.members=team.members.slice(0,1);
  await expect(entry.collaboration.claim(id)).rejects.toThrow();
});

test("cross-scope, malformed or stale requests never grant access",async()=>{
  const {team,task,entry}=setup();
  team.scope="shared";
  await expect(entry.start("a")).rejects.toThrow();
  team.scope="personal";
  task.ownerId=team.ownerId="other";
  await expect(entry.start("b")).rejects.toThrow();
  task.ownerId=team.ownerId="owner";
  task.access.grantedAt.blue="invalid";
  await expect(entry.start("c")).rejects.toThrow();
  await expect(setup({deadline:9001}).entry.start("d")).rejects.toThrow();
  await expect(setup({fields:["links" as never]}).entry.start("e")).rejects.toThrow();
});

test("output requires trusted run access, remains reviewable only until revocation",async()=>{
  const {entry,task,current}=setup();
  const id=(await entry.start("one")).pending[0]!;
  await entry.collaboration.claim(id);
  const done={type:"delegate-event",intentId:id,idempotencyKey:"done",expectedVersion:1,
    event:{type:"result",member:"qa",ref:"run:"+id}} as const;
  await expect(entry.collaboration.transition(done)).rejects.toThrow();
  current.canReadRun=(_,ref)=>ref==="run:"+id;
  expect(await entry.collaboration.transition(done)).toMatchObject({status:"review-required"});
  expect(task.status).toBe("open");
  task.accessVersion++;
  await expect(entry.collaboration.snapshot()).rejects.toThrow();
});

test("revalidation rejects edited input, stop and withdrawn AI access after claim",async()=>{
  const {entry,task,current}=setup();
  const id=(await entry.start("one")).pending[0]!;
  await entry.collaboration.claim(id);
  current.stopEpoch++;
  await expect(entry.inputFor(id)).rejects.toThrow();
  current.stopEpoch--;
  task.title="changed";
  await expect(entry.inputFor(id)).rejects.toThrow();
  task.title="Private title";
  task.access.mode="none";
  await expect(entry.inputFor(id)).rejects.toThrow();
});
