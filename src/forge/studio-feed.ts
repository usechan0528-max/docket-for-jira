import {parseIdentity} from "../domain/access.js";
import type {WorkSampleItem} from "../domain/insights/index.js";
import type {TeamDirectory,TeamInfo} from "../domain/workspace/index.js";
import {personalTaskFeed} from "./hosts/task-feed.js";
import {StudioDeploymentStore, type StudioDeploymentActor} from "./studio-deployments.js";
import {parseDueMs, type OverviewTask} from "./studio-workspace-data.js";
import type {RevisionStore} from "./storage.js";
import type {TrackCHostPorts} from "./track-c-host.js";
import {WorkspaceStore} from "./workspace-store.js";

export function studioTeamDirectory(revisions:RevisionStore,actor:StudioDeploymentActor):TeamDirectory {
  const deployments=new StudioDeploymentStore(revisions);
  const personalTeams=async(installationId:string,ownerId:string):Promise<TeamInfo[]>=>{
    if(installationId!==actor.installationId || ownerId!==actor.accountId) return [];
    const state=await deployments.getState(actor,{scopeType:"personal",installationId,ownerAccountId:ownerId});
    const directory=await revisions.read({area:"personal",installationId,ownerId},"messenger:deployments");
    if(state.channelDirectoryVersion!==(directory?.version ?? 0)) return [];
    return state.deployments.filter(r=>r.deployment.status==="Active").map(r=>({
      installationId,ownerId,name:r.deployment.name,teamId:r.assignmentId,scope:"personal",active:true,
      members:r.deployment.members.filter(m=>!m.isHuman && r.agentConsents[m.agentId]===true).map(m=>({
        agentId:m.agentId,role:m.agentId===r.deployment.leaderAgentId?"leader":"member",
        // Consent-gated members must not inherit tasks shared before their grant.
        joinedAt:m.requiresConsent ? r.deployment.updatedAt : r.deployment.deployedAt
      }))
    }));
  };
  return {personalTeams,team:async(installationId,id)=>
    (await personalTeams(installationId,actor.accountId)).find(t=>t.teamId===id) ?? null};
}

export interface StudioTaskSnapshot {
  fingerprint:string;
  tasks:OverviewTask[];
  samples:WorkSampleItem[];
}

/** One server-bound snapshot per read. Do not retain notes, attachments or Jira links. */
export function studioFeedPorts(revisions:RevisionStore,context:unknown):TrackCHostPorts {
  const identity=parseIdentity(context);
  if(!identity) return {};
  const {installationId,accountId}=identity;
  const deps={revisions,clock:{now:()=>new Date().toISOString()},directory:studioTeamDirectory(revisions,identity)};
  const caller={...identity,moduleKey:"docket-global"};
  return {
    derivedLedger:new WorkspaceStore(revisions,{installationId,area:"personal",ownerId:accountId}),
    taskSnapshot:async actor=>{
      if(actor.accountId!==accountId || actor.installationId!==installationId) throw Error("NOT_AVAILABLE");
      const tasks:OverviewTask[]=[];
      const samples:WorkSampleItem[]=[];
      const seen=new Set<string>();
      let cursor:string|undefined;
      let fingerprint:string|undefined;
      do {
        const page=await personalTaskFeed(deps,caller,{cursor,limit:100,requireActiveGrant:true});
        if(!page.ok) throw Error("NOT_AVAILABLE");
        const data=page.data;
        fingerprint ??=data.fingerprint;
        if(fingerprint!==data.fingerprint || (!data.items.length && data.nextCursor)) throw Error("NOT_AVAILABLE");
        for(const item of data.items){
          if(seen.has(item.taskId)) throw Error("NOT_AVAILABLE");
          seen.add(item.taskId);
          tasks.push({id:item.taskId,title:item.title,ownerId:accountId,installationId,status:item.status});
          const due=parseDueMs(item.dueDate,item.dueTime);
          samples.push({taskId:item.taskId,ownerAccountId:accountId,createdAtMs:Date.parse(item.createdAt),
            completedAtMs:item.status==="done"?Date.parse(item.updatedAt):null,planned:item.planned,
            initialDueMs:due,currentDueMs:due,aiAssisted:false,
            loggedIntervals:item.timeEntries.map(e=>({startMs:Date.parse(e.start),endMs:Date.parse(e.end)}))});
        }
        cursor=data.nextCursor ?? undefined;
        if(!cursor && data.counts.tasks!==tasks.length) throw Error("NOT_AVAILABLE");
      } while(cursor);
      return {tasks,samples,fingerprint};
    }
  };
}
