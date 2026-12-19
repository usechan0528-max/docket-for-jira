import {DatabaseSync} from "node:sqlite";
import {expect,test} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {CollaborationService, type CollaborationGrant} from "../src/forge/collaboration";

const task = {taskId:"task",rootTaskId:"root",teamId:"blue",deadline:9000,path:["lead"],sourceRefs:["issue"]};
const begin = {type:"delegate",task:{...task,parentTaskId:"root",requester:"owner",goal:"Assess risk",
  origin:"messenger",mode:"full",strategy:"parallel",completion:"evidence",reportTo:"team",recurrence:"once"},
  members:["qa","pm"],expectedVersion:0,idempotencyKey:"task-start"} as const;

function setup(){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const current:CollaborationGrant={
    scope:{installationId:"site",area:"personal",ownerId:"owner"},
    taskId:"task",actor:"owner",teamId:"blue",rootTaskId:"root",deadline:9000,now:1,
    enabled:true,approvalVersion:1,approvalValid:true,stopEpoch:0,accessVersion:1,
    permitted:()=>true,shareable:r=>r!=="dm",owner:"owner",leader:"manager",offsetMinutes:0,
    allowDraft:true,budgetAvailable:true
  };
  return {current,db,service:new CollaborationService(store,()=>current)};
}

test("atomic handoff binds the worker result to its claimed intent and retains other parallel work", async()=>{
  const {service,db}=setup();
  const first=await service.transition(begin);
  expect(first.pending).toHaveLength(2);
  expect(await service.transition(begin)).toEqual(first);
  await expect(service.transition({...begin,members:["other"]})).rejects.toThrow("IDEMPOTENCY");
  const [qa,pm]=first.pending;
  const results=await Promise.allSettled([service.claim(qa!),service.claim(qa!)]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const done={type:"delegate-event",intentId:qa,event:{type:"result",member:"qa",ref:"qa-result"},
    idempotencyKey:"done",expectedVersion:1} as const;
  await expect(service.transition({...done,event:{...done.event,member:"pm"}})).rejects.toThrow();
  const partial=await service.transition(done);
  expect(partial.pending).toEqual([pm]);
  expect((await service.claim(pm!)).rootTaskId).toBe("root");
  const result=await service.transition({...done,intentId:pm,idempotencyKey:"done-pm",expectedVersion:2,
    event:{type:"result",member:"pm",ref:"pm-result"}});
  expect(result).toMatchObject({version:3,status:"review-required",pending:[]});
  await expect(service.transition({type:"delegate-event",event:{type:"accept"},idempotencyKey:"accept",
    expectedVersion:1})).rejects.toThrow("VERSION");
  db.close();
});

test("replaying commands and claiming plans always rechecks consent, approval, epoch and task scope",async()=>{
  const {current,service}=setup();
  const first=await service.transition(begin);
  const id=first.pending[0]!;
  for(const change of [{permitted:()=>false},{actor:"manager"},{approvalValid:false},
    {approvalVersion:2},{accessVersion:2},{stopEpoch:1},{enabled:false},{now:9000}]) {
    const original={...current};
    Object.assign(current,change);
    await expect(service.claim(id)).rejects.toThrow();
    await expect(service.transition(begin)).rejects.toThrow();
    Object.assign(current,original);
  }
  current.scope={area:"project",installationId:"site",projectId:"owner"};
  expect(await service.snapshot()).toBeNull();
  await expect(service.claim(id)).rejects.toThrow();
  current.scope={area:"personal",installationId:"other",ownerId:"owner"};
  expect(await service.snapshot()).toBeNull();
});

test("meeting pauses invalidate in-flight work and meeting actions remain pending approvals",async()=>{
  const {service}=setup();
  const meeting=await service.transition({type:"meeting",meeting:{...task,members:["qa"],automatic:true,
    agenda:"Ship?",type:"release-review",mode:"independent",facilitator:"owner",reportTo:"team"},
    idempotencyKey:"begin",expectedVersion:0});
  await service.claim(meeting.pending[0]!);
  await service.transition({type:"meeting-event",event:{type:"pause"},expectedVersion:1,idempotencyKey:"pause"});
  const resumed=await service.transition({type:"meeting-event",event:{type:"resume"},expectedVersion:2,
    idempotencyKey:"resume"});
  const complete={type:"meeting-event",expectedVersion:3,idempotencyKey:"finish",
    event:{type:"opinion",member:"qa",ref:"test",stance:"open",proposal:{owner:"qa",ref:"rerun",due:8000}}} as const;
  await expect(service.transition({...complete,intentId:meeting.pending[0]})).rejects.toThrow();
  await service.claim(resumed.pending[0]!);
  expect(await service.transition({...complete,intentId:resumed.pending[0]}))
    .toMatchObject({status:"closed",pending:[]});
  expect((await service.snapshot())?.workflow).toMatchObject({value:{minutes:{pendingApproval:[{ref:"rerun"}]}}});
});

test("reports yield a draft once and never request direct publication",async()=>{
  const {service,current}=setup();
  const command={type:"report",event:{...task,incidentId:"event",version:1,severity:"High"},
    expectedVersion:0,idempotencyKey:"report"} as const;
  const result=await service.transition(command);
  current.permitted=m=>m!=="manager";
  await expect(service.claim(result.pending[0]!)).rejects.toThrow();
  current.permitted=()=>true;
  expect(await service.claim(result.pending[0]!)).toMatchObject({action:"report-draft",target:"manager"});
  const replay=await service.transition({...command,idempotencyKey:"dup",expectedVersion:1});
  expect(replay.pending).toHaveLength(0);
  await expect(service.claimedPlan(result.pending[0]!)).resolves.toMatchObject({type:"report"});
  current.permitted=m=>m!=="manager";
  await expect(service.claimedPlan(result.pending[0]!)).rejects.toThrow("NOT_AVAILABLE");
});

test("a corrected incident invalidates the previous draft and cannot change task boundaries",async()=>{
  const {service}=setup();
  const event={...task,incidentId:"release",version:1,severity:"High" as const};
  const first=await service.transition({type:"report",event,expectedVersion:0,idempotencyKey:"first"});
  await service.claim(first.pending[0]!);
  const next=await service.transition({type:"report",event:{...event,version:2},expectedVersion:1,idempotencyKey:"new"});
  expect(next.pending).toHaveLength(1);
  await expect(service.claimedPlan(first.pending[0]!)).rejects.toThrow("STALE_INTENT");
  await expect(service.claim(first.pending[0]!)).rejects.toThrow("STALE_INTENT");
  await expect(service.transition({type:"report",event:{...event,taskId:"other"},expectedVersion:2,idempotencyKey:"other"}))
    .rejects.toThrow("INVALID_TRANSITION");
});
