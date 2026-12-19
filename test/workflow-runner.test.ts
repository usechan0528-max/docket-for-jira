import {StudioReportRuntime} from "../src/forge/studio-report-runtime";
import {DatabaseSync} from "node:sqlite";
import {channelSnapshot,publishRooms} from "../src/forge/channels";
import {workflowProvider,consumeWorkflow,type WorkflowPorts} from "../src/forge/workflow-runner";
import { expect, test } from "vitest";

import type { TeamDeployment } from "../src/domain/deployments/types";

import type { DeploymentRoom } from "../src/forge/rooms";
import { RevisionStore } from "../src/forge/storage";

const actor = { installationId: "i", accountId: "me" };
const deployment: TeamDeployment = {
  deploymentId: "d", deploymentVersion: 1, teamDefinitionId: "def", definitionVersion: 1,
  scope: { installationId: "i", scopeType: "personal", ownerAccountId: "me" },
  status: "Active", name: "Quality", leaderMode: "ai_leader", leaderAgentId: "qa",
  leaderPreset: "Manager", aiMemberCount: 2, connectedProjectIds: ["p"],
  members: [
    { agentId: "qa", roleId: "QA Engineer", groups: ["g"] },
    { agentId: "pm", roleId: "PM", groups: ["g"], teamRole: "reviewer" }
  ],
  groups: [{ groupId: "g", name: "Review" }],
  filters: {}, agentOverrides: {}, deployedAt: "2026-01-01", updatedAt: "2026-01-01"
};

function snapshot(): DeploymentRoom {
  return {
    id: "r", kind: "team", title: "Review room", deploymentId: "d", teamId: "def",
    accountId: "me", deployment, accessVersion: 1, canSend: true, canPin: false,
    humans: [{ id: "me", name: "Sam" }],
    agents: [
      { id: "qa", name: "Quinn", roleId: "QA Engineer" },
      { id: "pm", name: "Pat", roleId: "PM" }
    ],
    allowedCommands: ["/help"], references: [], canRead: () => true, current: () => true
  };
}


async function fixture(text="/task Readiness", options:{shared?:boolean;denyPeer?:boolean;ambiguous?:boolean;down?:boolean}={}){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const scope=options.shared ? {installationId:"i",area:"project",projectId:"p"} as const :
    {installationId:"i",area:"personal",ownerId:"me"} as const;
  const room=snapshot();
  if (options.shared) {
    room.deployment={...deployment,scope:{scopeType:"shared",installationId:"i",projectId:"p"}};
    room.humans=[{id:"me",name:"Sam",canSend:true},{id:"peer",name:"Peer",canSend:true}];
  }
  await publishRooms(store,scope,"me",0,[room]);
  const tickets:string[]=[];
  const calls:string[]=[];
  const ports:WorkflowPorts={
    access:async who=>!options.denyPeer || who.accountId!=="peer", account:async()=>true,
    publish:async ticket=>{tickets.push(ticket);if(options.down || (options.ambiguous && tickets.length===1)) throw Error("AMBIGUOUS");},
    runtime:async()=>({
      publish:async()=>{throw Error("UNBOUND");},current:()=>true,budgetAvailable:()=>true,
      reports:{allowDraft:true,offsetMinutes:0},
      authority:async(job,facts)=>({
        current:()=>true,inputVersion:job.inputVersion,authorized:true,approvalValid:true,maxCost:10,
        limits:[{scope:"installation",period:"day",cost:100},{scope:"root:"+job.rootTaskId,period:"lifetime",calls:4}],
        execute:async(_,record)=>{
          calls.push(facts?.[0]?.text??"");
          record?.({model:"fake",inputTokens:5,outputTokens:7});
          return {cost:5,result:{sourceIds:job.sourceRefs,conclusion:"Review",uncertainty:"Unknown",nextAction:"Ask"}};
        }
      })
    })
  };
  const view=await channelSnapshot(store,scope,actor,async()=>true,{access:ports.access,runtime:workflowProvider(store,scope,ports)});
  const send={scopeKey:view!.scopeKey,roomId:"r",requestId:"send",action:{type:"send",message:{text}}};
  const result=await view!.apply(send);
  if(!options.denyPeer && !options.down) expect(result).toMatchObject({ok:true,workflow:{pending:[expect.any(String)]}});
  return {store,ports,scope,tickets,calls,view:view!,send,consume:()=>consumeWorkflow(store,"i",tickets[0],ports)};
}

test.each(["/task Readiness","/meeting decision mode=moderated @Quinn @Pat Ready","/report High Readiness"])(
  "opaque tickets execute %s once and settle before collection",async text=>{
    const {store,ports,tickets,calls,consume,view,send}=await fixture(text);
    expect(tickets).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
    await consumeWorkflow(store,"other",tickets[0],ports);
    await consumeWorkflow(store,"i",{ticket:tickets[0],actor},ports);
    expect(calls).toEqual([]);
    await view.apply(send);
    expect(tickets).toHaveLength(1);
    await consume();
    await consume();
    expect(calls).toEqual([text]);
    expect((await store.read<any>({area:"execution",installationId:"i"},"ledger"))?.value.budget.calls)
      .toMatchObject([{status:"settled"}]);
  });
test("a revoked account or deployment cannot use a queued ticket",async()=>{
  const {ports,calls,consume,store,scope}=await fixture();
  ports.account=async()=>false;
  await consume();
  expect(calls).toEqual([]);
  ports.account=async()=>true;
  await publishRooms(store,scope,"me",1,[]);
  await consume();
  expect(calls).toEqual([]);
});

test("sequential delegation forwards only the settled predecessor and the command",async()=>{
  const {store,ports,tickets,calls,consume}=await fixture("/assign strategy=sequential @Quinn @Pat Review");
  await consume();
  expect(tickets).toHaveLength(2);
  await consumeWorkflow(store,"i",tickets[1],ports);
  expect(calls).toHaveLength(2);
});
test("stop before delivery fences a queued workflow",async()=>{
  const {view,send,calls,consume,store,scope}=await fixture();
  const fresh=await channelSnapshot(store,scope,actor,async()=>true);
  const messageId=fresh!.rooms[0]!.messages[0]!.id;
  expect(await view.apply({...send,requestId:"stop",action:{type:"workflow",messageId,event:{type:"stop"}}}))
    .toMatchObject({ok:true,workflow:{status:"cancelled"}});
  await consume();
  expect(calls).toEqual([]);
});

test("ambiguous push retries the identical opaque ticket and never executes twice",async()=>{
  const {tickets,consume,calls}=await fixture("/task Check",{ambiguous:true});
  expect(tickets).toHaveLength(2);
  expect(tickets[0]).toEqual(tickets[1]);
  await consume();
  await consume();
  expect(calls).toHaveLength(1);
});
test("shared recipients must retain project access on enqueue and consumption",async()=>{
  const denied=await fixture("/task Check",{shared:true,denyPeer:true});
  expect(denied.tickets).toEqual([]);
  const allowed=await fixture("/task Check",{shared:true});
  allowed.ports.access=async who=>who.accountId!=="peer";
  await allowed.consume();
  expect(allowed.calls).toEqual([]);
});

test("simultaneous redelivery cannot spend a reservation twice",async()=>{
  const {consume,calls}=await fixture();
  await Promise.all([consume(),consume()]);
  expect(calls).toHaveLength(1);
});

test("revocation during execution keeps the charge but discards the proposal",async()=>{
  const {consume,ports,store,calls}=await fixture();
  const original=ports.runtime;
  ports.runtime=async(...args)=>{
    const bound=(await original(...args))!;
    return {...bound,authority:async(job,facts)=>{
      const grant=(await bound.authority(job,facts))!;
      return {...grant,execute:async(...params)=>{
        const reply=await grant.execute(...params);
        ports.account=async()=>false;
        return reply;
      }};
    }};
  };
  await consume();
  expect(calls).toHaveLength(1);
  const state=(await store.read<any>({area:"execution",installationId:"i"},"ledger"))!.value;
  expect(state.budget.calls[0].status).toBe("settled");
  expect(state.jobs[0].result).toBeUndefined();
});

test("status recovers only an unpublished claim after fresh permission, using the exact ticket",async()=>{
  const options={down:true};
  const {view,send,calls,consume,store,scope,tickets,ports}=await fixture("/task Retry",options);
  expect(tickets).toHaveLength(2);
  const fresh=await channelSnapshot(store,scope,actor,async()=>true);
  const messageId=fresh!.rooms[0]!.messages[0]!.id;
  const status=()=>view.apply({...send,requestId:"poll",action:{type:"workflow",messageId,event:"status"}});
  options.down=false;
  ports.account=async()=>false;
  await status();
  expect(tickets).toHaveLength(2);
  ports.account=async()=>true;
  await status();
  await status();
  expect(tickets).toEqual([tickets[0],tickets[0],tickets[0]]);
  await consume();
  await consume();
  expect(calls).toEqual(["/task Retry"]);
});

test.each(["/task Status","/meeting decision mode=moderated @Quinn @Pat Ready","/report High Status"])(
  "a status check returns only a settled owner proposal and hides it on revocation: %s",async text=>{
    const {view,send,consume,store,scope,ports}=await fixture(text);
    const fresh=await channelSnapshot(store,scope,actor,async()=>true);
    const messageId=fresh!.rooms[0]!.messages[0]!.id;
    const status=()=>view.apply({...send,requestId:"poll",action:{type:"workflow",messageId,event:"status"}});
    expect(JSON.stringify(await status())).not.toContain("conclusion");
    await consume();
    const reply=await status();
    expect(reply).toMatchObject({ok:true,workflow:{proposals:[{conclusion:"Review",uncertainty:"Unknown",nextAction:"Ask"}]}});
    expect(JSON.stringify(reply)).not.toMatch(/sourceIds|inputTokens/);
    ports.account=async()=>false;
    expect(JSON.stringify(await status())).not.toContain("conclusion");
  });

test("recipient revocation during the final model lookup prevents dispatch",async()=>{
  const {ports,calls,consume}=await fixture("/task Readiness",{shared:true});
  const provider=ports.runtime;
  let checks=0;
  ports.runtime=async(...args)=>{
    const runtime=(await provider(...args))!;
    return {...runtime,authority:async(job,facts)=>{
      const grant=await runtime.authority(job,facts);
      if(++checks===2) ports.access=async who=>who.accountId!=="peer";
      return grant;
    }};
  };
  await consume();
  expect(checks).toBeGreaterThanOrEqual(2);
  expect(calls).toEqual([]);
});

test("settled delegation reports before anyone opens status, without repeated spending or delivery",async()=>{
  const {ports,consume,store,scope,calls}=await fixture();
  const runtime=ports.runtime;
  const reports=new StudioReportRuntime(store,{
    room:async(owner,route)=>{
      const view=await channelSnapshot(store,scope,owner,async()=>true,{access:ports.access,workflowOnly:true});
      return (await view?.live(owner,route.roomId))??null;
    }
  });
  ports.runtime=async(...args)=>({...((await runtime(...args))!),reportEvents:reports});
  await consume();
  await consume();
  expect(calls).toHaveLength(1);
  const entries=await reports.inbox(actor);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({eventType:"completion_check",acknowledged:false});
  expect(entries[0]?.taskId).toEqual(entries[0]?.rootTaskId);
  await publishRooms(store,scope,"me",1,[]);
  expect(await reports.inbox(actor)).toEqual([]);
});

test("two distinct queue tickets competing for one installation reservation settle exactly once",async()=>{
  const {view,send,tickets,ports,store,calls}=await fixture("/task First");
  await view.apply({...send,requestId:"another",action:{type:"send",message:{text:"/task Second"}}});
  expect(new Set(tickets).size).toBe(2);
  const runtime=ports.runtime;
  ports.runtime=async(...args)=>{
    const bound=(await runtime(...args))!;
    return {...bound,authority:async(job,facts)=>{
      const grant=(await bound.authority(job,facts))!;
      return {...grant,limits:grant.limits.map(limit=>limit.scope==="installation"?{...limit,calls:1}:limit)};
    }};
  };
  const run=()=>Promise.all(tickets.map(ticket=>consumeWorkflow(store,"i",ticket,ports)));
  await run();
  await run();
  expect(calls).toHaveLength(1);
  const ledger=await store.read<import("../src/domain/runs").Ledger>({area:"execution",installationId:"i"},"ledger");
  expect(ledger?.value.budget.calls).toMatchObject([{status:"settled"}]);
  expect(ledger?.value.jobs.map(job=>job.phase).sort()).toEqual(["completed","waiting-input"]);
});

test("losing account access while publishing prevents an automatic second publication",async()=>{
  const {view,send,ports}=await fixture();
  let pushes=0;
  ports.publish=async()=>{
    pushes++;
    ports.account=async()=>false;
    throw Error("TIMEOUT");
  };
  await view.apply({...send,requestId:"second",action:{type:"send",message:{text:"/task Next"}}});
  expect(pushes).toBe(1);
});
