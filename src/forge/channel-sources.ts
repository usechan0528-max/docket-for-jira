import api, { getAppContext, route } from "@forge/api";
import { z } from "zod";
import type { ChannelPorts } from "./channels";
import { ProjectRecords } from "./hosts/project";
import type { StudioDeploymentState } from "./studio-deployments";
import type { RevisionStore, Scope } from "./storage";

const numeric=/^[1-9]\d{0,18}$/;
const listing=z.object({issues:z.array(z.object({
  id:z.string().regex(numeric),
  key:z.string().regex(/^[A-Z][A-Z0-9_]{0,99}-[1-9]\d{0,18}$/),
  fields:z.object({project:z.object({id:z.string()}),labels:z.array(z.string()),security:z.unknown()})
})).max(20)});

// One short-lived intersection per verified room. Never grant access from browser
// references, issue titles, cached Jira permissions or another participant's token.
export function channelSources(store:RevisionStore,scope:Scope, personal?:{viewer:{installationId:string;accountId:string}}):NonNullable<ChannelPorts["sources"]> {
  return async (actor,room)=>{
    try {
      const {installationId}=scope;
      // An interactive inbox proves only the caller's access, never a room-wide delivery grant.
      const viewer=personal?.viewer;
      if(viewer && (viewer.installationId!==installationId || viewer.accountId!==actor.accountId)) return null;
      if(scope.area!=="project" || actor.installationId!==installationId ||
        room.installationId!==installationId || getAppContext().installationAri.installationId!==installationId ||
        !numeric.test(scope.projectId) || !room.members.some(m=>m.kind==="human" && m.id===actor.accountId)) return null;
      const {projectId}=scope;
      const records=new ProjectRecords(store,installationId,projectId);
      const [settings,tracking,source]=await Promise.all([
        records.settings(()=>new Date().toISOString()),records.tracking(),
        store.read<StudioDeploymentState>(scope,"studio:deployments:v1")
      ]);
      const policy=settings.value;
      const assignment=source?.value.deployments.find(r=>r.assignmentId===room.teamId);
      const dep=assignment?.deployment;
      // Filtered deployments need an independent proof that every target matches.
      if(!settings.stored || policy.enabled!==true || policy.paused!==false || !assignment ||
        !dep || dep.scope.scopeType!=="shared" || dep.scope.installationId!==installationId ||
        dep.scope.projectId!==projectId || dep.status!=="Active" || !dep.connectedProjectIds.includes(projectId) ||
        Object.keys(dep.filters).length!==0) return null;
      const humans:string[]=[];
      for(const member of room.members) {
        if(member.kind==="human") {
          if(!assignment.humans.some(h=>h.id===member.id)) return null;
          humans.push(member.id);
        } else if(assignment.agentConsents[member.id]!==true ||
          !dep.members.some(m=>!m.isHuman && m.agentId===member.id)) return null;
      }
      const ids=tracking.value.runtime?.issues.filter(i=>i.phase==="current" && numeric.test(i.issueId))
        .slice(0,20).map(i=>i.issueId);
      if(!ids?.length) return null;
      const jql="project = "+projectId+" AND id IN ("+ids.join(",")+")";
      const expires=Date.now()+15000;
      const current=()=>Date.now()<expires;
      const grants=await Promise.all((viewer?[viewer.accountId]:humans).map(async accountId=>{
        const result=await (viewer?api.asUser():api.asUser(accountId)).requestJira(
          route`/rest/api/3/search/jql?jql=${jql}&fields=project,labels,security&maxResults=20`);
        if(!result.ok) throw Error("NOT_AVAILABLE");
        const {issues}=listing.parse(await result.json());
        return new Map(issues.filter(i=>i.fields.security===null && ids.includes(i.id) && i.fields.project.id===projectId &&
          !i.fields.labels.some(label=>policy.excludedLabels.includes(label))).map(i=>[i.id,i.key]));
      }));
      const references=[...grants[0]!].filter(([id,key])=>grants.every(g=>g.get(id)===key))
        .map(([id,label])=>({id,label,kind:"issue" as const}));
      if(!references.length || !current()) return null;
      const [fresh,deployments]=await Promise.all([
        records.settings(()=>new Date().toISOString()),store.read<StudioDeploymentState>(scope,"studio:deployments:v1")
      ]);
      if(fresh.rev!==settings.rev || deployments?.version!==source?.version) return null;
      const allowed=new Set(references.map(ref=>ref.id));
      return {references,current,canRead:(user,ref)=>current() && ref.kind==="issue" &&
        allowed.has(ref.id) && (!viewer || viewer.accountId===user) && room.members.some(m=>m.id===user)};
    } catch { return null; }
  };
}
