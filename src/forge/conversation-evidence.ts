import type {StudioDeploymentState} from "./studio-deployments";
import {hashOf} from "../domain/policy";
import {readMessages} from "../domain/messenger";
import {channelSnapshot} from "./channels";
import {resource,type Stored} from "./chat";
import {forgePermissions} from "./permissions";
import type {RevisionStore,Scope} from "./storage";

type RoomScope=Exclude<Scope,{area:"execution"}>;
type Viewer={installationId:string;accountId:string};

export async function verifiedMessage(store:RevisionStore,scope:RoomScope,viewer:Viewer,
  roomId:string,messageId:string){
  if(!roomId || !messageId || viewer.installationId!==scope.installationId) return null;
  const allowed=async()=>scope.area==="personal" ? scope.ownerId===viewer.accountId :
    (await forgePermissions(viewer.accountId).project(viewer.accountId,scope.projectId))?.browse===true;
  // Evidence reads must never dispatch due messages or execute slash commands.
  const snapshot=await channelSnapshot(store,scope,viewer,allowed,{
    roomId,workflowOnly:true,access:async()=>false
  });
  if(!snapshot) return null;
  const grant=await snapshot.live(viewer,roomId);
  if(!grant?.guard || !grant.current()) return null;
  if(scope.area==="project" && grant.room.kind!=="project") return null;
  const row=await store.read<Stored>(scope,resource(grant));
  if(!row) return null;
  const room={...grant.room,messages:row.value.messages};
  const visible=readMessages(room,{actorId:viewer.accountId,installationId:scope.installationId,
    roomIds:[roomId],allowedCommands:grant.allowedCommands,messageId,now:Date.now(),canRead:grant.canRead});
  const messages=new Map(visible.map(m=>[m.id,m]));
  if(messages.size!==visible.length) return null;
  const chain=new Map<string,typeof visible[number]>();
  const pending=[messageId];
  while(pending.length){
    const id=pending.pop()!;
    if(chain.has(id)) continue;
    const message=messages.get(id);
    // A Jira reference needs an independent source revision, absent on legacy messages.
    if(!message || message.refs.length || chain.size>=100) return null;
    chain.set(id,message);
    if(message.threadId) pending.push(message.threadId);
    if(message.quoteId) pending.push(message.quoteId);
  }
  if(!await snapshot.live(viewer,roomId) || !grant.current()) return null;
  const authority=scope.area==="project" ? snapshot.authority(roomId) : null;
  if(scope.area==="project"){
    if(!authority || authority.assignmentId!==room.teamId) return null;
    const source=await store.read<StudioDeploymentState>(scope,"studio:deployments:v1");
    if(source){
      const matches=source.value.deployments.filter(r=>r.assignmentId===room.teamId);
      const dep=matches[0]?.deployment;
      if(source.value.channelDirectoryVersion!==grant.guard.version || matches.length!==1 || !dep ||
        dep.scope.scopeType!=="shared" || dep.scope.projectId!==scope.projectId ||
        dep.scope.installationId!==scope.installationId || dep.status!=="Active" || dep.leaderSuspended ||
        dep.deploymentId!==authority.deploymentId || dep.deploymentVersion!==authority.deploymentVersion ||
        dep.leaderMode!==authority.leaderMode || dep.leaderAgentId!==authority.leaderAgentId ||
        (dep.leaderChangedAt??null)!==authority.leaderChangedAt) return null;
    }
    if(!await snapshot.live(viewer,roomId)) return null;
  }
  const revision=hashOf({...(authority?{authority}:{}),scope,roomId,teamId:room.teamId,directory:grant.guard.version,
    messages:[...chain.values()].map(({pinned,...message})=>message)});
  return {text:chain.get(messageId)!.text,evidence:{sourceId:"message:"+messageId,revision}};
}

export async function conversationEvidence(...args:Parameters<typeof verifiedMessage>){
  return (await verifiedMessage(...args))?.evidence ?? null;
}
