import { createHash } from "node:crypto";
import { createRoomProvider, type DeploymentRoom } from "./rooms";
import { ChatStore, resource as messageResource, type Stored, type RoomGrant } from "./chat";
import type { RevisionStore, Scope } from "./storage";

type Actor = { installationId:string;accountId:string };
type ChannelScope = Exclude<Scope,{area:"execution"}>;
type PublishedRoom = Pick<DeploymentRoom,"id"|"kind"|"title"|"teamId"|"deployment"|"deploymentId"|
  "humans"|"agents"|"canSend"|"canPin">;
type Deployment = PublishedRoom["deployment"];
type Directory =
  | { version:number; deployments?:undefined; rooms:PublishedRoom[] }
  | { version:number; deployments:Deployment[]; rooms:Omit<PublishedRoom,"deployment">[] };

function unpack(directory:Directory):PublishedRoom[] {
  if (!directory.deployments) return directory.rooms;
  const deployments=new Map(directory.deployments.map(dep=>[dep.deploymentId,dep]));
  if (deployments.size!==directory.deployments.length) throw Error("INVALID_DIRECTORY");
  return directory.rooms.map(room=>{
    const deployment=deployments.get(room.deploymentId);
    if (!deployment) throw Error("INVALID_DIRECTORY");
    return {...room,deployment};
  });
}

const resource="messenger:deployments";
const denied={ok:false,code:"NOT_AVAILABLE"} as const;

// Called by server-side deployment management only, never exposed as a browser mutation.
export async function publishRooms(store:RevisionStore,scope:ChannelScope,actor:string,
  expectedVersion:number,rooms:PublishedRoom[]) {
  if (!actor || (scope.area==="personal" && actor!==scope.ownerId) ||
      new Set(rooms.map(r=>r.id)).size!==rooms.length) throw Error("INVALID_SCOPE");
  const deployments=new Map<string,Deployment>();
  const value=rooms.map(({id,kind,title,teamId,deployment,deploymentId,humans,agents,canSend,canPin})=>{
    const source=deployment.scope;
    if (source.installationId!==scope.installationId || (scope.area==="personal" ?
      source.scopeType!=="personal" || source.ownerAccountId!==scope.ownerId :
      source.scopeType!=="shared" || source.projectId!==scope.projectId)) throw Error("INVALID_SCOPE");
    const existing=deployments.get(deploymentId);
    if (deployment.deploymentId!==deploymentId || (existing && existing!==deployment &&
        JSON.stringify(existing)!==JSON.stringify(deployment))) throw Error("INVALID_DEPLOYMENT");
    deployments.set(deploymentId,deployment);
    return {id,kind,title,teamId,deploymentId,humans,agents,canSend,canPin};
  });
  // No historical copies of the participant list are required for this projection.
  return store.transition<Directory,number>(scope,resource,{version:0,rooms:[]},old=>{
    if (old.version!==expectedVersion) throw Error("VERSION_CONFLICT");
    return {state:{version:old.version+1,deployments:[...deployments.values()],rooms:value},result:old.version+1};
  });
}

export async function channelSnapshot(store:RevisionStore,scope:ChannelScope,actor:Actor,
  recheck:()=>Promise<boolean>) {
  if (!actor.accountId || actor.installationId!==scope.installationId ||
      (scope.area==="personal" && scope.ownerId!==actor.accountId) || !await recheck()) return null;
  const read=()=>store.read<Directory>(scope,resource);
  const record=await read();
  const revision=record?.version ?? 0;
  const scopeKey=createHash("sha256").update(JSON.stringify([scope,actor,revision])).digest("hex");
  const current=async()=>await recheck() && (await read())?.version===record?.version;
  const published=new Map((record ? unpack(record.value) : [])
    .filter(room=>room.humans.some(h=>h.id===actor.accountId))
    .map(room=>[room.id,room]));
  const provider=createRoomProvider(async (_,roomId)=>{
    const entry=published.get(roomId);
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
  for (const id of published.keys()) {
    const grant=await provider(actor,id);
    if (grant) grants.set(id,{...grant,scopeKey,guard:{resource,version:revision}});
  }
  // Reads are private until the entire snapshot passes its final permission check.
  // Writes always recheck immediately and retain the directory version guard in SQL.
  const provide=(id:string)=>{
    const grant=grants.get(id);
    if (!grant) return null;
    const forwardTargets=[...grants.values()].filter(t=>t.room.id!==id && t.canSend).map(t=>({
      id:t.room.id,label:t.title,recipients:t.room.members.map(m=>({id:m.id,name:m.name}))
    }));
    return {...grant,forwardTargets};
  };
  const reader=new ChatStore(store,async (_,id)=>provide(id));
  const chat=new ChatStore(store,async (_,id)=>await current()?provide(id):null);
  const rooms=[];
  const now=Date.now();
  for (const [id,grant] of grants) {
    if (grant.canSend) {
      const data=await store.read<Stored>(scope,messageResource(grant));
      if (data?.value.messages.some(m=>m.sender===actor.accountId && m.sendAt!==undefined && m.sendAt<=now)) {
        if (await chat.deliverDue(actor,id,now)===null) return null;
      }
    }
    const view=await reader.getRoom(actor,id);
    if (view) rooms.push(view);
  }
  if (!await current()) return null;
  return {scopeKey,rooms,apply:async(input:unknown)=>await current()?chat.apply(actor,input):denied};
}
