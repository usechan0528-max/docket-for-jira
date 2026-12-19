import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { publishTeamChannels, type TeamAssignment } from "../src/forge/team-channels";
import { channelSnapshot } from "../src/forge/channels";
import { RevisionStore } from "../src/forge/storage";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, params) => db.prepare(sql).get(...params) as {version: number; body: string} | undefined,
    write: async (sql, params) => Number(db.prepare(sql).run(...params).changes)
  });
  return { store, db };
}
const me = { installationId: "install", accountId: "u" };
const personal = { installationId: "install", area: "personal", ownerId: "u" } as const;
const project = { installationId: "install", area: "project", projectId: "proj" } as const;
const access = async () => true;

function assignment(assignmentId: string, shared = false): TeamAssignment {
  return {
    assignmentId,
    deployment: {
      deploymentId: "dep-1", teamDefinitionId: "def", definitionVersion: 1, deploymentVersion: 1,
      scope: shared ? { installationId: "install", scopeType: "shared", projectId: "proj" }
        : { installationId: "install", scopeType: "personal", ownerAccountId: "u" },
      status: "Active", name: "Delivery", leaderMode: "ai_leader", leaderAgentId: "qa",
      leaderPreset: "Manager", aiMemberCount: 2, connectedProjectIds: ["proj"],
      members: [
        { agentId: "qa", roleId: "QA Engineer", groups: [] },
        { agentId: "coach", roleId: "Work Coach", groups: [], requiresConsent: true }
      ],
      groups: [], filters: {}, agentOverrides: {}, deployedAt: "2026-01-01", updatedAt: "2026-01-01"
    },
    humans: [
      { id: "u", name: "Sam", canSend: true, canPin: true },
      ...(shared ? [{ id: "v", name: "Alex", canSend: false, canPin: false }] : [])
    ],
    agents: [
      { id: "qa", name: "Quinn", roleId: "QA Engineer", consented: true },
      { id: "coach", name: "Coach", roleId: "Work Coach", consented: false }
    ]
  };
}

test("assignment identities isolate teams and DMs even if deployment counters restart", async () => {
  const { db, store } = setup();
  try {
    const first = assignment("persistent-first");
    const second = assignment("persistent-second");
    const publish = (version: number, set: TeamAssignment[]) =>
      publishTeamChannels(store, personal, me, version, set);
    await publish(0, [first, second]);
    const snapshot = await channelSnapshot(store, personal, me, access);
    expect(snapshot?.rooms.map(r => r.kind)).toEqual(["team", "dm", "team", "dm"]);
    const ids = snapshot!.rooms.map(r => r.id);
    expect(new Set(ids).size).toBe(4);
    expect(JSON.stringify(snapshot!.rooms)).not.toContain("Coach");
    const request = { roomId: ids[1], requestId: "msg", scopeKey: snapshot!.scopeKey,
      action: { type: "send", message: { text: "Only first" } } };
    expect((await snapshot!.apply(request)).ok).toBe(true);
    await publish(1, [{ ...first, deployment: { ...first.deployment, deploymentId: "dep-2", deploymentVersion: 2 } }, second]);
    const next = await channelSnapshot(store, personal, me, access);
    expect(next?.rooms.map(r => r.id)).toEqual(ids);
    expect(next?.rooms.map(r => r.messages.length)).toEqual([0, 1, 0, 0]);
    await publish(2, []);
    expect((await next!.apply({ ...request, requestId: "late", scopeKey: next!.scopeKey })).ok).toBe(false);
    expect((await channelSnapshot(store, personal, me, access))?.rooms).toEqual([]);
    await expect(publish(1, [first])).rejects.toThrow("VERSION_CONFLICT");
  } finally { db.close(); }
});

test("project publication requires admin rights and confines each DM to one human and one agent", async () => {
  const { db, store } = setup();
  try {
    const team = assignment("shared", true);
    const admin = { ...me, canManageProject: true };
    await expect(publishTeamChannels(store, project, me, 0, [team])).rejects.toThrow();
    await expect(publishTeamChannels(store, project, admin, 0, [team, assignment("x", true)])).rejects.toThrow();
    await publishTeamChannels(store, project, admin, 0, [team]);
    const owner = await channelSnapshot(store, project, me, access);
    const reader = await channelSnapshot(store, project, { ...me, accountId: "v" }, access);
    expect(reader?.rooms.map(r => r.kind)).toEqual(["project", "dm"]);
    expect(owner?.rooms[0]?.id).toBe(reader?.rooms[0]?.id);
    expect(owner?.rooms[1]?.id).not.toBe(reader?.rooms[1]?.id);
    expect(owner?.rooms.every(r => r.canPin && r.canSend)).toBe(true);
    expect(reader?.rooms.every(r => !r.canPin && !r.canSend)).toBe(true);
    expect(reader?.rooms[1]?.mentions).not.toContain("@Sam");
  } finally { db.close(); }
});

test("misbound, inactive or malformed assignments fail before replacing the last valid projection", async () => {
  const { db, store } = setup();
  try {
    const a = assignment("stable");
    const invalid: TeamAssignment[][] = [
      [a, a], [assignment("dep-1")], [assignment("foreign", true)],
      [{ ...a, deployment: { ...a.deployment, status: "Paused" } }],
      [{ ...a, agents: [{ id: "other", name: "Agent", roleId: "PM", consented: true }] }],
      [{ ...a, humans: [{ id: "u", name: "Sam" } as TeamAssignment["humans"][number]] }]
    ];
    for (const set of invalid) await expect(publishTeamChannels(store, personal, me, 0, set)).rejects.toThrow();
    expect(await publishTeamChannels(store, personal, me, 0, [a])).toBe(1);
  } finally { db.close(); }
});

import { vi } from "vitest";
import { MESSENGER_COMMANDS } from "../src/domain/messenger";
import { dispatchDue } from "../src/forge/scheduled";
import { executionControl } from "../src/forge/execution";

test("route every command through an authorized channel and keep forwarded text inert", async () => {
  const { store, db } = setup();
  try {
    await publishTeamChannels(store, personal, me, 0, [assignment("first")]);
    const view = (await channelSnapshot(store, personal, me, access))!;
    const room = view.rooms[0]!;
    expect(room.commands).toEqual(MESSENGER_COMMANDS);
    const send = (text:string, threadId?:string) => view.apply({roomId:room.id,scopeKey:view.scopeKey,
      requestId:text, action:{type:"send",message:{text,threadId}}});
    for (const [text,page] of [["/skill","Skills"],["/remember","Knowledge"],["/approval","Approval Inbox"]]) {
      expect(await send(text!)).toMatchObject({ok:true,page});
    }
    for(const command of ["/help","/summary","/skill","/remember","/approval"])
      expect(await send(command+" discarded")).toMatchObject({ok:false});
    expect(await send("/help")).toMatchObject({ok:true,intent:"/help"});
    expect(await send("/schedule missing date")).toMatchObject({ok:false});
    expect(await send("/summary")).toMatchObject({ok:true,intent:"/summary"});
    for (const text of ["/task Validate", "/assign @Quinn Validate", "/meeting Scope", "/report High Risk", "/review @Quinn Release"]) {
      expect(await send(text)).toMatchObject({ok:true,workflow:{taskId:expect.any(String)}});
    }
    const latest=(await channelSnapshot(store,personal,me,access))!;
    const id=latest.rooms[0]!.messages.find(m=>m.text.startsWith("/assign"))!.id;
    expect(await send("/status",id)).toMatchObject({ok:true,workflow:{taskId:expect.any(String)}});
    expect(await send("/stop",id)).toMatchObject({ok:true,workflow:{taskId:expect.any(String)}});
    expect(await send("/stop bogus")).toMatchObject({ok:false});
  } finally { db.close(); }
});

test("unattended delivery rechecks recipients, directory and stop epoch, never replays a command", async () => {
  const {store,db}=setup();
  const now=vi.spyOn(Date,"now").mockReturnValue(100);
  try {
    const admin={...me,canManageProject:true};
    await publishTeamChannels(store,project,admin,0,[assignment("shared",true)]);
    const view=(await channelSnapshot(store,project,me,access))!;
    const schedule=(requestId:string,sendAt:number)=>view.apply({roomId:view.rooms[0]!.id,
      scopeKey:view.scopeKey,requestId,action:{type:"send",message:{text:"/schedule "+requestId,sendAt}}});
    expect(await schedule("later",150)).toMatchObject({ok:true});
    expect(await view.apply({roomId:view.rooms[0]!.id,scopeKey:view.scopeKey,requestId:"literal",
      action:{type:"send",message:{text:"/task @Quinn Review",sendAt:151}}})).toMatchObject({ok:true});
    expect(await schedule("cancel",400000)).toMatchObject({ok:true});
    const run=(allowed=true)=>dispatchDue(store,me.installationId,async subject=>allowed || subject.accountId!=="v");
    now.mockReturnValue(200);
    expect(await run(false)).toBe(0);
    now.mockReturnValue(300201);
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    await executionControl(store,"install",access,{action:"stop",expectedEpoch:0});
    now.mockReturnValue(400001);
    expect(await run()).toBe(0);
    await executionControl(store,"install",access,{action:"resume",expectedEpoch:1});
    expect(await run()).toBe(0);
    const messages=(await channelSnapshot(store,project,me,access))!.rooms[0]!.messages;
    expect(messages.map(m=>m.text)).toEqual(["later","/task @Quinn Review"]);
    expect(messages[1]?.command).toBeUndefined();
  } finally { now.mockRestore(); db.close(); }
});

test("team pause fences both collaboration and scheduled publication across resume",async()=>{
  const {store,db}=setup();
  const now=vi.spyOn(Date,"now").mockReturnValue(100);
  try {
    await publishTeamChannels(store,personal,me,0,[assignment("first")]);
    const view=(await channelSnapshot(store,personal,me,access))!;
    const send=(text:string,sendAt?:number)=>view.apply({roomId:view.rooms[0]!.id,
      scopeKey:view.scopeKey,requestId:text,action:{type:"send",message:{text,sendAt}}});
    expect(await send("Delivery",150)).toMatchObject({ok:true});
    const {ExecutionControlStore}=await import("../src/forge/execution");
    const controls=new ExecutionControlStore(store,"install");
    const initial=await controls.get("install");
    const target={kind:"team" as const,teamId:"first"};
    const key=JSON.stringify(["team","first"]);
    const pause={target,state:"paused" as const,version:1,stoppedAt:120,changedAt:120,changedBy:"u"};
    expect(await controls.put({...initial,revision:1,stopEpoch:1,scopes:{[key]:pause}},0)).toBe(true);
    now.mockReturnValue(200);
    expect(await send("Later",300)).toMatchObject({ok:false});
    expect(await send("/task Blocked")).not.toHaveProperty("workflow");
    expect(await controls.put({...initial,revision:2,stopEpoch:2,scopes:{[key]:{...pause,state:"active",version:2}}},1)).toBe(true);
    expect(await dispatchDue(store,"install",access,access)).toBe(0);
    expect((await channelSnapshot(store,personal,me,access))!.rooms[0]!.messages.map(m=>m.text)).not.toContain("Delivery");
  } finally { now.mockRestore(); db.close(); }
});

test("server channel ports recheck source grants and dispatch only authorized work",async()=>{
  const {store,db}=setup();
  try {
    await publishTeamChannels(store,personal,me,0,[assignment("first")]);
    let allowed=true;
    const queue:string[]=[];
    const options={
      access, sources:async()=>({
        references:[{id:"source",kind:"attachment" as const,label:"Notes"}],
        canRead:()=>allowed,current:()=>allowed
      }),
      runtime:async()=>({
        publish:async (id:string)=>{queue.push(id);}, current:()=>true,budgetAvailable:()=>true,
        authority:async (job:import("../src/domain/runs").Job)=>({
          current:()=>true,authorized:true,approvalValid:true,inputVersion:job.inputVersion,maxCost:10,
          limits:[{scope:"installation",period:"day" as const,cost:100},
            {scope:"root:"+job.rootTaskId,period:"lifetime" as const,calls:4}],
          execute:async()=>{throw Error("NOT_EXPECTED");}
        })
      })
    };
    let bindings=0;
    const runtime=options.runtime;
    options.runtime=async()=>{bindings++;return runtime();};
    const view=(await channelSnapshot(store,personal,me,access,options))!;
    const room=view.rooms[0]!;
    expect(room.references[0]?.label).toBe("Notes");
    const request={scopeKey:view.scopeKey,roomId:room.id,requestId:"test",
      action:{type:"send",message:{text:"/task Review",refs:[{kind:"attachment",id:"source"}]}}};
    expect(await view.apply(request)).toMatchObject({ok:true,workflow:{taskId:expect.any(String)}});
    expect(queue).toHaveLength(1);
    const refreshed=(await channelSnapshot(store,personal,me,access,options))!;
    const messageId=refreshed.rooms[0]!.messages[0]!.id;
    expect(await refreshed.apply({...request,requestId:"pause",action:{type:"workflow",event:{type:"pause"},messageId}}))
      .toMatchObject({ok:true,workflow:{status:"paused"}});
    expect(bindings).toBe(2);
    expect(await view.apply(request)).toMatchObject({ok:false});
    allowed=false;
    expect(await view.apply({...request,requestId:"revoked"})).toMatchObject({ok:false});
    expect((await channelSnapshot(store,personal,me,access))!.rooms[0]!.messages).toEqual([]);
    expect(queue).toHaveLength(1);
  } finally {db.close();}
});

test("a replayed pause cannot undo a subsequent explicit resume",async()=>{
  const {store,db}=setup();
  try {
    await publishTeamChannels(store,personal,me,0,[assignment("first")]);
    const view=(await channelSnapshot(store,personal,me,access))!;
    const roomId=view.rooms[0]!.id;
    const location={scopeKey:view.scopeKey,roomId};
    await view.apply({...location,requestId:"a",action:{type:"send",message:{text:"/task Read"}}});
    const next=(await channelSnapshot(store,personal,me,access))!;
    const messageId=next.rooms[0]!.messages[0]!.id;
    const act=(type:string)=>next.apply({...location,requestId:type,action:{type:"workflow",messageId,
      event:type==="status" ? type : {type}}});
    expect(await act("pause")).toMatchObject({ok:true,workflow:{status:"paused"}});
    expect(await act("resume")).toMatchObject({ok:true});
    await act("pause");
    expect(await act("status")).not.toMatchObject({workflow:{status:"paused"}});
  } finally {db.close();}
});
