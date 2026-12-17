import { createHash } from "node:crypto";
import { createRoomProvider, type DeploymentRoom } from "./rooms";
import { ChatStore, type RoomGrant } from "./chat";
import type { RevisionStore, Scope } from "./storage";

type Actor = { installationId:string;accountId:string };
type ChannelScope = Exclude<Scope,{area:"execution"}>;
type PublishedRoom = Pick<DeploymentRoom,"id"|"kind"|"title"|"teamId"|"deployment"|"deploymentId"|
  "humans"|"agents"|"canSend"|"canPin">;
const resource="messenger:deployments";
const denied={ok:false,code:"NOT_AVAILABLE"} as const;

// Called by server-side deployment management only, never exposed as a browser mutation.
export async function publishRooms(store:RevisionStore,scope:ChannelScope,actor:string,
  expectedVersion:number,rooms:PublishedRoom[]) {
  if (!actor || (scope.area==="personal" && actor!==scope.ownerId) ||
      new Set(rooms.map(r=>r.id)).size!==rooms.length) throw Error("INVALID_SCOPE");
  const value=rooms.map(({id,kind,title,teamId,deployment,deploymentId,humans,agents,canSend,canPin})=>{
    const source=deployment.scope;
    if (source.installationId!==scope.installationId || (scope.area==="personal" ?
      source.scopeType!=="personal" || source.ownerAccountId!==scope.ownerId :
      source.scopeType!=="shared" || source.projectId!==scope.projectId)) throw Error("INVALID_SCOPE");
    return {id,kind,title,teamId,deployment,deploymentId,humans,agents,canSend,canPin};
  });
  // No historical copies of the participant list are required for this projection.
  return store.transition(scope,resource,{version:0,rooms:[] as PublishedRoom[]},old=>{
    if (old.version!==expectedVersion) throw Error("VERSION_CONFLICT");
    return {state:{version:old.version+1,rooms:value},result:old.version+1};
  });
}

export async function channelSnapshot(store:RevisionStore,scope:ChannelScope,actor:Actor,
  recheck:()=>Promise<boolean>) {
  if (!actor.accountId || actor.installationId!==scope.installationId ||
      (scope.area==="personal" && scope.ownerId!==actor.accountId) || !await recheck()) return null;
  const read=()=>store.read<{version:number;rooms:PublishedRoom[]}>(scope,resource);
  const record=await read();
  const revision=record?.version ?? 0;
  const scopeKey=createHash("sha256").update(JSON.stringify([scope,actor,revision])).digest("hex");
  const current=async()=>await recheck() && (await read())?.version===record?.version;
  const published=record?.value.rooms ?? [];
  const provider=createRoomProvider(async (_,roomId)=>{
    const entry=published.find(r=>r.id===roomId);
    const member=entry?.humans.find(h=>h.id===actor.accountId);
    if (!entry || !member) return null;
    // External references and effectful commands require live ACL/command providers.
    return {...entry,
      canSend:entry.canSend && (member.canSend ?? scope.area==="personal"),
      canPin:entry.canPin && (member.canPin ?? scope.area==="personal"),
      accountId:actor.accountId,projectId:scope.area==="project"?scope.projectId:undefined,
      accessVersion:revision,allowedCommands:["/help"],references:[],canRead:()=>false,current:()=>true};
  });
  const grants=new Map<string,RoomGrant>();
  for (const {id} of published) {
    const grant=await provider(actor,id);
    if (grant) grants.set(id,{...grant,scopeKey,guard:{resource,version:revision}});
  }
  const chat=new ChatStore(store,async (_,id)=>{
    const grant=grants.get(id);
    if (!grant || !await current()) return null;
    const forwardTargets=[...grants.values()].filter(t=>t.room.id!==id && t.canSend).map(t=>({
      id:t.room.id,label:t.title,recipients:t.room.members.map(m=>({id:m.id,name:m.name}))
    }));
    return {...grant,forwardTargets};
  });
  const rooms=[];
  for (const id of grants.keys()) {
    await chat.deliverDue(actor,id);
    const view=await chat.getRoom(actor,id);
    if (view) rooms.push(view);
  }
  if (!await current()) return null;
  return {scopeKey,rooms,apply:async(input:unknown)=>await current()?chat.apply(actor,input):denied};
}
