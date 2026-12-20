import {
  reserveCall,
  settleCall,
  type BudgetLimit,
  type BudgetState
} from "../budget.js";
import { RELEASE_REVIEW_TEAM_PRESET } from "../library/catalog.js";
import {
  LibraryDomainError,
  type LibraryScope,
  type TeamDefinition,
  type TeamDefinitionMember
} from "../library/types.js";
import { validateTeamDefinitionMembers } from "../library/validation.js";
import {
  DEFAULT_LIMITS,
  MAX_NAME_LENGTH,
  RELEASE_REVIEW_PRESET,
  delegationAllowed,
  isReleaseReviewIntent,
  nameKey,
  normaliseTeamName
} from "../release-team/preset.js";
import type {
  ReportFormat as ReleaseReportFormat,
  TeamMember,
  TeamRole
} from "../release-team/types.js";
import { DEFAULT_LEADER_PRESET } from "../routing/policies.js";
import type { ActionPolicyLevel, TeamActionType } from "../routing/types.js";
import { previewDeployment } from "./preview.js";
import type {
  PlaygroundBudgetPort,
  PlaygroundEvidenceSource,
  PlaygroundModelPort,
  PlaygroundPreviewOptions,
  PlaygroundPreviewResult,
  PlaygroundSampleInput
} from "./types.js";

export const RELEASE_PRESET_TEMPLATE_IDS = Object.freeze([
  RELEASE_REVIEW_PRESET.templateId,
  RELEASE_REVIEW_TEAM_PRESET.id
] as const);

const REPORT_FORMAT_PROCEDURE_PREFIX = "report_format:";
const READ_ONLY_MVP_PROCEDURE = "mvp_read_only_policy";
const ALLOWED_REPORT_FORMATS: ReadonlySet<ReleaseReportFormat> = new Set(["brief", "detailed"]);

const READ_ONLY_AUTOMATIC_ACTIONS: ReadonlySet<TeamActionType> = new Set([
  "read_analyze",
  "draft_private"
]);

export interface ReleasePresetConfig {
  readonly templateId: "release-review-preset";
  readonly name: string;
  readonly reportFormat: ReleaseReportFormat;
  readonly members: readonly TeamMember[];
}

export interface ReleaseTeamConversionOptions {
  readonly definitionId?: string;
  readonly name?: string;
  readonly reportFormat?: ReleaseReportFormat;
  readonly templateId?: "release-review-preset" | "TEAM-MVP-RELEASE";
  readonly pmAgentId?: string;
  readonly qaAgentId?: string;
  readonly purpose?: string;
  readonly version?: number;
  readonly now?: string;
}

export interface ReleasePresetCommentEvidence {
  readonly commentId: string;
  readonly text: string;
  readonly restricted: boolean;
  readonly accessible?: boolean;
}

export interface ReleasePresetDelegationAttempt {
  readonly path: readonly TeamRole[];
  readonly to: TeamRole;
}

export interface ReleasePresetPlaygroundSample extends PlaygroundSampleInput {
  readonly comments?: readonly ReleasePresetCommentEvidence[];
  readonly proposedDelegation?: ReleasePresetDelegationAttempt;
}

export interface ReleasePresetBudgetContext {
  readonly state: BudgetState;
  readonly rootTaskId: string;
  readonly callId?: string;
  readonly limits: readonly BudgetLimit[];
  readonly nowMs?: number;
  readonly lowPriority?: boolean;
}

export interface ReleasePresetPlaygroundOptions extends Omit<PlaygroundPreviewOptions, "budgetPort"> {
  readonly budget?: ReleasePresetBudgetContext;
  readonly budgetPort?: PlaygroundBudgetPort;
}

export interface ReleasePresetDelegationSummary {
  readonly attempted: boolean;
  readonly allowed: boolean;
  readonly path: readonly TeamRole[];
  readonly maxDepth: number;
  readonly blockedReason?: "NOT_RELEASE_REVIEW_INTENT" | "DELEGATION_GUARD_BLOCKED";
}

export interface ReleasePresetPlaygroundResult extends PlaygroundPreviewResult {
  readonly presetConfig: ReleasePresetConfig;
  readonly releaseReviewIntent: boolean;
  readonly readOnlyEnforced: true;
  readonly delegation: ReleasePresetDelegationSummary;
  readonly budgetState?: BudgetState;
  readonly budgetReason?: string;
  readonly budgetThreshold?: 0 | 70 | 90 | 100;
}

/**
 * Strictly read-only policy for the MVP Release Review preset.
 * All Jira write, comment, transition, creation, deletion, and proxy-approval actions are Disabled.
 */
export function resolveReleasePresetActionPolicy(action: TeamActionType): ActionPolicyLevel {
  if (READ_ONLY_AUTOMATIC_ACTIONS.has(action)) {
    return "Automatic";
  }
  return "Disabled";
}

function intersectStrictPolicy(
  base: ActionPolicyLevel,
  override?: ActionPolicyLevel
): ActionPolicyLevel {
  if (base === "Disabled" || override === "Disabled") return "Disabled";
  if (base === "Require approval" || override === "Require approval") return "Require approval";
  return "Automatic";
}

function validateScope(scope: LibraryScope): void {
  if (!scope.installationId.trim()) {
    throw new LibraryDomainError("INVALID_INPUT", "Scope installationId cannot be empty.");
  }
  if (scope.scopeType === "personal" && !scope.ownerAccountId.trim()) {
    throw new LibraryDomainError("INVALID_INPUT", "Personal scope requires ownerAccountId.");
  }
  if (scope.scopeType === "shared" && !scope.projectId.trim()) {
    throw new LibraryDomainError("INVALID_INPUT", "Shared scope requires projectId.");
  }
}

/**
 * Converts Track B's RELEASE_REVIEW_PRESET into a valid published Track C TeamDefinition
 * compatible with both "release-review-preset" and "TEAM-MVP-RELEASE".
 */
export function toStudioReleaseTeamDefinition(
  scope: LibraryScope,
  options: ReleaseTeamConversionOptions = {}
): TeamDefinition {
  validateScope(scope);

  const reportFormat: ReleaseReportFormat = options.reportFormat ?? RELEASE_REVIEW_PRESET.reportFormat;
  if (!ALLOWED_REPORT_FORMATS.has(reportFormat)) {
    throw new LibraryDomainError("INVALID_INPUT", `Unsupported reportFormat '${String(reportFormat)}'.`);
  }

  const templateId = options.templateId ?? RELEASE_REVIEW_PRESET.templateId;
  if (
    templateId !== RELEASE_REVIEW_PRESET.templateId &&
    templateId !== RELEASE_REVIEW_TEAM_PRESET.id
  ) {
    throw new LibraryDomainError("INVALID_INPUT", `Unsupported release preset templateId '${String(templateId)}'.`);
  }

  const displayName = normaliseTeamName(options.name ?? RELEASE_REVIEW_PRESET.name);
  if (!displayName || displayName.length > MAX_NAME_LENGTH) {
    throw new LibraryDomainError(
      "INVALID_INPUT",
      `Release team name must be between 1 and ${MAX_NAME_LENGTH} characters.`
    );
  }

  const pmAgentId = (options.pmAgentId ?? "release-preset-pm").trim();
  const qaAgentId = (options.qaAgentId ?? "release-preset-qa").trim();
  if (!pmAgentId || !qaAgentId || pmAgentId === qaAgentId) {
    throw new LibraryDomainError("INVALID_INPUT", "PM and QA agent IDs must be non-empty and distinct.");
  }

  const version = options.version ?? 1;
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new LibraryDomainError("INVALID_INPUT", "Team definition version must be a positive integer.");
  }

  const members: readonly TeamDefinitionMember[] = RELEASE_REVIEW_PRESET.members.map((member) => {
    if (member.role === "pm") {
      return {
        agentId: pmAgentId,
        roleId: "PM",
        isHuman: false,
        teamRole: "member",
        groups: [],
        requiresConsent: false
      };
    }
    return {
      agentId: qaAgentId,
      roleId: "QA Engineer",
      isHuman: false,
      teamRole: "reviewer",
      groups: [],
      requiresConsent: false
    };
  });

  const validation = validateTeamDefinitionMembers(
    members,
    { leaderMode: "ai_leader", leaderAgentId: pmAgentId },
    []
  );
  if (!validation.ok) {
    throw new LibraryDomainError(
      validation.code ?? "INVALID_INPUT",
      validation.message ?? "Release preset team members failed validation."
    );
  }

  const now = options.now ?? new Date().toISOString();
  const definitionId = (options.definitionId ?? `team-${templateId.toLowerCase()}`).trim();
  if (!definitionId) {
    throw new LibraryDomainError("INVALID_INPUT", "Definition ID cannot be empty.");
  }

  return {
    definitionId,
    kind: "team",
    scope,
    version,
    publishedVersion: version,
    status: "Active",
    createdVia: "template",
    name: displayName,
    normalizedName: nameKey(displayName),
    templateId,
    purpose: options.purpose ?? RELEASE_REVIEW_TEAM_PRESET.description,
    leaderMode: "ai_leader",
    leaderAgentId: pmAgentId,
    leaderPreset: DEFAULT_LEADER_PRESET,
    members,
    groups: [],
    extraProcedures: [`${REPORT_FORMAT_PROCEDURE_PREFIX}${reportFormat}`, READ_ONLY_MVP_PROCEDURE],
    createdAt: now,
    updatedAt: now
  };
}

function extractReportFormat(extraProcedures: readonly string[]): ReleaseReportFormat {
  for (const proc of extraProcedures) {
    const trimmed = proc.trim().toLowerCase();
    if (trimmed.startsWith(REPORT_FORMAT_PROCEDURE_PREFIX)) {
      const candidate = trimmed.slice(REPORT_FORMAT_PROCEDURE_PREFIX.length);
      if (candidate === "brief" || candidate === "detailed") {
        return candidate;
      }
      throw new LibraryDomainError(
        "INCOMPATIBLE_RELEASE_PRESET",
        `Unsupported report format directive '${proc}'.`
      );
    }
  }
  return RELEASE_REVIEW_PRESET.reportFormat;
}

/**
 * Converts a compatible Studio TeamDefinition back into Track B's Release Review preset config.
 * Cleanly rejects teams with >2 AI roles, non-PM/QA roles, missing PM leadership, or incompatible templates.
 */
export function toReleasePresetConfig(teamDef: TeamDefinition): ReleasePresetConfig {
  if (teamDef.kind !== "team") {
    throw new LibraryDomainError("INCOMPATIBLE_RELEASE_PRESET", "Definition must be a team.");
  }

  if (
    teamDef.templateId !== null &&
    teamDef.templateId !== RELEASE_REVIEW_PRESET.templateId &&
    teamDef.templateId !== RELEASE_REVIEW_TEAM_PRESET.id
  ) {
    throw new LibraryDomainError(
      "INCOMPATIBLE_RELEASE_PRESET",
      `Template '${teamDef.templateId}' is not compatible with the PM/QA release review preset.`
    );
  }

  const aiMembers = teamDef.members.filter((m) => !m.isHuman);
  if (aiMembers.length !== 2) {
    throw new LibraryDomainError(
      "INCOMPATIBLE_RELEASE_PRESET",
      `Release review preset requires exactly 2 AI roles (PM and QA Engineer); found ${aiMembers.length}.`
    );
  }

  const pmMembers = aiMembers.filter((m) => m.roleId === "PM");
  const qaMembers = aiMembers.filter((m) => m.roleId === "QA Engineer");
  if (pmMembers.length !== 1 || qaMembers.length !== 1) {
    throw new LibraryDomainError(
      "INCOMPATIBLE_RELEASE_PRESET",
      "Release review preset only accepts exactly one PM and one QA Engineer role."
    );
  }

  const pmMember = pmMembers[0];
  if (teamDef.leaderMode !== "ai_leader" || !pmMember || teamDef.leaderAgentId !== pmMember.agentId) {
    throw new LibraryDomainError(
      "INCOMPATIBLE_RELEASE_PRESET",
      "Release review preset requires AI leader mode with the PM member designated as leader."
    );
  }

  const displayName = normaliseTeamName(teamDef.name);
  if (!displayName || displayName.length > MAX_NAME_LENGTH) {
    throw new LibraryDomainError(
      "INCOMPATIBLE_RELEASE_PRESET",
      `Team name must be between 1 and ${MAX_NAME_LENGTH} characters.`
    );
  }

  const reportFormat = extractReportFormat(teamDef.extraProcedures);

  return {
    templateId: RELEASE_REVIEW_PRESET.templateId,
    name: displayName,
    reportFormat,
    members: [
      { role: "pm", title: "PM", leader: true },
      { role: "qa", title: "QA Engineer", leader: false }
    ]
  };
}

function mergeEvidenceSources(
  sample: ReleasePresetPlaygroundSample
): readonly PlaygroundEvidenceSource[] {
  const merged: PlaygroundEvidenceSource[] = [...(sample.evidenceSources ?? [])];
  for (const comment of sample.comments ?? []) {
    const accessible = !comment.restricted && comment.accessible !== false;
    merged.push({
      sourceId: comment.commentId,
      title: accessible ? comment.text.slice(0, 120) : "Restricted comment",
      accessible
    });
  }
  return merged;
}

function evaluateDelegation(
  releaseIntent: boolean,
  proposed: ReleasePresetDelegationAttempt | undefined
): ReleasePresetDelegationSummary {
  if (proposed) {
    const allowed = releaseIntent && delegationAllowed(proposed.path, proposed.to, DEFAULT_LIMITS.maxDelegationDepth);
    return {
      attempted: true,
      allowed,
      path: allowed ? [...proposed.path, proposed.to] : [...proposed.path],
      maxDepth: DEFAULT_LIMITS.maxDelegationDepth,
      blockedReason: allowed
        ? undefined
        : releaseIntent
          ? "DELEGATION_GUARD_BLOCKED"
          : "NOT_RELEASE_REVIEW_INTENT"
    };
  }

  if (!releaseIntent) {
    return {
      attempted: false,
      allowed: false,
      path: ["pm"],
      maxDepth: DEFAULT_LIMITS.maxDelegationDepth,
      blockedReason: "NOT_RELEASE_REVIEW_INTENT"
    };
  }

  const allowed = delegationAllowed(["pm"], "qa", DEFAULT_LIMITS.maxDelegationDepth);
  return {
    attempted: true,
    allowed,
    path: allowed ? ["pm", "qa"] : ["pm"],
    maxDepth: DEFAULT_LIMITS.maxDelegationDepth,
    blockedReason: allowed ? undefined : "DELEGATION_GUARD_BLOCKED"
  };
}

/**
 * Runs the PM/QA Release Review preset in the Playground sandbox while enforcing:
 * 1. Track B's isReleaseReviewIntent(sample.prompt) code-level gate
 * 2. Track B's delegationAllowed(["pm"], "qa") single-hop guard (no cycles or re-delegations)
 * 3. Strictly read-only action policy (all Jira mutations Disabled, operationalWrites === 0)
 * 4. Accessible-only evidence filtering (restricted comments excluded)
 * 5. Optional real-model mode backed by Track A's reserveCall / settleCall BudgetState
 */
export async function previewReleasePresetInPlayground(
  teamDef: TeamDefinition,
  sample: ReleasePresetPlaygroundSample,
  options: ReleasePresetPlaygroundOptions = {}
): Promise<ReleasePresetPlaygroundResult> {
  const presetConfig = toReleasePresetConfig(teamDef);
  const releaseReviewIntent = isReleaseReviewIntent(sample.prompt);
  const delegation = evaluateDelegation(releaseReviewIntent, sample.proposedDelegation);
  const evidenceSources = mergeEvidenceSources(sample);

  const strictPolicyResolver = (action: TeamActionType): ActionPolicyLevel => {
    const mvpPolicy = resolveReleasePresetActionPolicy(action);
    const callerPolicy = options.policyResolver ? options.policyResolver(action) : undefined;
    return intersectStrictPolicy(mvpPolicy, callerPolicy);
  };

  let currentBudgetState: BudgetState | undefined = options.budget?.state;
  let budgetReason: string | undefined;
  let budgetThreshold: 0 | 70 | 90 | 100 | undefined;
  let activeCallId: string | null = null;
  let settled = false;

  // Non-release-review chat is decided in code and never spends a model call (Track B invariant).
  const shouldInvokeRealModel = Boolean(options.useRealModel && releaseReviewIntent);

  let effectiveBudgetPort: PlaygroundBudgetPort | undefined = options.budgetPort;
  let effectiveModelPort: PlaygroundModelPort | undefined = options.modelPort;

  if (shouldInvokeRealModel && options.budget) {
    const budgetCtx = options.budget;
    const callNow = budgetCtx.nowMs ?? Date.now();
    const callId = (budgetCtx.callId ?? `playground-${budgetCtx.rootTaskId}-${callNow}`).trim();

    effectiveBudgetPort = {
      reserve(estimatedCents: number) {
        const result = reserveCall(currentBudgetState!, {
          rootTaskId: budgetCtx.rootTaskId,
          callId,
          now: callNow,
          limits: [...budgetCtx.limits],
          maxCost: estimatedCents,
          lowPriority: budgetCtx.lowPriority
        });
        currentBudgetState = result.state;
        budgetReason = result.reason;
        budgetThreshold = result.threshold;
        if (!result.ok) {
          return { ok: false, code: "BUDGET_HELD" };
        }
        activeCallId = callId;
        settled = false;
        return { ok: true, reservationId: callId, reservedCents: estimatedCents };
      },
      settle(reservationId: string, actualCents: number) {
        const endedAt = Math.max(callNow, options.budget?.nowMs ?? callNow);
        const result = settleCall(currentBudgetState!, reservationId, actualCents, endedAt);
        if (result.ok) {
          currentBudgetState = result.state;
        }
        settled = true;
        return { reservationId, actualCents };
      }
    };

    if (options.modelPort) {
      const innerModel = options.modelPort;
      effectiveModelPort = {
        async runPreview(input) {
          try {
            return await innerModel.runPreview(input);
          } catch (err) {
            if (activeCallId && !settled && currentBudgetState) {
              const unknownResult = settleCall(currentBudgetState, activeCallId, null, callNow);
              if (unknownResult.ok) {
                currentBudgetState = unknownResult.state;
              }
              settled = true;
            }
            throw err;
          }
        }
      };
    }
  }

  const baseResult = await previewDeployment(
    teamDef,
    {
      prompt: sample.prompt,
      issueKey: sample.issueKey,
      requestedActions: sample.requestedActions,
      evidenceSources,
      estimatedCostCents: sample.estimatedCostCents
    },
    {
      ...options,
      useRealModel: shouldInvokeRealModel,
      budgetPort: effectiveBudgetPort,
      modelPort: effectiveModelPort,
      policyResolver: strictPolicyResolver
    }
  );

  return {
    ...baseResult,
    presetConfig,
    releaseReviewIntent,
    readOnlyEnforced: true,
    delegation,
    budgetState: currentBudgetState,
    budgetReason,
    budgetThreshold
  };
}
