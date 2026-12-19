import { expect, test } from "vitest";
import type { RoomView } from "../ui/messenger/Messenger";
import type { TeamDeployment } from "../src/domain/deployments/types";
import { ChatStore } from "../src/forge/chat";
import { createRoomProvider, type DeploymentRoom } from "../src/forge/rooms";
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

test("a fresh deployment projects only authorized room members, groups and UI mention tokens", async () => {
  const source = snapshot();
  const provider = createRoomProvider(async () => source);
  const grant = await provider(actor, "r");
  expect(grant?.room.groups).toEqual({ Review: ["qa","pm"] });
  expect(grant?.room.leaderId).toBe("qa");
  const store = new ChatStore(new RevisionStore({ read: async () => undefined, write: async () => 0 }), provider);
  const result: RoomView | null = await store.getRoom(actor, "r");
  expect(result?.mentions).toEqual(["@Sam", "@Quinn", "@Pat", "@Review", "@everyone", "@leader"]);
  expect(JSON.stringify(result)).not.toContain("deploymentId");
  source.accessVersion++;
  expect((await provider(actor, "r"))?.scopeKey).not.toEqual(grant?.scopeKey);
  source.current = () => false;
  expect(grant?.current()).toBe(false);
  expect(await store.getRoom(actor, "r")).toBeNull();
});

test("identity, binding, deployment lifecycle, roles and consent cannot be bypassed", async () => {
  const base = snapshot();
  const provider = createRoomProvider(async () => base);
  expect(await provider({ ...actor, installationId: "other" }, "r")).toBeNull();
  expect(await provider({ ...actor, accountId: "other" }, "r")).toBeNull();
  expect(await provider(actor, "other")).toBeNull();
  const invalid: Partial<DeploymentRoom>[] = [
    { teamId: "foreign" }, { deploymentId: "other" }, { kind: "project" },
    { humans: [...base.humans, { id: "x", name: "Cross-owner" }] },
    { agents: [{ id: "qa", name: "Quinn", roleId: "PM" }] },
    { agents: [{ id: "not-in-team", name: "Quinn", roleId: "PM" }] },
    { deployment: { ...deployment, status: "Undeployed" } },
    { deployment: { ...deployment, status: "Paused" } },
    { deployment: { ...deployment, members: deployment.members.map(m => ({ ...m, requiresConsent: true })) } },
    { deployment: { ...deployment, groups: [] } },
    { deployment: { ...deployment, scope: { ...actor, scopeType: "personal", ownerAccountId: "x" } } }
  ];
  for (const change of invalid) {
    expect(await createRoomProvider(async () => ({ ...base, ...change }))(actor, "r")).toBeNull();
  }
});

test("project membership is scoped to the actual connected project, and DMs never inherit team groups", async () => {
  const source = snapshot();
  source.kind = "project";
  source.deployment = { ...deployment, scope: { scopeType: "shared", installationId: "i", projectId: "p" } };
  const provider = createRoomProvider(async () => source);
  expect(await provider(actor, "r")).toBeNull();
  source.projectId = "other";
  expect(await provider(actor, "r")).toBeNull();
  source.projectId = "p";
  expect((await provider(actor, "r"))?.scope).toEqual({ installationId: "i", area: "project", projectId: "p" });
  source.kind = "dm";
  expect(await provider(actor, "r")).toBeNull();
  source.agents = source.agents.slice(1);
  const dm = await provider(actor, "r");
  expect(dm?.room.groups).toEqual({});
  expect(dm?.room.leaderId).toBeUndefined();
  source.agents = [];
  source.humans = [...source.humans, { id: "other", name: "Someone" }];
  expect(await provider(actor, "r")).toBeNull();
});

test("published deployment rooms cross the bridge only in their current scope",async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {channelSnapshot, publishRooms}=await import("../src/forge/channels");
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  let beforeWrite:(()=>Promise<unknown>)|undefined;
  const store=new RevisionStore({
    read:async (sql,args)=>db.prepare(sql).get(...args) as any,
    write:async (sql,args)=>{
      const hook=beforeWrite;
      beforeWrite=undefined;
      await hook?.();
      return Number(db.prepare(sql).run(...args).changes);
    }
  });
  const scope={installationId:"i",area:"personal",ownerId:"me"} as const;
  const room=snapshot();
  const access=async()=>true;
  expect((await channelSnapshot(store,scope,actor,access))?.rooms).toEqual([]);
  await publishRooms(store,scope,actor.accountId,0,[room]);
  const current=await channelSnapshot(store,scope,actor,access);
  expect(current?.rooms[0]?.scopeKey).toBe(current?.scopeKey);
  expect(await channelSnapshot(store,scope,{...actor,accountId:"other"},access)).toBeNull();
  expect(await channelSnapshot(store,scope,actor,async()=>false)).toBeNull();
  const send={scopeKey:current!.scopeKey,roomId:"r",requestId:"send",action:{type:"send",message:{text:"@Quinn review"}}};
  expect((await current!.apply(send)).ok).toBe(true);
  expect((await channelSnapshot(store,scope,actor,access))?.rooms[0]?.messages).toHaveLength(1);
  beforeWrite=()=>publishRooms(store,scope,actor.accountId,1,[]);
  expect((await current!.apply({...send,requestId:"during-revoke"})).ok).toBe(false);
  expect((await current!.apply({...send,requestId:"post-revoke"})).ok).toBe(false);
  expect((await channelSnapshot(store,scope,actor,access))?.rooms).toEqual([]);
  await publishRooms(store,scope,actor.accountId,2,[room,{...room,id:'r2'}]);
  const restored=await channelSnapshot(store,scope,actor,access);
  expect(restored?.rooms[0]?.messages).toHaveLength(1);
  beforeWrite=()=>publishRooms(store,scope,actor.accountId,3,[]);
  expect((await restored!.apply({...send,scopeKey:restored!.scopeKey,roomId:"r2"})).ok).toBe(false);
  expect((await channelSnapshot(store,scope,actor,access))?.rooms).toEqual([]);
  db.close();
});

test("a suspended leader cannot receive leader mentions in the current room", async () => {
  const source = {...snapshot(),deployment:{...deployment,leaderSuspended:true}};
  const provider = createRoomProvider(async () => source);
  const grant = await provider(actor, "r");
  expect(grant).toBeTruthy();
  expect(grant?.room.leaderId).toBeUndefined();
  const store = new ChatStore(new RevisionStore({ read: async () => undefined, write: async () => 0 }), provider);
  expect((await store.getRoom(actor,"r"))?.mentions).not.toContain("@leader");
});
