import {buildDraft,previewInputs,renderDraft} from "./studio-skill-preview";
import {skillJourney} from "./studio-skill-journeys";
import {definitionJourney} from "./studio-definition-journeys";
import {connectSource,readableDocuments,type ReadReference} from "./studio-references";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { COACHING_MODES } from "../domain/coach";
import type { LibraryScope } from "../domain/library";
import type { MemoryAgent } from "../domain/memory/types";
import type { StudioDeploymentActor } from "./studio-deployments";
import type { TrackCPersistentHost } from "./track-c-host";
import type { StudioReportingStore } from "./studio-reporting";
import type { StudioReportRuntime } from "./studio-report-runtime";

const id=z.string().trim().min(1).max(255);
const project=z.string().regex(/^[1-9]\d{0,254}$/);
const expectedVersion=z.number().int().positive();
const target={deploymentId:id,expectedVersion};
const format=z.enum(["markdown","json"]);
const content=z.string().trim().min(1).max(40000);
const empty=z.strictObject({});
function deny():never { throw Error("NOT_AVAILABLE"); }

const DEFAULT_MEMORY_AGENT="agent-pm";
/** Built-in agents plus the caller's own agent definitions. Memory is never kept for anyone else's agent. */
async function memoryAgents(host:TrackCPersistentHost,scope:LibraryScope):Promise<MemoryAgent[]> {
  return [{agentId:DEFAULT_MEMORY_AGENT,name:"PM agent"},{agentId:"default-work-coach",name:"Work Coach"},
    ...(await host.listDefinitions(scope)).filter(d=>d.kind==="agent").map(d=>({agentId:d.definitionId,name:d.name}))];
}

export interface LivePorts {
  /** Approvals still waiting on this team. A leader change marks them for revalidation; it never inherits them. */
  readonly pendingApprovals?:(deploymentId:string)=>Promise<readonly string[]>;
  /** The caller's saved reporting settings (P08). Without it the reports.* operations are unavailable. */
  readonly reporting?:StudioReportingStore;
  /** The caller's own delivered reports and acknowledgement (P08). Never another person's queue. */
  readonly reportDelivery?:Pick<StudioReportRuntime,"inbox"|"acknowledge"|"settingsChanged"> & Partial<Pick<StudioReportRuntime,"digest">>;
}

export async function liveOperation(host:TrackCPersistentHost,scope:LibraryScope,actor:StudioDeploymentActor,
  name:string,fields:Record<string,unknown>,browse:(id:string)=>Promise<boolean>,readReference?:ReadReference,ports:LivePorts={}) {
  const {deployments,skills,knowledgeMemory:km,workspaceData:work}=host;
  const coachData=()=>host.getInsightsAndCoach(actor,scope);
  const definition=await definitionJourney(host,scope,actor,name,fields,browse);
  if(definition!==undefined) return definition;
  switch(name) {
    case "studio.requests.search": {
      if(scope.scopeType!=="personal") deny();
      const a=z.strictObject({deploymentId:id,query:z.string().trim().max(255)}).parse(fields);
      return host.searchTeamRequests(actor,a.deploymentId,a.query);
    }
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
        leaderPreset:z.enum(["Coordinator","Advisor","Manager","Director","Custom"]),
        // Only meaningful for an AI leader. The store checks it is a current AI member.
        leaderAgentId:id.optional()
      })}).parse(fields);
      const pendingApprovalIds=[...await ports.pendingApprovals?.(a.deploymentId) ?? []];
      return (await deployments.updateLeadership(actor,scope,a.deploymentId,a.expectedVersion,{...a.patch,pendingApprovalIds})).deployment;
    }
    case "studio.leadership.suspend": {
      const a=z.strictObject({...target,suspended:z.boolean()}).parse(fields);
      const pendingApprovalIds=[...await ports.pendingApprovals?.(a.deploymentId) ?? []];
      return (await deployments.setLeaderSuspended(actor,scope,a.deploymentId,a.expectedVersion,a.suspended,pendingApprovalIds)).deployment;
    }
    case "studio.projects": {
      if(scope.scopeType!=="personal") deny();
      const a=z.strictObject({...target,projectIds:z.array(project).max(30)}).parse(fields);
      // Every project is checked again, including the ones already linked.
      for(const p of new Set(a.projectIds)) if(!await browse(p)) deny();
      return (await deployments.updateProjects(actor,scope,a.deploymentId,a.expectedVersion,a.projectIds)).deployment;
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
  const journey=await skillJourney(host,scope,actor,name,fields,browse);
  if(journey!==undefined) return journey;
  switch(name) {
    case "overview.save":
      return work.savePreferences(scope,z.strictObject({density:z.enum(["Compact","Comfortable"]).optional(),
        widgetOrder:z.array(id).max(40).optional(),hiddenWidgetIds:z.array(id).max(40).optional()}).parse(fields));
    case "skills.list": empty.parse(fields); return skills.listSkills(scope);
    case "skills.create": {
      return skills.createSkill(scope,buildDraft(fields));
    }
    case "skills.previewDraft": {
      const a=z.strictObject({draft:z.unknown(),inputs:previewInputs}).parse(fields);
      return renderDraft({...buildDraft(a.draft),skillId:"preview"},a.inputs);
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
      const {skillId,inputs}=z.strictObject({skillId:id,inputs:previewInputs}).parse(fields);
      const skill=(await skills.listSkills(scope)).find(s=>s.skillId===skillId);
      if(!skill || actor.accountId!==scope.ownerAccountId) deny();
      if(skill.status==="Draft") return renderDraft(skill,inputs);
      const result=await skills.runSkillGuarded(scope,{skillId,inputs,rootTaskId:randomUUID(),maxStepCost:0,actualStepCost:0,
        // Only effect-free preview steps are automatic. No external tool or approval is issued.
        authorized:actor.accountId===scope.ownerAccountId,approvalValid:true,checkStepPermission:step=>
          ["Retrieve","Analyze","Output"].includes(step.type) && !step.actionType ? "Automatic":"Disabled"});
      return {...(result.status==="completed" ? renderDraft(skill,inputs):{}),
        status:result.status,rootTaskId:result.rootTaskId,executedStepIds:result.executedStepIds};
    }
    case "knowledge.list":
    case "knowledge.open":
    case "knowledge.search": {
      const {listed,citable:docs}=await readableDocuments(host,scope,readReference);
      if(name==="knowledge.open"){
        const a=z.strictObject({sourceId:id,chunkId:z.string().max(512),citedRevision:id}).parse(fields);
        if(!docs.some(d=>d.sourceId===a.sourceId&&d.revision===a.citedRevision)) deny();
        const {chunks}=await km.searchKnowledge(scope,{hasSourceAccess:source=>source===a.sourceId});
        return chunks.find(c=>c.chunkId===a.chunkId && c.revision===a.citedRevision) ?? deny();
      }
      if(name==="knowledge.list") { empty.parse(fields); return listed; }
      const {keywords}=z.strictObject({keywords:z.array(id).max(30)}).parse(fields);
      return km.searchKnowledge(scope,{keywords,hasSourceAccess:source=>docs.some(d=>d.sourceId===source)});
    }
    case "knowledge.verifyCitations": {
      const {citations}=z.strictObject({citations:z.array(z.strictObject({
        sourceId:id,citedRevision:id
      })).max(100)}).parse(fields);
      const docs=new Set((await readableDocuments(host,scope,readReference)).citable.map(s=>s.sourceId));
      const result=await km.verifyCitations(scope,citations,{hasSourceAccess:source=>docs.has(source)});
      return {...result,items:result.items.map(item=>({...item,quote:null}))};
    }
    case "knowledge.connect":
      return connectSource(host,scope,fields,readReference);
    case "knowledge.disconnect": {
      const a=z.strictObject({sourceId:id,revoke:z.boolean()}).parse(fields);
      // Exact match only. A prefix must never revoke a whole family of references.
      if(!a.sourceId.startsWith("doc-") || !(await km.listSources(scope)).some(s=>s.sourceId===a.sourceId)) deny();
      if(a.revoke) await km.revokeSourceAccess(scope,a.sourceId);
      else await km.disconnectSource(scope,a.sourceId);
      return null;
    }
    case "memory.agents": empty.parse(fields); return {agents:await memoryAgents(host,scope)};
    case "memory.list": {
      const a=z.strictObject({projectId:project.optional(),agentId:id.optional()}).parse(fields);
      const agentId=a.agentId ?? DEFAULT_MEMORY_AGENT, projectId=a.projectId;
      if(!(await memoryAgents(host,scope)).some(agent=>agent.agentId===agentId)) deny();
      // Project memory is only listed or applied while the caller can still open that project.
      if(projectId && !await browse(projectId)) deny();
      return {agentId,proposals:await km.listPendingProposals(scope),
        disabled:await km.disabledMemoryMetadata(scope,agentId,projectId),
        memories:await km.queryLongTermMemory(scope,{agentId,projectId})};
    }
    case "memory.propose": {
      const a=z.strictObject({agentId:id,text:content}).parse(fields);
      if(!(await memoryAgents(host,scope)).some(agent=>agent.agentId===a.agentId)) deny();
      return km.proposeDirectMemory(scope,a);
    }
    case "memory.decide": {
      const a=z.strictObject({proposalId:id,decision:z.enum(["approve","reject"]),
        memoryScope:z.enum(["project_only","agent_common"]).optional(),projectId:project.optional(),
        // Optional lifetime. After it the memory stops applying and its text is removed.
        expiresInDays:z.number().int().min(1).max(365).optional()}).parse(fields);
      if(a.decision==="reject") return km.decideMemory(scope,a.proposalId,{decision:"reject"});
      // An approval that does not name a scope is kept to one project. Agent-common is always an explicit choice.
      const memoryScope=a.memoryScope ?? "project_only";
      if(memoryScope==="project_only" && (!a.projectId || !await browse(a.projectId))) deny();
      return km.decideMemory(scope,a.proposalId,{decision:"approve",memoryScope,
        projectId:memoryScope==="project_only"?a.projectId:undefined,
        expiresAtMs:a.expiresInDays ? host.now()+a.expiresInDays*86_400_000 : null});
    }
    case "memory.search": {
      const a=z.strictObject({query:z.string().trim().min(1).max(200),projectId:project.optional(),agentId:id.optional()}).parse(fields);
      const agentId=a.agentId ?? DEFAULT_MEMORY_AGENT;
      if(!(await memoryAgents(host,scope)).some(agent=>agent.agentId===agentId)) deny();
      // Same rule as a run: project memory is searched only for a project the caller can open now.
      if(a.projectId && !await browse(a.projectId)) deny();
      return {agentId,memories:await km.searchLongTermMemory(scope,{agentId,projectId:a.projectId,query:a.query})};
    }
    case "memory.history": {
      const a=z.strictObject({agentId:id.optional()}).parse(fields);
      const agentId=a.agentId ?? DEFAULT_MEMORY_AGENT;
      if(!(await memoryAgents(host,scope)).some(agent=>agent.agentId===agentId)) deny();
      const entries=[];
      const open=new Map<string,boolean>();
      for(const entry of await km.listMemoryHistory(scope,agentId)) {
        if(entry.projectId) {
          if(!open.has(entry.projectId)) open.set(entry.projectId,await browse(entry.projectId));
          // Memory of a project the caller can no longer open is not listed at all.
          if(!open.get(entry.projectId)) continue;
        }
        entries.push(entry);
      }
      return {agentId,entries};
    }
    case "memory.enable": {
      const {memoryId}=z.strictObject({memoryId:id}).parse(fields);
      const entry=await km.getMemoryAuditRecord(scope,memoryId);
      if(entry.projectId && !await browse(entry.projectId)) deny();
      return km.enableMemory(scope,memoryId);
    }
    case "memory.edit": {
      const a=z.strictObject({memoryId:id,text:content,expectedVersion}).parse(fields);
      const entry=await km.getMemoryAuditRecord(scope,a.memoryId);
      if(entry.projectId && !await browse(entry.projectId)) deny();
      return km.editMemory(scope,a.memoryId,a.expectedVersion,a.text);
    }
    case "memory.disable":
    case "memory.delete": {
      const {memoryId}=z.strictObject({memoryId:id}).parse(fields);
      if(name==="memory.delete") await km.deleteMemory(scope,memoryId);
      else await km.disableMemory(scope,memoryId);
      return null;
    }
    case "reports.settings.get":
    case "reports.settings.save":
    case "reports.settings.preview":
    case "reports.snooze": {
      const reporting=ports.reporting ?? deny();
      if(actor.accountId!==scope.ownerAccountId) deny();
      if(name==="reports.settings.get") { empty.parse(fields); return reporting.get(scope); }
      if(name==="reports.settings.preview") return reporting.preview(scope,fields);
      const owner={installationId:scope.installationId,accountId:actor.accountId};
      // Waiting reports are decided again under the new settings (a shorter snooze or quiet window applies).
      const changed=async<T>(saved:T)=>{ await ports.reportDelivery?.settingsChanged(owner).catch(()=>undefined); return saved; };
      if(name==="reports.snooze") {
        const a=z.strictObject({expectedVersion:z.number().int().nonnegative(),minutes:z.number().int().min(0).max(10080),
          incidentId:id.optional()}).parse(fields);
        return changed(await reporting.snooze(scope,a.expectedVersion,a.minutes,a.incidentId));
      }
      const a=z.strictObject({expectedVersion:z.number().int().nonnegative(),settings:z.unknown()}).parse(fields);
      return changed(await reporting.save(scope,a.expectedVersion,a.settings));
    }
    case "reports.digest": {
      if(scope.scopeType!=="personal" || actor.accountId!==scope.ownerAccountId || !ports.reportDelivery?.digest) return deny();
      const change=Object.keys(fields).length ? z.strictObject({
        cadence:z.enum(["off","daily","weekly"]),expectedVersion:z.number().int().nonnegative()
      }).parse(fields) : undefined;
      return ports.reportDelivery.digest({installationId:scope.installationId,accountId:actor.accountId},change);
    }
    case "reports.inbox":
    case "reports.acknowledge": {
      const delivery=ports.reportDelivery ?? deny();
      if(scope.scopeType!=="personal" || actor.accountId!==scope.ownerAccountId) deny();
      const owner={installationId:scope.installationId,accountId:actor.accountId};
      if(name==="reports.inbox") {
        empty.parse(fields);
        return (await delivery.inbox(owner)).slice(0,50).map(e=>({incidentId:e.incidentId,version:e.version,eventType:e.eventType,
          severity:e.severity,destination:e.destination,reason:e.reason,fallback:e.fallback,summary:e.summary,at:e.at,
          acknowledged:e.acknowledged,taskId:e.taskId,rootTaskId:e.rootTaskId}));
      }
      const {incidentId,expectedVersion}=z.strictObject({incidentId:id,expectedVersion:z.number().int().nonnegative()}).parse(fields);
      await delivery.acknowledge(owner,incidentId,expectedVersion);
      return {acknowledged:true};
    }
    case "insights.get": empty.parse(fields); return coachData();
    case "insights.consent": {
      const record=await work.setConsent(scope,z.strictObject({active:z.boolean()}).parse(fields).active);
      if(!record.active) {
        // Withdrawal removes what the coach kept and what it was still waiting to propose.
        await work.clearCoachData(scope);
        await km.withdrawPendingProposals(scope,"coach:");
      }
      return {active:record.active,version:record.consentVersion};
    }
    case "coach.settings": {
      if(!(await work.getConsent(scope)).active) deny();
      const hour=z.number().int().min(0).max(23);
      const a=z.strictObject({mode:z.enum(COACHING_MODES).optional(),customWeeklyCap:z.number().int().min(0).max(14).nullable().optional(),
        quietHoursUtc:z.strictObject({startHour:hour,endHour:hour}).nullable().optional(),
        goals:z.array(z.strictObject({goalId:id,title:z.string().trim().min(1).max(200),baselineValue:z.number().finite(),
          targetValue:z.number().finite(),checkInDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)})).max(10).optional()
      }).refine(v=>Object.values(v).some(x=>x!==undefined)).parse(fields);
      const saved=await work.configureCoach(scope,a);
      return {mode:saved.mode,customWeeklyCap:saved.customWeeklyCap,quietHoursUtc:saved.quietHoursUtc,goals:saved.goals};
    }
    case "coach.brief": {
      empty.parse(fields);
      // Without consent nothing is read or computed.
      if(!(await work.getConsent(scope)).active) return {status:"consent_required"};
      const data=await coachData();
      return data.brief ?? {status:"consent_required"};
    }
    case "coach.mode":
      // Coach settings are only stored while Work Insights consent is active.
      if(!(await work.getConsent(scope)).active) deny();
      await work.configureCoach(scope,z.strictObject({mode:z.enum(COACHING_MODES)}).parse(fields));
      return (await coachData()).coachingPlan;
    case "coach.feedback": {
      const a=z.strictObject({suggestionId:id,decision:z.enum(["accept","edit","later","reject"])}).parse(fields);
      // Read the suggestion from the current plan. Client text never reaches memory.
      const accepted=a.decision==="accept"
        ? (await coachData().catch(()=>null))?.coachingPlan.suggestions
            .find(s=>s.suggestionId===a.suggestionId)
        : undefined;
      await work.recordCoachFeedback(scope,a.suggestionId,a.decision);
      if(!accepted) return null;
      // Accepting advice changes nothing by itself. It only queues a proposal the owner must approve.
      const memoryProposal=await km.proposeAgentMemory(scope,{agentId:accepted.agentId,
        patternKey:"coach:"+accepted.suggestionId.replace(/-\d+$/,""),text:accepted.proposedAction});
      return memoryProposal ? {memoryProposal}:null;
    }
    case "coach.export":
      return host.exportCoachReport(actor,scope,z.strictObject({format:z.enum(["markdown","csv","pdf"])}).parse(fields).format);
    default: return deny();
  }
}
