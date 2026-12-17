import {DatabaseSync} from "node:sqlite";
import {expect,test} from "vitest";
import {RevisionStore} from "../src/forge/storage";
import {releaseRoom} from "../src/forge/release-bridge";
import type {JiraReader} from "../src/domain/release-team";

test("personal release room persists across invocations, with no authority supplied by the client",async()=>{
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const actor={installationId:"install",accountId:"owner",projectId:"42"};
  let browse=true;
  const unexpected=async()=>{throw Error("Unexpected issue access");};
  const reader:JiraReader={canBrowseProject:async()=>browse,canViewIssue:unexpected,readIssue:unexpected,effectivePolicy:unexpected};
  const call=(payload:unknown,who=actor)=>releaseRoom(store,who,reader,payload);
  const save={action:"save",name:"Release",expectedVersion:null,reportFormat:"brief",idempotencyKey:"create"};
  expect(await call({...save,accountId:"someone"})).toEqual({ok:false});
  expect(await call({...save,projectId:"other"})).toEqual({ok:false});
  const saved=await call(save);
  if (!saved.ok) throw Error("Expected a saved team");
  expect(await call(save)).toEqual(saved);
  const {teamId}=saved.data.team;
  const msg={action:"send",teamId,text:"Are we ready to release?",idempotencyKey:"message"};
  expect(await call({...msg,issueRef:{key:"ABC-1"}})).toEqual({ok:false});
  const sent=await call(msg);
  expect(sent).toMatchObject({ok:true,data:{messages:[{sender:"user"},{sender:"pm"}]}});
  expect(JSON.stringify(sent)).not.toMatch(/installationId|accountId|ownerAccountId|issueId|projectId/);
  expect(await call({action:"load"})).toEqual(sent);
  expect(await call(msg,{...actor,accountId:"other"})).toEqual({ok:false});
  expect(await call(msg,{...actor,projectId:"other"})).toEqual({ok:false});
  browse=false;
  expect(await call({action:"load"})).toEqual({ok:false});
  db.close();
});
