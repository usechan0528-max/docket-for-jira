import { randomUUID } from "node:crypto";
import { z } from "zod";
import { COACHING_MODES } from "../domain/coach";
import type { LibraryScope } from "../domain/library";
import type { StudioDeploymentActor } from "./studio-deployments";
import type { TrackCPersistentHost } from "./track-c-host";

const id=z.string().trim().min(1).max(255);
const project=z.string().regex(/^[1-9]\d{0,254}$/);
const expectedVersion=z.number().int().positive();
const target={deploymentId:id,expectedVersion};
const format=z.enum(["markdown","json"]);
const content=z.string().trim().min(1).max(40000);
const empty=z.strictObject({});
function deny():never { throw Error("NOT_AVAILABLE"); }

export async function liveOperation(host:TrackCPersistentHost,scope:LibraryScope,actor:StudioDeploymentActor,
  name:string,fields:Record<string,unknown>,browse:(id:string)=>Promise<boolean>) {
  const {deployments,skills,knowledgeMemory:km,workspaceData:work}=host;
  switch(name) {
    case "studio.deployments":
      empty.parse(fields);
      return (await deployments.listDeployments(actor,scope)).map(r=>r.deployment);
    case "studio.deploy": {
      const {teamDefinitionId,projectIds}=z.strictObject({teamDefinitionId:id,projectIds:z.array(project).max(30)}).parse(fields);
      if(scope.scopeType==="shared" && projectIds.some(p=>p!==scope.projectId)) deny();
      for(const p of projectIds) if(!await browse(p)) deny();
      const team=(await host.listDefinitions(scope)).find(d=>d.definitionId===teamDefinitionId);
      if(!team || team.kind!=="team" || team.status!=="Active" || team.publishedVersion!==team.version) deny();
      return (await deployments.deploy(actor,scope,team,{overrides:{projectIds}})).deployment;
    }
    case "studio.channels.status":
    case "studio.channels.reconcile": {
      empty.parse(fields);
      const status = name === "studio.channels.status"
        ? await deployments.getChannelRecoveryStatus(actor,scope)
        : await deployments.reconcileChannelDirectory(actor,scope,browse);
      // Only project recovery advice. Never expose channel membership or missing assignment IDs.
      return z.object({
        inSync:z.boolean(),stateVersion:z.number().int().nonnegative(),
        expectedChannelDirectoryVersion:z.number().int().nonnegative(),
        actualChannelDirectoryVersion:z.number().int().nonnegative(),
        revocationEpoch:z.number().int().nonnegative(),
        recoveryAction:z.enum(["none","republish_authoritative_channels"]),
        recommendedAction:z.enum(["none","retry_interrupted_revocation","republish_authoritative_channels"]).optional(),
        pendingRevocationDetected:z.boolean().optional()
      }).parse(status);
    }
    case "studio.participants.list":
    case "studio.participants": {
      if(scope.scopeType!=="shared" || !actor.canManageProject) deny();
      if(name==="studio.participants.list"){
        const {deploymentId}=z.strictObject(target).parse(fields);
        const row=(await deployments.listDeployments(actor,scope)).find(r=>
          r.deployment.deploymentId===deploymentId && r.deployment.deploymentVersion===fields.expectedVersion);
        if(!row) deny();
        return row.humans;
      }
      const a=z.strictObject({...target,humans:z.array(z.strictObject({
        id,name:id,canSend:z.boolean(),canPin:z.boolean()
      })).max(100)}).parse(fields);
      return (await deployments.updateParticipants(actor,scope,a.deploymentId,a.expectedVersion,a.humans)).deployment;
    }
    case "studio.leadership": {
      const a=z.strictObject({...target,patch:z.strictObject({
        leaderMode:z.enum(["user_leader","ai_leader","leaderless"]),
        leaderPreset:z.enum(["Coordinator","Advisor","Manager","Director","Custom"])
      })}).parse(fields);
      return (await deployments.updateLeadership(actor,scope,a.deploymentId,a.expectedVersion,a.patch)).deployment;
    }
    case "studio.consent": {
      if(scope.scopeType!=="personal") deny();
      const a=z.strictObject({...target,agentId:id,consented:z.boolean()}).parse(fields);
      return (await deployments.setAgentConsent(actor,scope,a.deploymentId,a.agentId,a.consented,a.expectedVersion)).deployment;
    }
    case "studio.revoke": {
      const a=z.strictObject(target).parse(fields);
      return (await deployments.revokeDeployment(actor,scope,a.deploymentId,a.expectedVersion)).deployment;
    }
    case "overview.get": empty.parse(fields); return host.getLiveOverview(actor,scope);
  }
  if(scope.scopeType!=="personal") deny();
  switch(name) {
    case "overview.save":
      return work.savePreferences(scope,z.strictObject({density:z.enum(["Compact","Comfortable"]).optional(),
        widgetOrder:z.array(id).max(40).optional(),hiddenWidgetIds:z.array(id).max(40).optional()}).parse(fields));
    case "skills.list": empty.parse(fields); return skills.listSkills(scope);
    case "skills.create": {
      const skill=z.strictObject({name:id,kind:z.enum(["Workflow","Instruction","Action"]),
        steps:z.array(z.strictObject({id,type:z.enum(["Retrieve","Analyze","Output"]),label:content})).min(1).max(20)}).parse(fields);
      return skills.createSkill(scope,{...skill,inputs:[],outputs:[]});
    }
    case "skills.publish": {
      const a=z.strictObject({skillId:id,expectedVersion}).parse(fields);
      return skills.publishSkill(scope,a.skillId,a.expectedVersion);
    }
    case "skills.export": {
      const a=z.strictObject({skillId:id,format}).parse(fields);
      return skills.exportSkill(scope,a.skillId,a.format);
    }
    case "skills.import": {
      const a=z.strictObject({content,format}).parse(fields);
      return skills.importSkill(scope,a.format,a.content);
    }
    case "skills.preview": {
      const {skillId}=z.strictObject({skillId:id,inputs:empty}).parse(fields);
      const result=await skills.runSkillGuarded(scope,{skillId,rootTaskId:randomUUID(),maxStepCost:0,actualStepCost:0,
        // Only effect-free preview steps are automatic. No external tool or approval is issued.
        authorized:actor.accountId===scope.ownerAccountId,approvalValid:true,checkStepPermission:step=>
          ["Retrieve","Analyze","Output"].includes(step.type) && !step.actionType ? "Automatic":"Disabled"});
      return {status:result.status,rootTaskId:result.rootTaskId,executedStepIds:result.executedStepIds};
    }
    case "knowledge.list":
    case "knowledge.search": {
      const docs=(await km.listSources(scope)).filter(s=>s.sourceId.startsWith("doc-") && s.syncStatus!=="revoked");
      if(name==="knowledge.list") { empty.parse(fields); return docs; }
      const {keywords}=z.strictObject({keywords:z.array(id).max(30)}).parse(fields);
      return km.searchKnowledge(scope,{keywords,hasSourceAccess:source=>docs.some(d=>d.sourceId===source)});
    }
    case "knowledge.verifyCitations": {
      const {citations}=z.strictObject({citations:z.array(z.strictObject({
        sourceId:id,citedRevision:id
      })).max(100)}).parse(fields);
      const docs=new Set((await km.listSources(scope)).filter(s=>s.sourceId.startsWith("doc-") &&
        s.syncStatus!=="revoked").map(s=>s.sourceId));
      const result=await km.verifyCitations(scope,citations,{hasSourceAccess:source=>docs.has(source)});
      return {...result,items:result.items.map(item=>({...item,quote:null}))};
    }
    case "knowledge.connect":
      return host.connectKnowledgeText(scope,z.strictObject({title:id,content,
        sourceType:z.enum(["markdown","txt","csv","user_authored"]),referenceMode:z.enum(["Live","Pinned"])}).parse(fields));
    case "knowledge.disconnect": {
      const a=z.strictObject({sourceId:id,revoke:z.boolean()}).parse(fields);
      if(!a.sourceId.startsWith("doc-")) deny();
      if(a.revoke) await km.revokeSourceAccess(scope,a.sourceId);
      else await km.disconnectSource(scope,a.sourceId);
      return null;
    }
    case "memory.list": {
      const {projectId}=z.strictObject({projectId:project.optional()}).parse(fields);
      if(projectId && !await browse(projectId)) deny();
      return {proposals:await km.listPendingProposals(scope),
        memories:await km.queryLongTermMemory(scope,{agentId:"agent-pm",projectId})};
    }
    case "memory.propose":
      return km.proposeDirectMemory(scope,z.strictObject({agentId:z.literal("agent-pm"),text:content}).parse(fields));
    case "memory.decide": {
      const a=z.strictObject({proposalId:id,decision:z.enum(["approve","reject"]),
        memoryScope:z.enum(["project_only","agent_common"]).optional(),projectId:project.optional()}).parse(fields);
      if(a.decision==="reject") return km.decideMemory(scope,a.proposalId,{decision:"reject"});
      if(!a.memoryScope || (a.memoryScope==="project_only" && (!a.projectId || !await browse(a.projectId)))) deny();
      return km.decideMemory(scope,a.proposalId,{decision:"approve",memoryScope:a.memoryScope,
        projectId:a.memoryScope==="project_only"?a.projectId:undefined});
    }
    case "memory.disable":
    case "memory.delete": {
      const {memoryId}=z.strictObject({memoryId:id}).parse(fields);
      if(name==="memory.delete") await km.deleteMemory(scope,memoryId);
      else await km.disableMemory(scope,memoryId);
      return null;
    }
    case "insights.get": empty.parse(fields); return host.getInsightsAndCoach(actor,scope);
    case "insights.consent": {
      const record=await work.setConsent(scope,z.strictObject({active:z.boolean()}).parse(fields).active);
      return {active:record.active,version:record.consentVersion};
    }
    case "coach.mode":
      await work.configureCoach(scope,z.strictObject({mode:z.enum(COACHING_MODES)}).parse(fields));
      return (await host.getInsightsAndCoach(actor,scope)).coachingPlan;
    case "coach.feedback": {
      const a=z.strictObject({suggestionId:id,decision:z.enum(["accept","edit","later","reject"])}).parse(fields);
      await work.recordCoachFeedback(scope,a.suggestionId,a.decision);
      return null;
    }
    case "coach.export":
      return host.exportCoachReport(actor,scope,z.strictObject({format:z.enum(["markdown","csv","pdf"])}).parse(fields).format);
    default: return deny();
  }
}
