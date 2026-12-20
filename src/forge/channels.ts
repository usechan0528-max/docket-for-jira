import { directoryCommitted } from "./channel-commit";
import { repairUpcoming } from "./schedule-index";
import { channelGeneration } from "./channel-controls";
import { createHash } from "node:crypto";
import { approvalAuthority, createRoomProvider, type DeploymentRoom } from "./rooms";
import { MESSENGER_COMMANDS } from "../domain/messenger";
import type { Ledger } from "../domain/runs";
import { relayOffer, routeChat, type RuntimeProvider } from "./command-router";
import { ChatStore, resource as messageResource, type Stored, type RoomGrant } from "./chat";
import type { RevisionStore, Scope } from "./storage";

type Actor = { installationId:string;accountId:string };
type ChannelScope = Exclude<Scope,{area:"execution"}>;
type PublishedRoom = Pick<DeploymentRoom,"sourceDeploymentId"|"id"|"kind"|"title"|"teamId"|"deployment"|"deploymentId"|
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
  const value=rooms.map(({sourceDeploymentId,id,kind,title,teamId,deployment,deploymentId,humans,agents,canSend,canPin})=>{
    const source=deployment.scope;
    if (source.installationId!==scope.installationId || (scope.area==="personal" ?
      source.scopeType!=="personal" || source.ownerAccountId!==scope.ownerId :
      source.scopeType!=="shared" || source.projectId!==scope.projectId)) throw Error("INVALID_SCOPE");
    const existing=deployments.get(deploymentId);
    if (deployment.deploymentId!==deploymentId || (existing && existing!==deployment &&
        JSON.stringify(existing)!==JSON.stringify(deployment))) throw Error("INVALID_DEPLOYMENT");
    deployments.set(deploymentId,deployment);
    return {...(sourceDeploymentId ? {sourceDeploymentId} : {}),id,kind,title,teamId,deploymentId,humans,agents,canSend,canPin};
  });
  // No historical copies of the participant list are required for this projection.
  return store.transition<Directory,number>(scope,resource,{version:0,rooms:[]},old=>{
    if (old.version!==expectedVersion) throw Error("VERSION_CONFLICT");
    return {state:{version:old.version+1,deployments:[...deployments.values()],rooms:value},result:old.version+1};
  });
}

/** Server-only dependencies. Never deserialize grants or execution policy from a client. */
export interface ChannelPorts {
    sources?:(actor:Actor,room:RoomGrant["room"])=>Promise<Pick<RoomGrant,"references"|"canRead"|"current">|null>;
    production?:RoomGrant["production"];
    runtime?:RuntimeProvider;
    workflowOnly?:boolean;
    readOnly?:boolean;
    roomId?:string; scopeKey?:string; epoch?:string; ticketId?:string;
    access:(subject:{installationId:string;accountId:string;projectId:string})=>Promise<boolean>;
}

export async function channelSnapshot(store:RevisionStore,scope:ChannelScope,actor:Actor,
  recheck:()=>Promise<boolean>, options?:ChannelPorts) {
  actor={installationId:actor.installationId,accountId:actor.accountId};
  let delivered=0;
  let pendingDelivery=false;
  if (!actor.accountId || actor.installationId!==scope.installationId ||
      (scope.area==="personal" && scope.ownerId!==actor.accountId) || !await recheck()) return null;
  const read=()=>store.read<Directory>(scope,resource);
  const record=await read();
  if (!await directoryCommitted(store,scope,record)) return null;
  const revision=record?.version ?? 0;
  const scopeKey=createHash("sha256").update(JSON.stringify([scope.installationId,scope.area,
    scope.area==="personal"?scope.ownerId:scope.projectId,actor.accountId,revision])).digest("hex");
  const control=async(grant:RoomGrant)=> {
    const row=await store.read<Ledger>({area:"execution",installationId:scope.installationId},"ledger");
    const generation=channelGeneration(row?.value,grant);
    return {version:row?.version ?? 0,epoch:generation ?? "",stopped:generation===null};
  };
  if (options?.scopeKey && options.scopeKey!==scopeKey) return null;
  const current=async()=>await recheck() && await directoryCommitted(store,scope,record) &&
    (await read())?.version===record?.version;
  const published=new Map((record ? unpack(record.value) : [])
    .filter(room=>(!options?.roomId || room.id===options.roomId) && room.humans.some(h=>h.id===actor.accountId))
    .map(room=>[room.id,room]));
  const provider=createRoomProvider(async (_,roomId)=>{
    const entry=published.get(roomId);
    const member=entry?.humans.find(h=>h.id===actor.accountId);
    if (!entry || !member) return null;
    // External references remain unavailable without live per-recipient grants.
    return {...entry,
      canSend:entry.canSend && (member.canSend ?? scope.area==="personal"),
      canPin:entry.canPin && (member.canPin ?? scope.area==="personal"),
      accountId:actor.accountId,projectId:scope.area==="project"?scope.projectId:undefined,
      accessVersion:revision,allowedCommands:MESSENGER_COMMANDS.filter(c=>entry.kind!=="dm" || c!=="/meeting"),references:[],canRead:()=>false,current:()=>true};
  });
  const grants=new Map<string,RoomGrant>();
  for (const id of published.keys()) {
    const grant=await provider(actor,id);
    if (!grant) continue;
    const sources=await options?.sources?.(actor,grant.room);
    grants.set(id,{...grant,production:options?.production,scopeKey,guard:{resource,version:revision},
      references:sources?.references ?? [],canRead:sources?.canRead ?? grant.canRead,
      current:()=>grant.current() && (!sources || sources.current())});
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
  const live=async (requester:Actor,id:string)=>{
    if (requester.installationId!==actor.installationId || requester.accountId!==actor.accountId ||
        !await current()) return null;
    return provide(id);
  };
  const now=Date.now();
  for (const [id,grant] of grants) {
    if (options?.workflowOnly) continue;
    if (grant.canSend && !options?.readOnly) {
      const data=await store.read<Stored>(scope,messageResource(grant));
      if (!options?.roomId && data) {
        await repairUpcoming(store,grant,actor.accountId,data.value,now).catch(()=>undefined);
      }
      if ((scope.area==="personal" || options) && data?.value.messages.some(m=>m.sender===actor.accountId && m.sendAt!==undefined && m.sendAt<=now)) {
        const safety=await control(grant);
        if (!safety.stopped && (options?.epoch===undefined || safety.epoch===options.epoch)) {
          const chat=new ChatStore(store,async (who,key)=>{
            const fresh=await live(who,key);
            if (!fresh?.guard) return null;
            if (scope.area==="project" && options) {
              for (const member of fresh.room.members) {
                if (member.kind==="human" && !await options.access({
                  installationId:scope.installationId,accountId:member.id,projectId:scope.projectId
                })) return null;
              }
            }
            return {...fresh,deliveryEpoch:safety.epoch,guard:{...fresh.guard,executionVersion:safety.version}};
          });
          const count=await chat.deliverDue(actor,id,now);
          if (count===null) return null;
          delivered+=count;
          if (options?.ticketId) {
            const latest=await store.read<Stored>(scope,messageResource(grant));
            pendingDelivery=!!latest?.value.messages.some(m=>m.sender===actor.accountId &&
              id+":"+m.id===options.ticketId && !!m.sendAt &&
              latest.value.schedules?.[m.id]?.epoch===safety.epoch &&
              latest.value.schedules[m.id]?.scopeKey===scopeKey);
          }
        }
      }
    }
  }
  // Only overlap independent reads. Keep delivery serial, preserve directory order
  // and withhold the entire result until the final access check.
  const rooms=[];
  const entries=options?.workflowOnly ? [] : [...grants.entries()];
  const batchSize=3;
  for(let start=0;start<entries.length;start+=batchSize){
    const batch=await Promise.all(entries.slice(start,start+batchSize).map(async ([id,grant])=>{
      const view=await reader.getRoom(actor,id);
      if(view) return {...view,relay:await relayOffer(grant,actor,options?.runtime)};
    }));
    for(const view of batch) if(view) rooms.push(view);
  }
  if (!await current() || [...grants.values()].some(g=>!g.current())) return null;
  // Internal only. Never accept leadership or deployment identity from the bridge.
  const authority = (id:string) => {
    const room=published.get(id);
    return room && grants.has(id) && room.sourceDeploymentId ?
      approvalAuthority(room.deployment,room.sourceDeploymentId,room.agents.map(a=>a.id)) : null;
  };
  return {authority,scopeKey,rooms,delivered,live,pendingDelivery,apply:async(input:unknown)=>await current()
    ? routeChat(store,live,actor,input,control,options?.runtime).catch(()=>denied) : denied};
}
