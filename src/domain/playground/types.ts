import type {
  AgentDefinition,
  AutonomyLevel,
  DefinitionVersionDiff,
  LeaderMode,
  LeaderPermissionPreset,
  LibraryScope,
  ModelTier,
  PermissionPreset,
  ReportFormat,
  ReportTarget,
  RoleId,
  StoredDefinition,
  TeamDefinition
} from "../library/types.js";
import type { ActionPolicyLevel, TeamActionType } from "../routing/types.js";

export const AGENT_CREATION_TARGET_MS = 30_000;
export const TEAM_CREATION_TARGET_MS = 60_000;

export type BuilderMode = "Quick" | "Advanced";

export interface MemoryDraftConfig {
  readonly scope: "project_only" | "agent_common";
  readonly allowSuggestions: boolean;
}

export interface AgentBuilderDraft {
  readonly kind: "agent";
  readonly scope: LibraryScope;
  readonly roleId: RoleId;
  readonly name: string;
  readonly goal: string;
  readonly instructions: string;
  readonly modelTier: ModelTier;
  readonly skills: readonly string[];
  readonly permissionPreset: PermissionPreset;
  readonly autonomyLevel: AutonomyLevel;
  readonly reportTarget: ReportTarget;
  readonly reportFormat: ReportFormat;
  readonly knowledgeSourceIds: readonly string[];
  readonly memoryPolicy: MemoryDraftConfig;
}

export interface TeamBuilderDraft {
  readonly kind: "team";
  readonly scope: LibraryScope;
  readonly templateId: string | null;
  readonly name: string;
  readonly purpose: string;
  readonly leaderMode: LeaderMode;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly connectedProjectIds: readonly string[];
  readonly memberRoleIds: readonly RoleId[];
}

export type BuilderDraft = AgentBuilderDraft | TeamBuilderDraft;

export interface BuilderTimingMetrics {
  readonly startedAtMs: number;
  readonly savedAtMs: number;
  readonly elapsedMs: number;
  readonly targetMs: number;
  readonly withinTarget: boolean;
}

export interface PlaygroundEvidenceSource {
  readonly sourceId: string;
  readonly title: string;
  readonly accessible: boolean;
}

export interface PlaygroundSampleInput {
  readonly prompt: string;
  readonly issueKey?: string;
  readonly requestedActions?: readonly TeamActionType[];
  readonly evidenceSources?: readonly PlaygroundEvidenceSource[];
  readonly estimatedCostCents?: number;
}

export interface PlaygroundBudgetPort {
  reserve(estimatedCents: number):
    | { readonly ok: true; readonly reservationId: string; readonly reservedCents: number }
    | { readonly ok: false; readonly code: "BUDGET_HELD" };
  settle(
    reservationId: string,
    actualCents: number,
    reservedCents: number
  ): { readonly reservationId: string; readonly actualCents: number };
}

export interface PlaygroundModelPort {
  runPreview(input: {
    readonly prompt: string;
    readonly definitionName: string;
    readonly accessibleSourceIds: readonly string[];
  }): Promise<{
    readonly text: string;
    readonly actualCostCents: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
  }>;
}

export interface PlaygroundPreviewOptions {
  readonly previousVersion?: StoredDefinition;
  readonly useRealModel?: boolean;
  readonly budgetPort?: PlaygroundBudgetPort;
  readonly modelPort?: PlaygroundModelPort;
  readonly policyResolver?: (action: TeamActionType) => ActionPolicyLevel;
  /** Optional test guard asserting zero live side-effect invocations. */
  readonly liveGuard?: {
    readonly onOperationalWrite?: () => void;
    readonly onRealDelegation?: () => void;
    readonly onNotification?: () => void;
    readonly onLongTermMemorySave?: () => void;
  };
}

export interface PlaygroundPreviewResult {
  readonly sandboxMode: true;
  readonly status: "completed" | "budget_held";
  readonly errorCode?: "BUDGET_HELD";
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly expectedParticipants: readonly { readonly id: string; readonly roleId: RoleId }[];
  readonly usedEvidenceIds: readonly string[];
  readonly excludedEvidenceCount: number;
  readonly simulatedOutput: string;
  readonly requiredApprovals: readonly { readonly action: TeamActionType; readonly policy: ActionPolicyLevel }[];
  readonly missingPermissions: readonly { readonly action: TeamActionType; readonly policy: ActionPolicyLevel }[];
  readonly cost: {
    readonly useRealModel: boolean;
    readonly estimatedCostCents: number;
    readonly actualCostCents: number;
    readonly reservationId: string | null;
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
  readonly sideEffects: {
    readonly operationalWrites: 0;
    readonly realDelegations: 0;
    readonly notificationsSent: 0;
    readonly longTermMemoriesSaved: 0;
  };
  readonly versionDiff: DefinitionVersionDiff | null;
}

export type SaveBuilderResult =
  | { readonly definition: AgentDefinition; readonly metrics: BuilderTimingMetrics }
  | { readonly definition: TeamDefinition; readonly metrics: BuilderTimingMetrics };
