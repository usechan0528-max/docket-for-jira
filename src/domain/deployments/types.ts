import type {
  LeaderMode,
  LeaderPermissionPreset,
  LibraryScope,
  ReportFormat,
  ReportTarget,
  TeamDefinitionMember,
  TeamGroupDefinition
} from "../library/types.js";

export type DeploymentStatus = "Active" | "Paused" | "Undeployed";

export interface DeploymentTargetFilters {
  readonly projectIds?: readonly string[];
  readonly issueTypes?: readonly string[];
  readonly components?: readonly string[];
  readonly labels?: readonly string[];
  readonly priorities?: readonly string[];
  readonly assignees?: readonly string[];
  readonly sprints?: readonly string[];
  readonly fixVersions?: readonly string[];
  readonly jql?: string;
}

export interface AgentDeploymentOverride {
  readonly instructionsOverride?: string;
  readonly extraSkills?: readonly string[];
  readonly disabledSkills?: readonly string[];
  readonly scheduleCron?: string | null;
  readonly reportTargetOverride?: ReportTarget;
  readonly reportFormatOverride?: ReportFormat;
}

export interface DeploymentOverrides {
  readonly projectIds?: readonly string[];
  readonly filters?: DeploymentTargetFilters;
  readonly agentOverrides?: Readonly<Record<string, AgentDeploymentOverride>>;
  readonly teamInstructionsOverride?: string;
}

export interface TeamDeployment {
  readonly deploymentId: string;
  readonly teamDefinitionId: string;
  readonly definitionVersion: number;
  readonly deploymentVersion: number;
  readonly scope: LibraryScope;
  readonly status: DeploymentStatus;
  readonly name: string;
  readonly leaderMode: LeaderMode;
  readonly leaderAgentId: string | null;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly members: readonly TeamDefinitionMember[];
  readonly groups: readonly TeamGroupDefinition[];
  readonly aiMemberCount: number;
  readonly connectedProjectIds: readonly string[];
  readonly filters: DeploymentTargetFilters;
  readonly agentOverrides: Readonly<Record<string, AgentDeploymentOverride>>;
  readonly teamInstructionsOverride?: string;
  /** True while the named AI leader is paused. The person leads and no other AI is promoted. */
  readonly leaderSuspended?: boolean;
  /** Who leads right now. Consumers route on this, never on leaderMode alone. */
  readonly effectiveLeader?: EffectiveLeader;
  /** Last change of leader or suspension. Approvals requested before it must be revalidated. */
  readonly leaderChangedAt?: string;
  readonly deployedAt: string;
  readonly updatedAt: string;
}

export type EffectiveLeader = "user" | "ai" | "none";

/** A suspended AI leader does not lead. A leaderless team has no leader and escalates conflicts to the person. */
export function effectiveLeader(leadership: { readonly leaderMode: LeaderMode; readonly leaderAgentId: string | null;
  readonly leaderSuspended?: boolean }): EffectiveLeader {
  if (leadership.leaderMode === "leaderless") return "none";
  return leadership.leaderMode === "ai_leader" && leadership.leaderAgentId && !leadership.leaderSuspended ? "ai" : "user";
}

export interface DeploymentHistoryEntry {
  readonly entryId: string;
  readonly deploymentId: string;
  readonly threadId: string;
  readonly projectId?: string;
  readonly summary: string;
  readonly recordedAt: string;
}

export interface UndeployHooks {
  readonly onStopSchedule?: (scheduleId: string) => void;
  readonly onStopRun?: (runId: string) => void;
}

export interface HistoryAccessChecker {
  readonly hasProjectAccess: (projectId: string) => boolean;
}

export class DeploymentDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "DeploymentDomainError";
    this.code = code;
  }
}
