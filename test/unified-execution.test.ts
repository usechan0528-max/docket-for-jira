import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore, schema, type Database } from "../src/forge/storage";
import { initialLedger, type Ledger } from "../src/domain/runs";
import { executionControl } from "../src/forge/execution";
import { readControls, revisionControlStore } from "../src/forge/hosts/safety";
import { StudioSkillStore } from "../src/forge/studio-skills";

const install = "one";
const scope = {installationId:install,area:"execution"} as const;
const owner = {installationId:install,scopeType:"personal",ownerAccountId:"me"} as const;
const admin = async()=>true;
function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const port:Database={
    read:async (sql,args)=>db.prepare(sql).get(...args) as any,
    write:async (sql,args)=>Number(db.prepare(sql).run(...args).changes)
  };
  return {port,store:new RevisionStore(port)};
}

async function setup(){
  const {store}=fixture();
  const skills=new StudioSkillStore(store);
  const skill=await skills.createSkill(owner,{skillId:"check",name:"Check",kind:"Instruction",
    inputs:[],outputs:[{name:"summary",type:"text"}],steps:[{id:"analyze",type:"Analyze",label:"Read"}]});
  await skills.publishSkill(owner,skill.skillId,skill.version);
  return {store,skills,run:(rootTaskId:string)=>skills.runSkillGuarded(owner,{rootTaskId,skillId:skill.skillId,ledger:initialLedger()})};
}

test("global stop, Safety Center and skills use the same control state and epoch",async()=>{
  const {store,skills,run}=await setup();
  await executionControl(store,install,admin,{action:"stop",expectedEpoch:0});
  const controls=revisionControlStore(store);
  const paused=await controls.get(install);
  expect(paused.stopEpoch).toBe(1);
  expect((await run("stopped")).status).toBe("stopped");
  const key=JSON.stringify(["installation"]);
  expect(await controls.put({...paused,revision:2,stopEpoch:2,scopes:{
    [key]:{...paused.scopes[key]!,state:"active",version:2}}},1)).toBe(true);
  expect(await executionControl(store,install,admin,{action:"status"})).toEqual({stopped:false,stopEpoch:2});
  expect((await run("active")).status).toBe("completed");
  expect((await store.read<Ledger>(scope,"ledger"))?.value.budget.calls).toHaveLength(1);
  await expect(skills.setEmergencyStop(install,true)).rejects.toThrow();
  await skills.setEmergencyStop(install,true,{authorized:true});
  await expect(skills.setEmergencyStop(install,false,{authorized:false})).rejects.toThrow();
  expect((await readControls(store,install)).scopes[key]?.state).toBe("paused");
});

test("a skill cannot replace a concurrent stop or spend a reservation twice",async()=>{
  const {store,skills,run}=await setup();
  const write=store.transition.bind(store);
  let intercept=true;
  store.transition=async (...args:any[])=>{
    if(intercept && args[1]==="ledger"){
      intercept=false;
      await executionControl(store,install,admin,{action:"stop",expectedEpoch:0});
    }
    return (write as any)(...args);
  };
  await expect(run("race")).rejects.toThrow("VERSION_CONFLICT");
  expect((await skills.getRunLedger(install)).safety.stopped).toBe(true);
  await executionControl(store,install,admin,{action:"resume",expectedEpoch:1});
  const limited=(id:string)=>skills.runSkillGuarded(owner,{rootTaskId:id,skillId:"check",budgetLimits:[
    {scope:"installation",period:"day",cost:1},{scope:"root:"+id,period:"lifetime",cost:1}
  ]});
  const results=await Promise.allSettled([limited("first"),limited("second")]);
  expect(results.filter(r=>r.status==="fulfilled" && r.value.status==="completed")).toHaveLength(1);
  expect((await store.read<Ledger>(scope,"ledger"))?.value.budget.calls).toHaveLength(1);
});

test("first read imports legacy pauses and unconfirmed skill charges exactly once",async()=>{
  const {store,port}=fixture();
  const legacy=initialLedger();
  legacy.budget.calls.push({id:"c",status:"unknown",at:1,maxCost:2,scopes:["installation"]});
  await store.transition(scope,"studio:skills:run-ledger:v1",legacy,state=>({state,result:null}));
  const controls=await readControls(store,install);
  const target={kind:"installation" as const};
  const key=JSON.stringify(["installation"]);
  controls.scopes[key]={target,state:"paused",version:1,stoppedAt:1,changedAt:1,changedBy:"owner"};
  controls.revision=controls.stopEpoch=1;
  await store.transition(scope,"safety-controls",controls,state=>({state,result:null}));
  const {InstallationStore}=await import("../src/forge/installation-store");
  const first=new InstallationStore(port);
  const second=new InstallationStore(port);
  const [a,b]=await Promise.all([first,second].map(s=>new StudioSkillStore(s).getRunLedger(install)));
  expect(a).toEqual(b);
  expect(a.safety.stopped).toBe(true);
  expect(a.budget.calls).toEqual(legacy.budget.calls);
  await executionControl(first,install,admin,{action:"resume",expectedEpoch:a.safety.stopEpoch});
  const reopened=await new StudioSkillStore(second).getRunLedger(install);
  expect(reopened.safety.stopped).toBe(false);
  expect(reopened.budget.calls).toHaveLength(1);
  expect(await readControls(second,"other")).toMatchObject({revision:0,scopes:{}});
});

test("a repeated skill run ID cannot incur a second charge",async()=>{
  const {skills}=await setup();
  const request={rootTaskId:"task",skillId:"check",runId:"run"};
  expect((await skills.runSkillGuarded(owner,request)).status).toBe("completed");
  expect((await skills.runSkillGuarded(owner,request)).status).toBe("blocked");
  expect((await skills.getRunLedger(install)).budget.calls).toHaveLength(1);
});

test("ambiguous legacy call IDs require reconciliation without replacing the ledger",async()=>{
  const {store,port}=fixture();
  const ledger=initialLedger();
  ledger.budget.calls.push({id:"collision",status:"reserved",at:1,maxCost:2,scopes:["installation"]});
  for (const resource of ["ledger","studio:skills:run-ledger:v1"]) {
    await store.transition(scope,resource,ledger,state=>({state,result:null}));
  }
  const {InstallationStore}=await import("../src/forge/installation-store");
  await expect(new InstallationStore(port).read(scope,"ledger")).rejects.toThrow("LEDGER_RECONCILIATION_REQUIRED");
  expect((await store.read(scope,"ledger"))?.value).toEqual(ledger);
});
