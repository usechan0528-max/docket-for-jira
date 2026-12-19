import {DatabaseSync} from "node:sqlite";
import {expect,test} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {TrackCPersistentHost} from "../src/forge/track-c-host";
import {liveOperation} from "../src/forge/studio-live";
import {SUPPORTED_KNOWLEDGE_SOURCE_TYPES} from "../src/domain/knowledge";

function fixture(){
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as {version:number;body:string}|undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const actor={accountId:"owner",installationId:"inst"};
  const scope={scopeType:"personal" as const,ownerAccountId:"owner",installationId:"inst"};
  let allowed=true,approved=true,revision="original";
  const call=async(name:string,fields:Record<string,unknown>={}):Promise<any>=>
    liveOperation(new TrackCPersistentHost(store),scope,actor,name,fields,async()=>allowed,
      async(type:string,reference:string)=>allowed?{
        title:type,revision,approved,sections:[{text:"MARKER_"+type+"_END",locator:{section:reference}}]
      }:null);
  return {call,revoke:()=>{allowed=false;},withdraw:()=>{approved=false;},update:()=>{revision="later";},
    snapshot:()=>JSON.stringify(db.prepare("SELECT body FROM docket_state").all())};
}

test("C024 C047 authorized source types preserve matching evidence and reject stale references",async()=>{
  const {call,revoke,withdraw,update}=fixture();
  for(const sourceType of SUPPORTED_KNOWLEDGE_SOURCE_TYPES){
    const marker="MARKER_"+sourceType+"_END";
    const locator=sourceType==="excel"?{sheet:"Q",row:2}:sourceType==="pdf"?{page:2}:{section:"Q"};
    const content=sourceType==="csv"?"id\n"+marker:
      ["pdf","docx","excel"].includes(sourceType)?JSON.stringify([{locator,text:marker}]):marker;
    const remote=/^(jira_|confluence|approved_decision)/.test(sourceType);
    const doc=await call("knowledge.connect",{sourceType,referenceMode:"Live",
      ...(remote?{reference:"ref-"+sourceType}:{title:sourceType,content})});
    const {chunks}=await call("knowledge.search",{keywords:[marker]});
    expect(chunks).toHaveLength(1);
    const chunk=chunks[0];
    expect(chunk).toMatchObject({sourceId:doc.sourceId,revision:doc.revision,sourceType,untrustedData:true});
    expect(chunk.quote).toContain(marker);
    expect(Object.keys(chunk.locator).length).toBeGreaterThan(0);
    expect(await call("knowledge.open",{sourceId:doc.sourceId,chunkId:chunk.chunkId,citedRevision:doc.revision})).toEqual(chunk);
  }
  withdraw();
  await expect(call("knowledge.connect",{sourceType:"approved_decision",reference:"pending",referenceMode:"Live"})).rejects.toThrow();
  expect((await call("knowledge.search",{keywords:["MARKER_approved_decision_END"]})).chunks).toEqual([]);
  update();
  // A live reference follows the current revision. The earlier revision is no longer cited or opened.
  const [followed]=(await call("knowledge.search",{keywords:["MARKER_jira_issue_END"]})).chunks;
  expect(followed).toMatchObject({sourceType:"jira_issue",revision:"later"});
  await expect(call("knowledge.open",{sourceId:followed.sourceId,chunkId:followed.chunkId,citedRevision:"original"})).rejects.toThrow();
  revoke();
  expect(await call("knowledge.list")).toHaveLength(7);
  await expect(call("knowledge.connect",{sourceType:"jira_comment",referenceMode:"Live",title:"Fake",content:"Fake"})).rejects.toThrow();
});

test("C028 edit is scoped, recorded by version, disabled and purged",async()=>{
  const {call,revoke,snapshot}=fixture();
  const {proposalId}=await call("memory.propose",{agentId:"agent-pm",text:"Exclude weekends"});
  const {memoryId}=await call("memory.decide",{proposalId,decision:"approve",memoryScope:"project_only",projectId:"42"});
  const change={memoryId,text:"Weekdays only",expectedVersion:1};
  expect(await call("memory.edit",change)).toMatchObject({version:2,text:change.text,history:[{action:"create",version:1},{action:"edit",version:2}]});
  await expect(call("memory.edit",change)).rejects.toThrow();
  expect((await call("memory.list",{projectId:"43"})).memories).toHaveLength(0);
  expect((await call("memory.list",{projectId:"42"})).memories[0].text).toEqual(change.text);
  await call("memory.disable",{memoryId});
  expect((await call("memory.list",{projectId:"42"})).memories).toHaveLength(0);
  expect((await call("memory.list",{projectId:"42"})).disabled).toMatchObject([{memoryId,status:"Disabled",text:null}]);
  await expect(call("memory.edit",{...change,expectedVersion:2})).rejects.toThrow();
  await call("memory.delete",{memoryId});
  expect(snapshot()).not.toMatch(/Weekdays only|Exclude weekends/);
  revoke();
  await expect(call("memory.list",{projectId:"42"})).rejects.toThrow();
});

test("C028 losing project membership blocks edits and leaves no changes",async()=>{
  const {call,revoke,snapshot}=fixture();
  const {proposalId}=await call("memory.propose",{agentId:"agent-pm",text:"First"});
  const {memoryId}=await call("memory.decide",{proposalId,decision:"approve",memoryScope:"project_only",projectId:"42"});
  const before=snapshot();
  revoke();
  await expect(call("memory.edit",{memoryId,text:"Second",expectedVersion:1})).rejects.toThrow();
  expect(snapshot()).toEqual(before);
});

test("C046 four creation paths render draft variables with no grants or side effects",async()=>{
  const {call,snapshot}=fixture();
  const inputs={project:"PAY",period:"week",priority:"P1",format:"table"};
  for(const origin of ["manual","natural_language","completed_task","pattern"]){
    const draft={name:"Weekly",kind:"Workflow",origin,source:"Weekly project review",
      steps:[{id:"a",type:"Output",label:"{{project}} {{period}} {{priority}} {{format}}"}]};
    const preview=await call("skills.previewDraft",{draft,inputs});
    expect(preview).toMatchObject({expectedOutput:"PAY week P1 table",requiredPermissions:["Browse projects"]});
    expect((await call("skills.list")).length).toBe(["manual","natural_language","completed_task","pattern"].indexOf(origin));
    const stored=await call("skills.create",draft);
    expect(stored).toMatchObject({status:"Draft",executionGrantsApplied:false});
    const saved=snapshot();
    const result=await call("skills.preview",{skillId:stored.skillId,inputs:{...inputs,project:"DOC"}});
    expect(result).toMatchObject({expectedOutput:"DOC week P1 table",executedStepIds:[]});
    expect(snapshot()).toEqual(saved);
    await expect(call("skills.preview",{skillId:stored.skillId,inputs:{...inputs,authorized:true}})).rejects.toThrow();
  }
});
