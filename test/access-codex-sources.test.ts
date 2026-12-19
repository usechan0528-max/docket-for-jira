import {expect,test,vi} from "vitest";
import {collectEvidence} from "../src/forge/evidence";
import {revisions} from "../src/forge/database";
import {liveApprovals} from "../src/forge/action-policy";
import {approvalPortsFor,approvalsHost} from "../src/forge/hosts/approvals";
import {approvalHandlers} from "../src/domain/approvals";

vi.mock("../src/forge/database",async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {RevisionStore,schema}=await import("../src/forge/storage");
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  return {revisions:new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as never,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  })};
});

const jira=vi.hoisted(()=>{
  const date="2026-11-20T12:00:00Z";
  const author={accountId:"owner"};
  const issue={id:"31",key:"TEST-1",fields:{project:{id:"22"},created:date,updated:date,creator:author,description:null}};
  const comment={id:"41",author,created:date,updated:date,body:{type:"doc",version:1,
    content:[{type:"paragraph",content:[{type:"text",text:"Private evidence"}]}]}};
  return {issue,comment,restricted:false};
});
vi.mock("@forge/api",()=>({
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args),
  default:{asUser:()=>({requestJira:async(path:string)=>{
    if(path.includes("mypermissions")) return {ok:true,json:async()=>({permissions:{BROWSE_PROJECTS:{havePermission:true}}})};
    if(path.includes("/comment?")) return {ok:true,json:async()=>({startAt:0,total:1,
      comments:[jira.restricted?{...jira.comment,visibility:{type:"role",value:"limited"}}:jira.comment]})};
    if(path.startsWith("/rest/api/3/issue/")) return {ok:true,json:async()=>jira.issue};
    throw Error("Unexpected Jira request");
  }})}
}));

test("restricting a comment removes the linked approval, derived changes and count only",async()=>{
  const owner={installationId:"site",accountId:"owner"};
  const caller={...owner,cloudId:"cloud",projectId:"22",moduleKey:"docket-project" as const};
  const deps=liveApprovals(revisions,caller);
  const api=approvalHandlers(approvalPortsFor(deps,caller,{kind:"project",projectId:"22"}));
  const snapshot=await collectEvidence({projectId:"22",issueId:"31"},{
    issue:async()=>jira.issue,comments:async()=>({startAt:0,total:1,comments:[jira.comment]})});
  if(!snapshot.ok) throw Error("Missing evidence");
  const {sourceId,revision}=snapshot.sources[0]!;
  const create=(reason:string)=>api.create(owner,{action:"save_memory",visibility:"project",risk:"medium",
    target:{projectId:"22",issueKey:"TEST-1"},before:{},after:{memory:reason+" change"},
    evidence:reason==="Private"?[{sourceId,revision}]:[],reason,idempotencyKey:"setup-"+reason});
  expect((await create("Public")).ok).toBe(true);
  const linked=await create("Private");
  if(!linked.ok) throw Error(linked.code);
  const list=()=>approvalsHost(deps,caller,{action:"list"});
  const detail=()=>approvalsHost(deps,caller,{action:"get",requestId:linked.value.id});
  expect(await list()).toMatchObject({ok:true,data:{total:2}});
  expect(await detail()).toMatchObject({ok:true,data:{reason:"Private"}});
  jira.restricted=true;
  const remaining=await list();
  expect(remaining).toMatchObject({ok:true,data:{total:1,items:[{reason:"Public"}]}});
  expect(JSON.stringify(remaining)).not.toMatch(/Private|comment:41/);
  expect(await detail()).toEqual({ok:false,code:"NOT_AVAILABLE",retryable:false,safeMessage:"This item is unavailable."});
});
