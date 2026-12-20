import type { StoredDefinition, LeaderMode, LeaderPermissionPreset, AutonomyLevel } from "../../src/domain/library/types";
import type { TeamDeployment } from "../../src/domain/deployments/types";
import type { DefinitionVersionView } from "../../src/forge/studio-definition-journeys";
import type { ReportDecision, ReportingSettings } from "../../src/domain/reports";
import type { ReportingSettingsView } from "../../src/forge/studio-reporting";
import type { PlaygroundPreviewResult } from "../../src/domain/playground/types";
import type {
  StoredSkillDefinition, SkillExecutionResult, SkillValidationResult, SkillMountView, SkillShareRecord,
  SharedSkillOffer, SkillSubscriptionView, SkillSuggestionView
} from "../../src/domain/skills/types";
import type { StoredKnowledgeSource, RetrieveChunksResult } from "../../src/domain/knowledge/types";
import type { LongTermMemoryEntry, MemoryAgent, MemoryProposal } from "../../src/domain/memory/types";
import type { InsightsResult } from "../../src/domain/insights/index";
import type { CoachingGoal, CoachingMode, CoachingPlanResult, CoachingFeedbackDecision, CoachExportFormat } from "../../src/domain/coach/index";
import type { OverviewViewModel, WorkspacePreferences } from "../../src/domain/overview/index";

export type EvidenceSource=Pick<StoredKnowledgeSource,"sourceId"|"title"|"revision">;
export type EvidenceSelection={skillId:string;version:number;sourceId:string;revision:string;inputs:Record<string,string>;maxCents?:1|2};
export type EvidenceReview={markdown:string;steps:string[];confirmation:string};
export type EvidenceAnswer={conclusion:string;uncertainty:string;nextAction:string}|{held:"budget"};

/**
 * Typed client contract connecting all 5 Track C live views to Track C's persistent Forge host
 * (src/forge/track-c-host.ts) or a mock/in-memory bridge during local testing.
 */
export type SkillDraft={
  name:string; kind:"Instruction"|"Action"|"Workflow"; origin?:string; source?:string;
  steps:readonly {id:string;type:string;label:string}[]
};
export type SkillPreview=SkillExecutionResult & {expectedOutput?:string;requiredPermissions?:readonly string[]};
export interface TrackCBridgeClient {
  // Studio & Deployments
  listDefinitions(scope: "personal" | "shared"): Promise<readonly StoredDefinition[]>;
  saveDefinition(
    scope: "personal" | "shared",
    input: { kind: "agent" | "team"; name: string; roleOrTemplateId: string; goal: string; instructions?: string; skills?:readonly string[]; plan?:import("../../src/domain/library/types").TeamPlan }
  ): Promise<StoredDefinition>;
  publishDefinition(
    scope: "personal" | "shared",
    definitionId: string,
    expectedVersion: number
  ): Promise<StoredDefinition>;
  listDeployments(scope: "personal" | "shared"): Promise<readonly TeamDeployment[]>;
  updateDefinition?(scope: "personal" | "shared", definitionId: string, expectedVersion: number,
    patch: Readonly<Record<string, string | readonly string[] | import("../../src/domain/library/types").TeamPlan>>): Promise<StoredDefinition>;
  duplicateDefinition?(scope: "personal" | "shared", definitionId: string, name: string): Promise<StoredDefinition>;
  listDefinitionVersions?(scope: "personal" | "shared", definitionId: string): Promise<{ readonly versions: readonly DefinitionVersionView[] }>;
  restoreDefinition?(scope: "personal" | "shared", definitionId: string, expectedVersion: number, version: number): Promise<StoredDefinition>;
  setTeamMembers?(scope: "personal" | "shared", definitionId: string, expectedVersion: number,
    change: { readonly add?: readonly string[]; readonly remove?: readonly string[] }): Promise<StoredDefinition>;
  removeDefinition?(scope: "personal" | "shared", definitionId: string, expectedVersion: number): Promise<null>;
  // Reporting settings (P08), personal workspace only
  getReportingSettings?(): Promise<ReportingSettingsView>;
  saveReportingSettings?(expectedVersion: number, settings: ReportingSettings): Promise<ReportingSettingsView>;
  snoozeReports?(expectedVersion: number, minutes: number, incidentId?: string): Promise<ReportingSettingsView>;
  previewReport?(sample: { eventType: string; severity: string; issueKey?: string; leaderAvailable: boolean; hasChannel: boolean;
    localMinute: number }): Promise<ReportDecision>;
  /** Replaces a team's single-level groups. Each group lists the members it holds. */
  setTeamGroups?(scope: "personal" | "shared", definitionId: string, expectedVersion: number,
    groups: readonly { readonly name: string; readonly roleDescription?: string; readonly members: readonly string[] }[]): Promise<StoredDefinition>;
  exportDefinition?(scope: "personal" | "shared", definitionId: string): Promise<{ readonly fileName: string; readonly content: string }>;
  importDefinition?(scope: "personal" | "shared", content: string, name?: string): Promise<StoredDefinition>;
  setDeploymentProjects?(scope: "personal" | "shared", deploymentId: string, expectedVersion: number,
    projectIds: readonly string[]): Promise<TeamDeployment>;
  setLeaderSuspended?(scope: "personal" | "shared", deploymentId: string, expectedVersion: number, suspended: boolean): Promise<TeamDeployment>;
  redeployTeam?(scope: "personal" | "shared", deploymentId: string, expectedVersion: number): Promise<TeamDeployment>;
  deployTeam(
    scope: "personal" | "shared",
    input: { teamDefinitionId: string; projectIds: readonly string[] }
  ): Promise<TeamDeployment>;
  updateLeadership(
    scope: "personal" | "shared",
    deploymentId: string,
    expectedVersion: number,
    patch: { leaderMode: LeaderMode; leaderPreset: LeaderPermissionPreset; leaderAgentId?: string; autonomyLevel?: AutonomyLevel }
  ): Promise<TeamDeployment>;
  setAgentConsent(
    scope: "personal" | "shared",
    deploymentId: string,
    agentId: string,
    consented: boolean,
    expectedVersion: number
  ): Promise<TeamDeployment>;
  revokeDeployment(
    scope: "personal" | "shared",
    deploymentId: string,
    expectedVersion: number
  ): Promise<TeamDeployment>;
  listParticipants?(scope:"shared",deploymentId:string,expectedVersion:number):Promise<
    readonly { id:string; name:string; canSend:boolean; canPin:boolean }[]>;
  verifyCitations?(scope:"personal",citations:readonly {sourceId:string;citedRevision:string}[]):Promise<{
    items:readonly {sourceId:string;citedRevision:string;status:"valid"|"stale"|"denied"|"revoked"}[]
  }>;
  updateParticipants?(
    scope: "personal" | "shared",
    deploymentId: string,
    expectedVersion: number,
    humans: readonly { id: string; name: string; canSend: boolean; canPin: boolean }[]
  ): Promise<TeamDeployment>;
  getChannelRecoveryStatus?(
    scope: "personal" | "shared"
  ): Promise<{
    readonly inSync: boolean;
    readonly stateVersion: number;
    readonly expectedChannelDirectoryVersion: number;
    readonly actualChannelDirectoryVersion: number;
    readonly revocationEpoch: number;
    readonly recoveryAction: "none" | "republish_authoritative_channels";
  }>;
  reconcileChannelDirectory?(
    scope: "personal" | "shared"
  ): Promise<{
    readonly inSync: boolean;
    readonly expectedChannelDirectoryVersion: number;
    readonly actualChannelDirectoryVersion: number;
  }>;
  previewDefinition(
    scope: "personal" | "shared",
    definitionId: string,
    prompt: string
  ): Promise<PlaygroundPreviewResult>;

  // Skills
  evidenceSources?():Promise<EvidenceSource[]>;
  reviewEvidence?(selection:EvidenceSelection):Promise<EvidenceReview>;
  runEvidence?(selection:EvidenceSelection,confirmation:string):Promise<EvidenceAnswer>;
  listSkills(): Promise<readonly StoredSkillDefinition[]>;
  saveSkill(input: SkillDraft): Promise<StoredSkillDefinition>;
  previewDraft?(draft:SkillDraft,inputs:Record<string,string>):Promise<SkillPreview>;
  publishSkill(skillId: string, expectedVersion: number): Promise<StoredSkillDefinition>;
  validateSkill(definition: Record<string, unknown>): Promise<SkillValidationResult>;
  runSkill(skillId: string, inputs: Record<string, unknown>): Promise<SkillPreview>;
  exportSkill(skillId: string, format: "json" | "markdown"): Promise<string>;
  importSkill(format: "json" | "markdown", content: string): Promise<StoredSkillDefinition>;
  // Skill journeys (P09). Each is offered in the UI only when the host provides it.
  updateSkill?(skillId: string, expectedVersion: number, draft: SkillDraft): Promise<StoredSkillDefinition>;
  deleteSkill?(skillId: string, expectedVersion: number): Promise<void>;
  listSkillAgents?(): Promise<{ readonly agents: readonly SkillMountView[] }>;
  mountSkill?(skillRef: string, agentIds: readonly string[]): Promise<{ readonly agents: readonly SkillMountView[] }>;
  shareSkill?(input: {
    skillId: string; visibility: "private" | "specific_users" | "project";
    accountIds?: readonly string[]; projectIds?: readonly string[]; permissions: readonly ("use" | "clone")[];
  }): Promise<SkillShareRecord>;
  listSharedSkills?(projectId?: string): Promise<{ readonly items: readonly SharedSkillOffer[] }>;
  subscribeSkill?(shareId: string, version: number, projectId?: string): Promise<unknown>;
  cloneSharedSkill?(shareId: string, name: string, projectId?: string): Promise<StoredSkillDefinition>;
  listSkillSubscriptions?(): Promise<{ readonly items: readonly SkillSubscriptionView[] }>;
  repinSkillSubscription?(subscriptionId: string, version: number): Promise<unknown>;
  unsubscribeSkill?(subscriptionId: string): Promise<void>;
  listCompletedTasks?(): Promise<{ readonly items: readonly { taskId: string; title: string }[] }>;
  extractSkill?(taskId: string): Promise<StoredSkillDefinition>;
  listSkillSuggestions?(): Promise<{ readonly items: readonly SkillSuggestionView[] }>;
  decideSkillSuggestion?(key: string, decision: "accept" | "dismiss"): Promise<StoredSkillDefinition | null>;

  // Knowledge & Memory
  listKnowledge(scope: "personal" | "shared"): Promise<readonly StoredKnowledgeSource[]>;
  connectKnowledge(
    scope: "personal" | "shared",
    input: {sourceType:string;referenceMode:"Live"|"Pinned"} & ({title:string;content:string}|{reference:string})
  ): Promise<StoredKnowledgeSource>;
  searchKnowledge(scope: "personal" | "shared", keywords: readonly string[]): Promise<RetrieveChunksResult>;
  disconnectKnowledge(scope: "personal" | "shared", sourceId: string, revoke: boolean): Promise<void>;
  listMemoryAgents?(): Promise<{ readonly agents: readonly MemoryAgent[] }>;
  enableMemory?(memoryId: string): Promise<LongTermMemoryEntry>;
  listMemoryState(projectId?:string, agentId?:string): Promise<{
    readonly proposals: readonly MemoryProposal[];
    readonly memories: readonly LongTermMemoryEntry[];
    readonly disabled?: readonly LongTermMemoryEntry[];
  }>;
  proposeMemory(agentId: string, text: string): Promise<MemoryProposal>;
  decideMemory(
    proposalId: string,
    decision: "approve" | "reject",
    memoryScope?: "project_only" | "agent_common",
    projectId?: string,
    expiresInDays?: number
  ): Promise<LongTermMemoryEntry | null>;
  searchMemory?(query: string, projectId?: string, agentId?: string): Promise<{ readonly memories: readonly LongTermMemoryEntry[] }>;
  listMemoryHistory?(agentId?: string): Promise<{ readonly entries: readonly LongTermMemoryEntry[] }>;
  openKnowledge?(sourceId:string,chunkId:string,citedRevision:string):Promise<RetrieveChunksResult["chunks"][number]>;
  editMemory?(memoryId:string,text:string,expectedVersion:number):Promise<LongTermMemoryEntry>;
  disableMemory(memoryId: string): Promise<void>;
  deleteMemory(memoryId: string): Promise<void>;

  // Work Insights & Work Coach
  getInsightsAndCoach(): Promise<{
    readonly brief?: import("../coach/CoachBrief").CoachBriefData;
    readonly consentActive: boolean;
    readonly insights: InsightsResult;
    readonly coachingPlan: CoachingPlanResult;
    readonly evidenceSummary?: {waiting:number;approvals:number;risks:number} | null;
    readonly goals: readonly CoachingGoal[];
  }>;
  setInsightsConsent(active: boolean): Promise<{ readonly active: boolean; readonly version: number }>;
  setCoachingMode(mode: CoachingMode): Promise<CoachingPlanResult>;
  getCoachBrief?(): Promise<import("../coach/CoachBrief").CoachBriefData>;
  saveCoachSettings?(settings: import("../coach/CoachBrief").CoachSettingsInput): Promise<{ readonly mode: CoachingMode;
    readonly customWeeklyCap: number | null; readonly quietHoursUtc: { readonly startHour: number; readonly endHour: number } | null }>;
  recordCoachFeedback(suggestionId: string, decision: CoachingFeedbackDecision):
    Promise<void | null | { readonly memoryProposal?: MemoryProposal }>;
  exportCoachReport(format: CoachExportFormat): Promise<string>;

  // Overview
  getOverview(scope: "personal" | "shared"): Promise<OverviewViewModel>;
  saveOverviewPreferences(prefs: Partial<WorkspacePreferences>): Promise<WorkspacePreferences>;
}
