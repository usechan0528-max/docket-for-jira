import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { ChatStore, type RoomGrant } from "../src/forge/chat";
import { RevisionStore } from "../src/forge/storage";
import { MessengerWorkflow } from "../src/forge/messenger-workflow";
import { initialLedger } from "../src/domain/runs";

const actor = { installationId: "site", accountId: "me" };
async function setup(text: string, dm = false) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const grant: RoomGrant = {
    scope: { installationId:"site", area:"personal", ownerId:"me" },
    scopeKey:"session", title:"Review", canPin:false, canSend:true,
    allowedCommands:["/task","/assign","/review","/report","/meeting","/help"],
    references:[], current:()=>true, canRead:()=>true,
    room: { id:"room", installationId:"site", teamId:"deployment", kind:dm?"dm":"team", leaderId:"pm",
      groups:{}, members:[{id:"me",kind:"human",name:"User"},
        ...(dm?["pm"]:["pm","qa","dev","test"]).map(id=>({id,name:id,kind:"agent" as const}))] }
  };
  const provider = async () => grant;
  const chat = new ChatStore(store, provider);
  const channel = {roomId:"room", scopeKey:"session"};
  await chat.apply(actor,{...channel,requestId:"one",
    action:{type:"send",message:{text,refs:[{kind:"issue",id:"i"}]}}});
  const messageId = (await chat.getRoom(actor,"room"))!.messages[0]!.id;
  const clock = {now:10};
  const workflow = new MessengerWorkflow(store,provider,()=>clock.now);
  return { workflow, grant, store, clock, input:{...channel,messageId}, provider };
}

test.each(["/task Check readiness","/assign @qa Check readiness","/review @qa Check readiness"])(
  "My Tasks controls the original %s only at its displayed version",async text=>{
    const {workflow,input,grant}=await setup(text);
    const {taskId,version}=await workflow.apply(actor,input);
    const reportThreadId=input.messageId;
    expect(await workflow.status(actor,input)).toMatchObject({taskId,reportThreadId});
    expect(await workflow.details(actor,input)).toMatchObject({taskId,version,reportThreadId,delegation:{
      members:[text.startsWith("/task")?"pm":"qa"],recurrence:"once",completion:"Return findings for owner review."
    }});
    const action={type:"assignment-control",operation:"pause",expectedVersion:version,taskId};
    await expect(workflow.advance(actor,input,{...action,taskId:"wrong"})).rejects.toThrow();
    await expect(workflow.advance(actor,input,{...action,operation:"accept"})).rejects.toThrow();
    const paused=await workflow.advance(actor,input,action,"pause-from-tasks");
    expect(paused).toMatchObject({taskId,status:"paused",pending:[]});
    await expect(workflow.advance(actor,input,{...action,operation:"stop"})).rejects.toThrow();
    const resumed=await workflow.advance(actor,input,{...action,operation:"resume",expectedVersion:paused.version});
    expect(resumed).toMatchObject({taskId,status:"running"});
    expect(await workflow.status(actor,input)).toMatchObject({taskId,status:"running",version:resumed.version});
    const cancel={...action,operation:"stop",expectedVersion:resumed.version};
    grant.canSend=false;
    await expect(workflow.advance(actor,input,cancel)).rejects.toThrow();
    grant.canSend=true;
    expect(await workflow.advance(actor,input,cancel)).toMatchObject({taskId,status:"cancelled"});
  }
);

test("only persisted author commands can start a workflow and replay cannot revive it", async () => {
  const {workflow,input,grant} = await setup("/assign @qa @dev Check readiness");
  const result = await workflow.apply(actor,input);
  expect(result.pending).toHaveLength(2);
  expect(await workflow.apply(actor,input)).toEqual(result);
  expect(await workflow.advance(actor,input,{type:"pause"})).toMatchObject({status:"paused",pending:[]});
  expect((await workflow.advance(actor,input,{type:"resume"})).pending).toHaveLength(2);
  expect(await workflow.stop(actor,input)).toMatchObject({status:"cancelled",pending:[]});
  expect(await workflow.apply(actor,input)).toMatchObject({status:"cancelled",pending:[]});
  await expect(workflow.apply({...actor,accountId:"other"},input)).rejects.toThrow();
  await expect(workflow.apply(actor,{...input,messageId:"fake"})).rejects.toThrow();
  grant.canRead = user=>user!=="qa";
  await expect(workflow.status(actor,input)).rejects.toThrow();
});

test("scope changes, emergency stop generations and forged results invalidate access", async () => {
  const {workflow,input,grant,store} = await setup("/task Identify blockers");
  expect((await workflow.apply(actor,input)).pending).toHaveLength(1);
  await expect(workflow.advance(actor,input,{type:"result",member:"pm",ref:"fake"} as any)).rejects.toThrow();
  grant.scopeKey = "changed";
  await expect(workflow.apply(actor,{...input,scopeKey:"changed"})).rejects.toThrow();
  grant.scopeKey = input.scopeKey;
  await store.transition({installationId:"site",area:"execution"},"ledger",initialLedger(),state=>{
    state.safety.stopEpoch++;
    return {state,result:null};
  });
  await expect(workflow.apply(actor,input)).rejects.toThrow();
});

test("meetings cap automatic speakers, replan interventions and refuse DM disclosure", async () => {
  const {workflow,input} = await setup("/meeting release-review Readiness");
  expect((await workflow.apply(actor,input)).pending).toHaveLength(3);
  expect(await workflow.stop(actor,input)).toMatchObject({status:"paused",pending:[]});
  await workflow.advance(actor,input,{type:"agenda",agenda:"Tradeoffs"});
  expect((await workflow.advance(actor,input,{type:"resume"})).pending).toHaveLength(3);
  const dm = await setup("/meeting Planning",true);
  await expect(dm.workflow.apply(actor,dm.input)).rejects.toThrow();
});

test("reports respect batch time, stay held without authority and can be cancelled", async () => {
  const {workflow,input,clock} = await setup("/report Normal Readiness");
  expect(await workflow.apply(actor,input)).toMatchObject({status:"held",pending:[]});
  clock.now += 900000;
  expect(await workflow.advance(actor,input,{type:"flush"})).toMatchObject({status:"held",pending:[]});
  expect(await workflow.stop(actor,input)).toMatchObject({status:"cancelled",pending:[]});
  await expect(workflow.advance(actor,input,{type:"flush"})).rejects.toThrow();
});

test.each(["/task Review readiness","/meeting @qa Review risks","/report Critical Escalate"])(
  "%s uses the original root, forwards the meter and collects a single settled result",async text=>{
    const {store,provider,input,clock}=await setup(text);
    const queue:string[]=[];
    const workflow=new MessengerWorkflow(store,provider,()=>clock.now,{
      recover:async callId=>{queue.push(callId);},
      publish:async id=>{queue.push(id);},current:()=>true,budgetAvailable:()=>true,
      reports:{allowDraft:true,offsetMinutes:0},
      authority:async job=>({
        current:()=>true,inputVersion:job.inputVersion,authorized:true,approvalValid:true,maxCost:10,
        limits:[{scope:"installation",period:"day",cost:100},{scope:"root:"+job.rootTaskId,period:"lifetime",calls:4}],
        execute:async(signal,record)=>{
          record?.({model:"fake",inputTokens:5,outputTokens:7});
          return {cost:5,result:{sourceIds:job.sourceRefs,conclusion:"Review",uncertainty:"Unknown",nextAction:"Ask"}};
        }
      })
    });
    const {taskId,pending}=await workflow.apply(actor,input);
    const id=pending[0]!;
    await workflow.dispatch(actor,input,"enqueue",id);
    await expect(workflow.dispatch(actor,input,"enqueue",id)).rejects.toThrow();
    if(text.startsWith("/task")) expect(await workflow.details(actor,input)).not.toHaveProperty("proposals");
    expect(queue).toEqual([id]);
    if (text.startsWith("/report")) {
      expect(await workflow.advance(actor,input,{type:"flush"})).toMatchObject({status:"draft",pending:[]});
    }
    await workflow.dispatch(actor,input,"consume",id);
    await workflow.dispatch(actor,input,"consume",id);
    const result=await workflow.dispatch(actor,input,"collect",id);
    if(text.startsWith("/task")){
      expect(await workflow.details(actor,input)).toMatchObject({taskId,proposals:[{conclusion:"Review"}]});
      await workflow.stop(actor,input);
      expect(await workflow.details(actor,input)).not.toHaveProperty("proposals");
    }
    expect(result?.status).toBe(text.startsWith("/task")?"review-required":text.startsWith("/meeting")?"running":"draft");
    const ledger=await store.read<any>({installationId:"site",area:"execution"},"ledger");
    expect(ledger!.value.jobs).toMatchObject([{taskId,rootTaskId:taskId,phase:"completed"}]);
    expect(ledger!.value.budget.calls).toMatchObject([{status:"settled",meter:{inputTokens:5,outputTokens:7}}]);
    if (text.startsWith("/report")) {
      await workflow.advance(actor,input,{type:"flush"});
      expect(await workflow.status(actor,input)).toMatchObject({proposals:[{conclusion:"Review"}]});
      expect(queue).toEqual([id]);
      await workflow.stop(actor,input);
      expect(await workflow.status(actor,input)).not.toHaveProperty("proposals");
    }
  });

test("explicit strategy and meeting mode constrain the number of simultaneous speakers",async()=>{
  for (const text of ["/assign mode=partial strategy=sequential @qa @pm Readiness",
      "/meeting decision mode=moderated @qa @pm Readiness"]) {
    const {workflow,input}=await setup(text);
    expect((await workflow.apply(actor,input)).pending).toHaveLength(1);
  }
  for (const text of ["/task mode=unknown Check","/meeting mode=full Review",
      "/assign strategy=unsafe Check","/task mode=assist mode=full Review"]) {
    const {workflow,input}=await setup(text);
    await expect(workflow.apply(actor,input)).rejects.toThrow();
  }
});

test("a stop committed during command creation prevents a guarded workflow write",async()=>{
  const {workflow,input,store,grant}=await setup("/task Check");
  await store.transition(grant.scope,"directory",{},state=>({state,result:null}));
  grant.guard={resource:"directory",version:1};
  let target="";
  const transition=store.transition.bind(store);
  store.transition=async (...args:any[])=>{
    if (args[1].startsWith("collaboration:")) {
      target=args[1];
      await transition({installationId:"site",area:"execution"},"ledger",initialLedger(),state=>{
        state.safety.stopped=true;
        state.safety.stopEpoch++;
        return {state,result:null};
      });
    }
    return (transition as any)(...args);
  };
  await expect(workflow.apply(actor,input)).rejects.toThrow();
  expect(target).toMatch(/^collaboration:/);
  expect(await store.read(grant.scope,target)).toBeNull();
});

test("A007: one weekly assignment retains its local due time and original thread across views",async()=>{
  const {workflow,input,grant,clock}=await setup("/assign @qa PAY-142 every Monday 10 KST verify report link");
  clock.now=Date.parse("2026-12-19T07:00:00Z");
  const created=await workflow.apply(actor,input);
  const dashboard=await workflow.details(actor,input);
  expect(dashboard.taskId).toBe(created.taskId);
  expect(dashboard.assignment).toEqual({target:"PAY-142",members:["qa"],recurrence:"weekly",
    schedule:"Monday 10:00 KST",deadline:Date.parse("2026-12-21T01:00:00Z"),
    completion:"verify report link",threadId:input.messageId});
  expect((await workflow.status(actor,input)).assignment).toEqual(dashboard.assignment);
  expect((await workflow.advance(actor,input,{type:"pause"})).pending).toHaveLength(0);
  const resumed=await workflow.advance(actor,input,{type:"resume"});
  expect(resumed.pending).toHaveLength(1);
  expect(resumed.assignment).toEqual(dashboard.assignment);
  grant.canRead=()=>false;
  await expect(workflow.details(actor,input)).rejects.toThrow();
});
test("A007: invalid weekly time cannot silently become an immediate one-off",async()=>{
  const {workflow,input}=await setup("/assign @qa PAY-142 every Monday 25:00 KST verify");
  await expect(workflow.apply(actor,input)).rejects.toThrow();
});
