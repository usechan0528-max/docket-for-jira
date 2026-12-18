import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { RevisionStore, schema, scopeKey } from "../src/forge/storage";
import { channelSnapshot } from "../src/forge/channels";
import { publishTeamChannels, type TeamAssignment } from "../src/forge/team-channels";
import { index, queue, type Ticket, wake } from "../src/forge/schedule-index";
import { dispatchDue } from "../src/forge/scheduled";

const actor={installationId:"site",accountId:"sam"};
const scope={area:"project",projectId:"20",installationId:"site"} as const;
const assignment:TeamAssignment={
  assignmentId:"first",agents:[{id:"qa",name:"Quinn",roleId:"QA Engineer",consented:true}],
  humans:["sam","jo"].map(id=>({id,name:id,canSend:true,canPin:false})),
  deployment:{deploymentId:"team",teamDefinitionId:"definition",definitionVersion:1,deploymentVersion:1,
    scope:{scopeType:"shared",installationId:"site",projectId:"20"},status:"Active",name:"Delivery",
    leaderMode:"ai_leader",leaderAgentId:"qa",leaderPreset:"Manager",aiMemberCount:1,connectedProjectIds:["20"],
    members:[{agentId:"qa",roleId:"QA Engineer",groups:[]}],groups:[],filters:{},agentOverrides:{},
    deployedAt:"2026-01-01",updatedAt:"2026-01-01"}
};
const yes=async()=>true;
const sources=async()=>({references:[{id:"doc",label:"Notes",kind:"attachment" as const}],current:()=>true,canRead:()=>true});
async function setup() {
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  let offline=false;
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as {version:number;body:string}|undefined,
    write:async(sql,args)=>{
      if(offline && args.includes(scopeKey(queue("site"),index))) throw Error("INDEX_UNAVAILABLE");
      return Number(db.prepare(sql).run(...args).changes);
    }
  });
  await publishTeamChannels(store,scope,{...actor,canManageProject:true},0,[assignment]);
  const view=()=>channelSnapshot(store,scope,actor,yes,{access:yes,sources});
  const initial=(await view())!;
  const send=(requestId:string,refs:unknown[]=[])=>initial.apply({
    roomId:initial.rooms[0]!.id,scopeKey:initial.scopeKey,requestId,
    action:{type:"send",message:{text:"/schedule private text",sendAt:200,refs}}
  });
  const tickets=()=>store.read<Ticket[]>(queue("site"),index);
  return {db,store,view,send,tickets,outage:(state:boolean)=>{offline=state;}};
}

test("reconnect repairs a lost wake-up without exposing content or repeating delivery",async()=>{
  const clock=vi.spyOn(Date,"now").mockReturnValue(100);
  const f=await setup();
  try {
    f.outage(true);
    expect(await f.send("first")).toMatchObject({ok:true,refreshRequired:true});
    f.outage(false);
    await Promise.all([f.view(),f.view()]);
    const row=await f.tickets();
    expect(row?.value).toHaveLength(1);
    expect(JSON.stringify(row)).not.toContain("private text");
    await f.view();
    expect((await f.tickets())?.version).toBe(row!.version);
    clock.mockReturnValue(201);
    expect(await dispatchDue(f.store,"site",async who=>who.accountId!=="jo")).toBe(0);
    expect((await f.tickets())?.value[0]?.retryAt).toBe(300201);
    clock.mockReturnValue(300202);
    const run=()=>dispatchDue(f.store,"site",yes);
    const counts=await Promise.all([run(),run()]);
    expect(counts[0]+counts[1]).toBe(1);
    expect((await f.view())!.rooms[0]!.messages).toHaveLength(1);
  } finally {f.db.close(); clock.mockRestore();}
});

test("a partial delivery retains a wake-up for unavailable sources until reauthorized",async()=>{
  const clock=vi.spyOn(Date,"now").mockReturnValue(100);
  const f=await setup();
  try {
    expect(await f.send("first")).toMatchObject({ok:true});
    expect(await f.send("second",[{kind:"attachment",id:"doc"}])).toMatchObject({ok:true});
    clock.mockReturnValue(201);
    expect(await dispatchDue(f.store,"site",yes)).toBe(1);
    expect((await f.tickets())!.value.length).toBeGreaterThan(0);
    clock.mockReturnValue(300202);
    expect(await dispatchDue(f.store,"site",yes,yes,sources)).toBe(1);
    expect((await f.tickets())!.value).toEqual([]);
    expect((await f.view())!.rooms[0]!.messages).toHaveLength(2);
  } finally {f.db.close(); clock.mockRestore();}
});

test("an interactive project read without recipient grants cannot deliver",async()=>{
  const clock=vi.spyOn(Date,"now").mockReturnValue(100);
  const f=await setup();
  try {
    expect(await f.send("first")).toMatchObject({ok:true});
    clock.mockReturnValue(201);
    expect((await channelSnapshot(f.store,scope,actor,yes))?.delivered).toBe(0);
  } finally {f.db.close(); clock.mockRestore();}
});

test("lost acknowledgement and later replay preserve the original retry deadline",async()=>{
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  let writes=0;
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as {version:number;body:string}|undefined,
    write:async(sql,args)=>{
      const changed=Number(db.prepare(sql).run(...args).changes);
      if (++writes===1) throw Error("WRITE_UNKNOWN");
      return changed;
    }
  });
  try {
    const ticket={scope,accountId:"sam",roomId:"room",scopeKey:"key",due:Date.now()+50000,
      id:"wake",epoch:"generation",retryAt:Date.now()+300000};
    await wake(store,ticket);
    await wake(store,{...ticket,retryAt:undefined});
    expect((await store.read<Ticket[]>(queue("site"),index))?.value).toEqual([ticket]);
    expect(writes).toBe(1);
  } finally {db.close();}
});
