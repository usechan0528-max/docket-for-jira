import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { channelSources } from "../src/forge/channel-sources";
import { PROJECT_RESOURCES } from "../src/forge/hosts/project";
import { RevisionStore, schema } from "../src/forge/storage";

const jira=vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:(accountId:string)=>({requestJira:(path:string)=>jira(accountId,path)})},
  getAppContext:()=>({installationAri:{installationId:"site"}}),
  route:(parts:TemplateStringsArray,...values:unknown[])=>String.raw(parts,...values)
}));
const scope={installationId:"site",area:"project",projectId:"33"} as const;
const actor={installationId:"site",accountId:"sam"};
const room={id:"room",kind:"project",installationId:"site",teamId:"team",groups:{},members:[
  {kind:"human",id:"sam",name:"Sam"},{kind:"human",id:"jo",name:"Jo"},{kind:"agent",id:"qa",name:"QA"}
]} as const;
const issue={id:"13",key:"PAY-13",fields:{project:{id:"33"},security:null,labels:[],summary:"private"}};
const response=(item:unknown)=>({ok:true,json:async()=>({issues:[item]})});

async function setup() {
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as {version:number;body:string}|undefined,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const put=(resource:string,value:unknown)=>store.transition(scope,resource,null,()=>({state:value,result:null}));
  const settings=(enabled:boolean)=>put(PROJECT_RESOURCES.settings,{rev:1,data:{enabled,paused:false,excludedLabels:["restricted"]}});
  await settings(true);
  await put(PROJECT_RESOURCES.tracking,{rev:1,data:{runtime:{issues:[{issueId:"13",phase:"current"},{issueId:"14",phase:"excluded"}]}}});
  const deploy=(consent:boolean)=>put("studio:deployments:v1",{channelDirectoryVersion:1,deployments:[
    {assignmentId:"team",deployment:{scope:{scopeType:"shared",installationId:"site",projectId:"33"},
      status:"Active",connectedProjectIds:["33"],filters:{},members:[{agentId:"qa"}]},
      humans:[{id:"jo"},{id:"sam"}],agentConsents:{qa:consent}}
  ]});
  await deploy(true);
  jira.mockReset().mockResolvedValue(response(issue));
  return {db,store,deploy,settings,open:()=>channelSources(store,scope)(actor,room)};
}

test("only scoped issue keys verified for every human and consented agent are available",async()=>{
  const f=await setup();
  try {
    const grants=await f.open();
    expect(grants?.references).toEqual([{kind:"issue",id:"13",label:"PAY-13"}]);
    expect(jira.mock.calls.map(([id])=>id).sort()).toEqual(["jo","sam"]);
    for (const [,path] of jira.mock.calls) expect(path).not.toMatch(/summary|comment|description|14/);
    expect(grants?.canRead("qa",{kind:"issue",id:"13"})).toBe(true);
    expect(grants?.canRead("other",{kind:"issue",id:"13"})).toBe(false);
    expect(grants?.canRead("jo",{kind:"task",id:"13"})).toBe(false);
    jira.mockImplementation(async id=>id==="jo"?{ok:false}:response(issue));
    expect(await f.open()).toBeNull();
    jira.mockResolvedValue(response(issue));
    await f.deploy(false);
    expect(await f.open()).toBeNull();
    await f.deploy(true);
    await f.settings(false);
    expect(await f.open()).toBeNull();
    expect(await channelSources(f.store,{installationId:"site",area:"personal",ownerId:"sam"})(actor,room)).toBeNull();
  } finally {f.db.close();}
});

test("untracked, restricted, moved, excluded and malformed issue keys fail closed",async()=>{
  const f=await setup();
  try {
    for(const item of [{...issue,key:"https://invalid"},{...issue,id:"14"},
      ...[{security:{id:"1"}},{labels:["restricted"]},{project:{id:"99"}},{security:undefined}]
        .map(change=>({...issue,fields:{...issue.fields,...change}}))]){
      jira.mockResolvedValue(response(item));
      expect(await f.open()).toBeNull();
    }
  } finally {f.db.close();}
});
test("a restricted result cannot suppress independently authorized keys or outlive its grant",async()=>{
  const f=await setup();
  const clock=vi.spyOn(Date,"now").mockReturnValue(100);
  try {
    jira.mockResolvedValue({ok:true,json:async()=>({issues:[
      issue,{...issue,id:"14",fields:{...issue.fields,security:{id:"1"}}}
    ]})});
    const grant=await f.open();
    expect(grant?.references).toEqual([{kind:"issue",id:"13",label:"PAY-13"}]);
    clock.mockReturnValue(16000);
    expect(grant?.current()).toBe(false);
    expect(grant?.canRead("sam",{kind:"issue",id:"13"})).toBe(false);
  } finally {clock.mockRestore(); f.db.close();}
});

test("personal report reads use only the caller session and never grant access to another member",async()=>{
  const f=await setup();
  try {
    const open=()=>channelSources(f.store,scope,{viewer:actor})(actor,room);
    const grants=await open();
    expect(jira.mock.calls.map(([id])=>id)).toEqual([undefined]);
    expect(grants?.canRead("sam",{kind:"issue",id:"13"})).toBe(true);
    expect(grants?.canRead("jo",{kind:"issue",id:"13"})).toBe(false);
    expect(await channelSources(f.store,scope,{viewer:actor})({...actor,accountId:"jo"},room)).toBeNull();
    jira.mockResolvedValue(response({...issue,fields:{...issue.fields,labels:["restricted"]}}));
    expect(await open()).toBeNull();
    jira.mockResolvedValue({ok:false});
    expect(await open()).toBeNull();
  } finally {f.db.close();}
});
