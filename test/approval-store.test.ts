import {DatabaseSync} from "node:sqlite";
import {expect,test} from "vitest";
import {approvalHandlers,claimApprovedAction,type ApprovalPorts} from "../src/domain/approvals";
import {ApprovalStore} from "../src/forge/approval-store";
import {RevisionStore} from "../src/forge/storage";

const project={area:"project",installationId:"site",projectId:"pay"} as const;
const personal={area:"personal",installationId:"site",ownerId:"mina"} as const;
const caller={installationId:"site",accountId:"mina"};
const change={
  action:"post_comment",target:{projectId:"pay",issueKey:"PAY-10"},before:{comment:null},
  after:{comment:"Please confirm."},reason:"Clarify",visibility:"project",risk:"medium",idempotencyKey:"create"
};
function scenario(){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  let beforeWrite=()=>{};
  const revisions=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>{beforeWrite();return Number(db.prepare(sql).run(...args).changes);}
  });
  let allowed=true;
  const access={accountId:"mina",current:()=>allowed};
  const store=new ApprovalStore(revisions,project,access);
  let id=0;
  const ports:ApprovalPorts={
    store,clock:{now:()=>123},ids:{next:()=>"a"+(++id)},
    targets:{currentVersion:async()=>"1"},
    permissions:{canViewTarget:async()=>"granted",jiraPermission:async()=>"granted",isEligibleApprover:async()=>true},
    policy:{load:async()=>({
      policy:{layers:[],rules:[],limits:{maxJiraWritesPerWindow:20,maxNotificationsPerWindow:30}},
      usage:{jiraWritesInWindow:0,notificationsInWindow:0,ruleRuns:{}}
    })}
  };
  return {db,revisions,store,access,ports,api:approvalHandlers(ports),
    revoke:()=>{allowed=false;},onWrite:(fn:()=>void)=>{beforeWrite=fn;}};
}

test("Track B creation, decision, history and single claim survive reopening the SQL adapter",async()=>{
  const {api,revisions,access,ports}=scenario();
  const actor={...caller,agentId:"pm"};
  const created=await api.create(actor,change);
  expect(created).toMatchObject({ok:true,value:{id:"a1",version:1,status:"pending"}});
  expect(await api.create(actor,change)).toEqual(created);
  const store=new ApprovalStore(revisions,project,access);
  const live=approvalHandlers({...ports,store});
  const decision={requestId:"a1",expectedVersion:1,decision:"approve",idempotencyKey:"approve"};
  const decisions=await Promise.all([live.decide(caller,decision),live.decide(caller,{...decision,idempotencyKey:"other"})]);
  expect(decisions.filter(r=>r.ok)).toHaveLength(1);
  const approved=await store.read("site","a1");
  expect(approved?.history.map(h=>h.kind)).toEqual(["created","approved"]);
  const verify={installationId:"site",approvalId:"a1",actionHash:approved!.changeHash,
    actorId:"mina",targetVersion:"1",now:124};
  const claims=await Promise.all(["worker1","worker2"].map(claimKey=>
    claimApprovedAction({...ports,store},{...verify,claimKey})));
  expect(claims.filter(c=>c.ok)).toHaveLength(1);
  expect((await store.read("site","a1"))?.version).toBe(3);
});

test("project, installation, owner, participant and revocation boundaries hold across all methods",async()=>{
  const {api,revisions,access,store,ports,revoke}=scenario();
  await api.create({...caller,agentId:"pm"},change);
  const record=(await store.read("site","a1"))!;
  expect(record).toBeTruthy();
  expect(await store.read("other","a1")).toBeNull();
  expect(await store.list("other")).toEqual([]);
  expect(await new ApprovalStore(revisions,{...project,projectId:"ops"},access).write(record,0)).toBe(false);
  const stranger=new ApprovalStore(revisions,project,{...access,accountId:"admin"});
  expect(await stranger.list("site")).toEqual([]);
  const privateStore=new ApprovalStore(revisions,personal,access);
  expect(await privateStore.list("site")).toEqual([]);
  expect(await privateStore.write(record,0)).toBe(false);
  expect(await approvalHandlers({...ports,store:privateStore}).create({...caller,agentId:"pm"},
    {...change,visibility:"private"})).toMatchObject({ok:true});
  expect(await store.list("site")).toHaveLength(1);
  expect(await privateStore.list("site")).toHaveLength(1);
  expect(()=>new ApprovalStore(revisions,personal,{...access,accountId:"admin"})).toThrow();
  revoke();
  expect(await store.read("site","a1")).toBeNull();
  expect(await store.list("site")).toEqual([]);
  expect(await store.write({...record,id:"other",createKey:"mina|other"},0)).toBe(false);
});

test("concurrent creator keys cannot fork the same approval or overwrite another record",async()=>{
  const {api,store}=scenario();
  const create=()=>api.create({...caller,agentId:"pm"},change);
  await Promise.all([create(),create()]);
  const rows=await store.list("site");
  expect(rows).toHaveLength(1);
  expect(await store.write({...rows[0]!,id:"duplicate"},0)).toBe(false);
  expect(await store.write({...rows[0]!,version:2,createSignature:"fake"},1)).toBe(false);
  expect(await store.write({...rows[0]!,version:3},1)).toBe(false);
  expect(await store.write({...rows[0]!,id:"new",after:{comment:"tampered"},createKey:"mina|new"},0)).toBe(false);
});

test("a grant revoked between compare and SQL write cannot create or disclose approval records",async()=>{
  const {api,store,revisions,access,db,onWrite}=scenario();
  await api.create({...caller,agentId:"pm"},change);
  const record=(await store.read("site","a1"))!;
  await revisions.transition(project,"acl",{},state=>({state,result:true}));
  const fenced=new ApprovalStore(revisions,project,{...access,guard:{resource:"acl",version:1}});
  expect(await fenced.list("site")).toHaveLength(1);
  onWrite(()=>{db.exec("DELETE FROM docket_state WHERE body LIKE '%\"value\":{}%'");});
  expect(await fenced.write({...record,id:"new",createKey:"mina|new"},0)).toBe(false);
  expect(await fenced.list("site")).toEqual([]);
  expect(await store.list("site")).toHaveLength(1);
});

test("a designated project approver sees only current membership and decisions keep the same request",async()=>{
  const {revisions,api,ports}=scenario();
  const base=ports.policy.load;
  ports.policy.load=async(...args)=>{
    const result=await base(...args);
    result.policy.layers=[{id:"project",level:"project",version:1,modes:{},
      approvals:{post_comment:{id:"lead",mode:"single",approvers:["jin"]}}}];
    return result;
  };
  const created=await api.create({...caller,agentId:"pm"},change);
  expect(created.ok).toBe(true);
  const jin={...caller,accountId:"jin"};
  const reviewer=approvalHandlers({...ports,store:new ApprovalStore(revisions,project,
    {accountId:jin.accountId,current:()=>true})});
  expect(await reviewer.list(jin,{filter:"awaiting_me"})).toMatchObject({value:{total:1}});
  const replace=await api.replaceApprover(caller,{requestId:"a1",expectedVersion:1,
    requirementId:"lead",from:"jin",to:"alex",idempotencyKey:"replace"});
  expect(replace).toMatchObject({ok:true,value:{version:2}});
  expect(await reviewer.list(jin)).toMatchObject({value:{total:0}});
  expect(await reviewer.get(jin,{requestId:"a1"})).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
});
