import {parseIdentity} from "../domain/access.js";
import {effectiveLeader} from "../domain/deployments/types.js";
import type {WorkSampleItem} from "../domain/insights/index.js";
import {combineTimelines,requestTimeline} from "../domain/requests/timeline.js";
import type {AssessedRequest} from "../domain/requests/types.js";
import type {DerivedRecord,TeamDirectory,TeamInfo} from "../domain/workspace/index.js";
import {personalTaskFeed,type PersonalTaskFeedItem} from "./hosts/task-feed.js";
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
    return state.deployments.filter(r=>r.deployment.status==="Active").map(r=>{
      const leader=effectiveLeader(r.deployment);
      return {
        installationId,ownerId,name:r.deployment.name,teamId:r.assignmentId,scope:"personal",active:true,
        members:r.deployment.members.filter(m=>!m.isHuman && r.agentConsents[m.agentId]===true).map(m=>({
          agentId:m.agentId,role:leader==="ai" && m.agentId===r.deployment.leaderAgentId?"leader":"member",
          // Consent-gated members must not inherit tasks shared before their grant.
          joinedAt:m.requiresConsent ? r.deployment.updatedAt : r.deployment.deployedAt
        }))
      };
    });
  };
  return {personalTeams,team:async(installationId,id)=>
    (await personalTeams(installationId,actor.accountId)).find(t=>t.teamId===id) ?? null};
}

export interface StudioTaskSnapshot {
  fingerprint:string;
  tasks:OverviewTask[];
  samples:WorkSampleItem[];
}

/**
 * Facts behind Work Insights for one feed item (P15). Nothing is invented: a value that cannot be shown
 * from the task, its recorded due changes, its linked requests or the AI run record is null (unknown).
 */
export interface SampleEvidence {
  /** Assessed requests by ID, read with the owner's live access. Null when they could not be read. */
  readonly requests:ReadonlyMap<string,AssessedRequest>|null;
  /** Task IDs with a current AI run on record. Null when the record could not be read. */
  readonly aiRuns:ReadonlySet<string>|null;
}

export function feedItemToSample(item:PersonalTaskFeedItem,ownerAccountId:string,evidence:SampleEvidence):WorkSampleItem {
  const due=parseDueMs(item.dueDate,item.dueTime);
  const facts=item.analytics;
  const history=facts?.dueHistory ?? null;
  const partial=facts?.dueHistoryPartial===true;
  const first=partial ? undefined : history?.[0];
  // The first due date is known from a complete record of changes, or because the task never changed.
  const initialDueKnown=(!!history?.length && !partial) || (facts && !history ? !facts.edited : false);
  const initialDueMs=first ? parseDueMs(first.dueDate,first.dueTime) : initialDueKnown ? due : null;
  // Changes are counted only from a complete record; an unedited older task has none.
  const dueChangeCount=history && !partial ? Math.max(0,history.length-1) : facts && !history && !facts.edited ? 0 : null;
  const requestIds=facts?.requestIds ?? [];
  const requestFactsKnown=!requestIds.length || evidence.requests!==null;
  const timelines=requestFactsKnown ? requestIds.flatMap(id=>{
    const found=evidence.requests?.get(id);
    return found ? [requestTimeline(found)] : [];
  }) : [];
  const timing=combineTimelines(timelines);
  const aiEvidence=evidence.aiRuns===null ? "unknown" as const : evidence.aiRuns.has(item.taskId) ? "recorded" as const : "none" as const;
  return {
    taskId:item.taskId,ownerAccountId,createdAtMs:Date.parse(item.createdAt),
    completedAtMs:item.status==="done"?Date.parse(item.updatedAt):null,planned:item.planned,
    initialDueMs,currentDueMs:due,initialDueKnown,requestFactsKnown:requestFactsKnown && timelines.length===requestIds.length,
    requestedAtMs:timing?.requestedAtMs ?? null,firstResponseAtMs:timing?.firstResponseAtMs ?? null,
    fulfilledAtMs:timing?.fulfilledAtMs ?? null,dependencyKey:timing?.dependencyKey ?? null,dueChangeCount,
    aiAssisted:aiEvidence==="recorded",aiEvidence,
    loggedIntervals:item.timeEntries.map(e=>({startMs:Date.parse(e.start),endMs:Date.parse(e.end)}))
  };
}

/** Tasks an AI run actually produced output from, at the task's current access version. */
export function recordedAiRuns(records:readonly DerivedRecord[],items:readonly PersonalTaskFeedItem[]):Set<string> {
  const current=new Map(items.map(i=>[i.taskId,i.accessVersion]));
  const out=new Set<string>();
  for(const record of records){
    if(record.kind!=="run" || record.invalidated) continue;
    for(const input of record.inputs) if(current.get(input.taskId)===input.accessVersion) out.add(input.taskId);
  }
  return out;
}

export interface StudioFeedEvidencePorts {
  /** Assessed requests for the owner, each rechecked against the owner's current access. Codex wires it. */
  readonly requestFacts?:(actor:StudioDeploymentActor,requestIds:readonly string[])=>Promise<ReadonlyMap<string,AssessedRequest>>;
}

/** One server-bound snapshot per read. Do not retain notes, attachments or Jira links. */
export function studioFeedPorts(revisions:RevisionStore,context:unknown,evidencePorts:StudioFeedEvidencePorts={}):TrackCHostPorts {
  const identity=parseIdentity(context);
  if(!identity) return {};
  const {installationId,accountId}=identity;
  const deps={revisions,clock:{now:()=>new Date().toISOString()},directory:studioTeamDirectory(revisions,identity)};
  const caller={...identity,moduleKey:"docket-global"};
  const ledger=new WorkspaceStore(revisions,{installationId,area:"personal",ownerId:accountId});
  return {
    derivedLedger:ledger,
    taskSnapshot:async actor=>{
      if(actor.accountId!==accountId || actor.installationId!==installationId) throw Error("NOT_AVAILABLE");
      const tasks:OverviewTask[]=[];
      const items:PersonalTaskFeedItem[]=[];
      const seen=new Set<string>();
      let cursor:string|undefined;
      let fingerprint:string|undefined;
      do {
        const page=await personalTaskFeed(deps,caller,{cursor,limit:100,requireActiveGrant:true,ownerAnalytics:true});
        if(!page.ok) throw Error("NOT_AVAILABLE");
        const data=page.data;
        fingerprint ??=data.fingerprint;
        if(fingerprint!==data.fingerprint || (!data.items.length && data.nextCursor)) throw Error("NOT_AVAILABLE");
        for(const item of data.items){
          if(seen.has(item.taskId)) throw Error("NOT_AVAILABLE");
          seen.add(item.taskId);
          tasks.push({id:item.taskId,title:item.title,ownerId:accountId,installationId,status:item.status});
          items.push(item);
        }
        cursor=data.nextCursor ?? undefined;
        if(!cursor && data.counts.tasks!==tasks.length) throw Error("NOT_AVAILABLE");
      } while(cursor);
      const personal={installationId,area:"personal" as const,ownerId:accountId};
      const aiRuns=await ledger.list(personal).then(records=>recordedAiRuns(records,items),()=>null);
      const requestIds=[...new Set(items.flatMap(i=>i.analytics?.requestIds ?? []))];
      const requests=!requestIds.length ? new Map<string,AssessedRequest>()
        : evidencePorts.requestFacts ? await evidencePorts.requestFacts(actor,requestIds).catch(()=>null) : null;
      const samples=items.map(item=>feedItemToSample(item,accountId,{requests,aiRuns}));
      return {tasks,samples,fingerprint};
    }
  };
}
