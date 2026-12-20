import React from "react";
import { z } from "zod";
import { TrackCWorkspace } from "../studio/TrackCWorkspace";
import type { TrackCBridgeClient } from "../studio/trackCClient";
import { StatusNote, type Density } from "../components/Workspace";

type Props = {
  scope: "personal" | "shared";
  density: Density;
  onNavigate?: (route:string)=>void;
  page: "Studio" | "Skills" | "Knowledge" | "Coach" | "Overview";
};
type Operation = string;

export async function callStudio(name: Operation, input: Record<string, unknown> = {}) {
  const { invoke } = await import("@forge/bridge");
  const requestId = crypto.randomUUID();
  const raw = await invoke<unknown>("studio.call", { name, payload: { ...input, requestId } });
  const value = raw && typeof raw === "object" && "body" in raw ? raw.body : raw;
  // A refusal keeps only its code so a view can explain a known one. No server text is shown.
  const refused = z.object({ ok: z.literal(false), code: z.string().max(40) }).safeParse(value);
  if (refused.success) throw Object.assign(new Error("Studio request refused"), { code: refused.data.code });
  return z.object({ ok: z.literal(true), requestId: z.literal(requestId), data: z.unknown() }).parse(value).data;
}

const definition = z.looseObject({
  definitionId: z.string().min(1), name: z.string().min(1), kind: z.enum(["agent", "team"]),
  status: z.enum(["Draft", "Active", "Paused", "Archived"]), version: z.number().int().positive(),
  scope: z.looseObject({ scopeType: z.enum(["personal", "shared"]) })
});


export function readDefinitions(data: unknown, scope: Props["scope"]) {
  const { items } = z.object({ items: z.array(definition) }).parse(data);
  if (items.some(item => item.scope.scopeType !== scope)) throw new Error("Unexpected library scope");
  return items;
}

async function send<T>(name:string,input:Record<string,unknown>={}):Promise<T> {
  return await callStudio(name,input) as T;
}

export const studioClient:TrackCBridgeClient={
  async listDefinitions(scope) {
    return readDefinitions(await callStudio("studio.list"),scope) as unknown as Awaited<ReturnType<TrackCBridgeClient["listDefinitions"]>>;
  },
  saveDefinition:(_,d)=>send("studio.save",{name:d.name,kind:d.kind,goal:d.goal,
    ...(d.kind==="agent"?{instructions:d.instructions,skills:d.skills}:{}),
    ...(d.plan?{plan:d.plan}:{[d.kind==="team"?"templateId":"roleId"]:d.roleOrTemplateId}),idempotencyKey:crypto.randomUUID()}),
  publishDefinition:(_,definitionId,expectedVersion)=>send("studio.publish",{definitionId,expectedVersion,idempotencyKey:crypto.randomUUID()}),
  previewDefinition:(_,definitionId,prompt)=>send("studio.preview",{definitionId,prompt}),
  updateDefinition:(_,definitionId,expectedVersion,patch)=>send("studio.edit",{definitionId,expectedVersion,patch}),
  duplicateDefinition:(_,definitionId,name)=>send("studio.duplicate",{definitionId,name}),
  listDefinitionVersions:(_,definitionId)=>send("studio.versions",{definitionId}),
  restoreDefinition:(_,definitionId,expectedVersion,version)=>send("studio.restore",{definitionId,expectedVersion,version}),
  setTeamMembers:(_,definitionId,expectedVersion,change)=>send("studio.members",{definitionId,expectedVersion,...change}),
  removeDefinition:(_,definitionId,expectedVersion)=>send("studio.remove",{definitionId,expectedVersion}),
  getReportingSettings:()=>send("reports.settings.get"),
  saveReportingSettings:(expectedVersion,settings)=>send("reports.settings.save",{expectedVersion,settings}),
  snoozeReports:(expectedVersion,minutes,incidentId)=>send("reports.snooze",incidentId ? {expectedVersion,minutes,incidentId} : {expectedVersion,minutes}),
  previewReport:sample=>send("reports.settings.preview",sample),
  setTeamGroups:(_,definitionId,expectedVersion,groups)=>send("studio.groups",{definitionId,expectedVersion,groups}),
  exportDefinition:(_,definitionId)=>send("studio.export",{definitionId}),
  importDefinition:(_,content,name)=>send("studio.import",name ? {content,name} : {content}),
  setDeploymentProjects:(_,deploymentId,expectedVersion,projectIds)=>send("studio.projects",{deploymentId,expectedVersion,projectIds}),
  setLeaderSuspended:(_,deploymentId,expectedVersion,suspended)=>send("studio.leadership.suspend",{deploymentId,expectedVersion,suspended}),
  redeployTeam:(_,deploymentId,expectedVersion)=>send("studio.redeploy",{deploymentId,expectedVersion}),
  listParticipants:(_,deploymentId,expectedVersion)=>send("studio.participants.list",{deploymentId,expectedVersion}),
  updateParticipants:(_,deploymentId,expectedVersion,humans)=>send("studio.participants",{deploymentId,expectedVersion,humans}),
  getChannelRecoveryStatus:()=>send("studio.channels.status"),
  reconcileChannelDirectory:()=>send("studio.channels.reconcile"),
  verifyCitations:(_,citations)=>send("knowledge.verifyCitations",{citations}),
  listDeployments:()=>send("studio.deployments"),
  deployTeam:(_,input)=>send("studio.deploy",input),
  updateLeadership:(_,deploymentId,expectedVersion,patch)=>send("studio.leadership",{deploymentId,expectedVersion,patch}),
  setAgentConsent:(_,deploymentId,agentId,consented,expectedVersion)=>send("studio.consent",{deploymentId,agentId,consented,expectedVersion}),
  revokeDeployment:(_,deploymentId,expectedVersion)=>send("studio.revoke",{deploymentId,expectedVersion}),
  listSkills:()=>send("skills.list"),
  evidenceSources:()=>send("skills.evidenceSources"),
  reviewEvidence:selection=>send("skills.reviewEvidence",selection),
  runEvidence:(selection,confirmation)=>send("skills.runEvidence",{...selection,confirmation,
    provider:"claude",confirmTransfer:true}),
  previewDraft:(draft,inputs)=>send("skills.previewDraft",{draft,inputs}),
  saveSkill:input=>send("skills.create",input),
  publishSkill:(skillId,expectedVersion)=>send("skills.publish",{skillId,expectedVersion}),
  validateSkill:definition=>send("skills.validate",{definition}),
  runSkill:(skillId,inputs)=>send("skills.preview",{skillId,inputs}),
  exportSkill:(skillId,format)=>send("skills.export",{skillId,format}),
  importSkill:(format,content)=>send("skills.import",{format,content}),
  updateSkill:(skillId,expectedVersion,draft)=>send("skills.update",{skillId,expectedVersion,draft}),
  deleteSkill:(skillId,expectedVersion)=>send("skills.delete",{skillId,expectedVersion}),
  listSkillAgents:()=>send("skills.agents"),
  mountSkill:(skillRef,agentIds)=>send("skills.mount",{skillRef,agentIds}),
  shareSkill:input=>send("skills.share",input),
  listSharedSkills:projectId=>send("skills.shared",{projectId}),
  subscribeSkill:(shareId,version,projectId)=>send("skills.subscribe",{shareId,version,projectId}),
  cloneSharedSkill:(shareId,name,projectId)=>send("skills.clone",{shareId,name,projectId}),
  listSkillSubscriptions:()=>send("skills.subscriptions"),
  repinSkillSubscription:(subscriptionId,version)=>send("skills.repin",{subscriptionId,version}),
  unsubscribeSkill:subscriptionId=>send("skills.unsubscribe",{subscriptionId}),
  listCompletedTasks:()=>send("skills.completed"),
  extractSkill:taskId=>send("skills.extract",{taskId}),
  listSkillSuggestions:()=>send("skills.suggestions"),
  decideSkillSuggestion:(key,decision)=>send("skills.suggestion",{key,decision}),
  openKnowledge:(sourceId,chunkId,citedRevision)=>send("knowledge.open",{sourceId,chunkId,citedRevision}),
  editMemory:(memoryId,text,expectedVersion)=>send("memory.edit",{memoryId,text,expectedVersion}),
  listKnowledge:()=>send("knowledge.list"),
  connectKnowledge:(_,input)=>send("knowledge.connect",input),
  searchKnowledge:(_,keywords)=>send("knowledge.search",{keywords}),
  disconnectKnowledge:(_,sourceId,revoke)=>send("knowledge.disconnect",{sourceId,revoke}),
  listMemoryState:(projectId,agentId)=>send("memory.list",{projectId,agentId}),
    listMemoryAgents:()=>send("memory.agents",{}),
    enableMemory:memoryId=>send("memory.enable",{memoryId}),
  proposeMemory:(agentId,text)=>send("memory.propose",{agentId,text}),
  decideMemory:(proposalId,decision,memoryScope,projectId,expiresInDays)=>send("memory.decide",{proposalId,decision,memoryScope,projectId,expiresInDays}),
  searchMemory:(query,projectId,agentId)=>send("memory.search",{query,projectId,agentId}),
  listMemoryHistory:agentId=>send("memory.history",{agentId}),
  disableMemory:memoryId=>send("memory.disable",{memoryId}),
  deleteMemory:memoryId=>send("memory.delete",{memoryId}),
  getInsightsAndCoach:()=>send("insights.get"),
  setInsightsConsent:active=>send("insights.consent",{active}),
  setCoachingMode:mode=>send("coach.mode",{mode}),
  getCoachBrief:()=>send("coach.brief",{}),
  saveCoachSettings:settings=>send("coach.settings",{...settings}),
  recordCoachFeedback:(suggestionId,decision)=>send("coach.feedback",{suggestionId,decision}),
  exportCoachReport:format=>send("coach.export",{format}),
  getOverview:()=>send("overview.get"),
  saveOverviewPreferences:prefs=>send("overview.save",prefs)
};

export function StudioRoutes(props:Props) {
  if (props.scope==="shared" && props.page!=="Studio" && props.page!=="Overview")
    return <StatusNote title="Personal workspace feature">Open your personal workspace.</StatusNote>;
  return <TrackCWorkspace key={props.scope+props.page} {...props} client={studioClient}/>;
}
