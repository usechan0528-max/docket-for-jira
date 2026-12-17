import {
  DefinitionLibrary,
  ROLES_BY_ID,
  TEAM_TEMPLATES_BY_ID,
  RELEASE_REVIEW_TEAM_PRESET,
  LibraryDomainError
} from "../library/index.js";
import type {
  AutonomyLevel,
  LeaderMode,
  LeaderPermissionPreset,
  LibraryScope,
  ModelTier,
  PermissionPreset,
  ReportFormat,
  ReportTarget,
  RoleId
} from "../library/types.js";
import {
  AGENT_CREATION_TARGET_MS,
  TEAM_CREATION_TARGET_MS,
  type AgentBuilderDraft,
  type BuilderDraft,
  type BuilderMode,
  type MemoryDraftConfig,
  type SaveBuilderResult,
  type TeamBuilderDraft
} from "./types.js";

/**
 * Headless Agent & Team Builder session state machine (Phase 03 Step 3).
 * Supports progressive disclosure (Quick -> Advanced) and measures creation timing
 * against the 30s agent / 60s team template targets.
 */
export class StudioBuilderSession {
  mode: BuilderMode = "Quick";
  readonly kind: "agent" | "team";
  private draft: BuilderDraft;
  private readonly startedAtMs: number;
  private readonly clock: () => number;

  private constructor(draft: BuilderDraft, clock: () => number) {
    this.kind = draft.kind;
    this.draft = draft;
    this.clock = clock;
    this.startedAtMs = clock();
  }

  static startAgentFromTemplate(
    scope: LibraryScope,
    roleId: RoleId,
    options?: { readonly clock?: () => number }
  ): StudioBuilderSession {
    const role = ROLES_BY_ID.get(roleId);
    if (!role) {
      throw new LibraryDomainError("INVALID_INPUT", `Unknown role '${roleId}'.`);
    }
    const clock = options?.clock ?? (() => Date.now());
    const draft: AgentBuilderDraft = {
      kind: "agent",
      scope,
      roleId: role.id,
      name: role.displayName,
      goal: role.defaultGoal,
      instructions: role.defaultInstructions,
      modelTier: "Auto",
      skills: [...role.defaultSkills],
      permissionPreset: role.defaultPermissionPreset,
      autonomyLevel: "B",
      reportTarget: "owner_dm",
      reportFormat: "Brief",
      knowledgeSourceIds: [],
      memoryPolicy: { scope: "project_only", allowSuggestions: true }
    };
    return new StudioBuilderSession(draft, clock);
  }

  static startTeamFromTemplate(
    scope: LibraryScope,
    templateId: string,
    options?: { readonly clock?: () => number }
  ): StudioBuilderSession {
    const template =
      templateId === RELEASE_REVIEW_TEAM_PRESET.id
        ? RELEASE_REVIEW_TEAM_PRESET
        : TEAM_TEMPLATES_BY_ID.get(templateId);
    if (!template) {
      throw new LibraryDomainError("INVALID_INPUT", `Unknown team template '${templateId}'.`);
    }
    const clock = options?.clock ?? (() => Date.now());
    const draft: TeamBuilderDraft = {
      kind: "team",
      scope,
      templateId: template.id,
      name: template.name,
      purpose: template.description,
      leaderMode: template.leaderMode,
      leaderPreset: "Manager",
      connectedProjectIds: scope.scopeType === "shared" ? [scope.projectId] : [],
      memberRoleIds: template.members.map((m) => m.roleId)
    };
    return new StudioBuilderSession(draft, clock);
  }

  setMode(mode: BuilderMode): void {
    this.mode = mode;
  }

  getDraft(): BuilderDraft {
    return this.draft;
  }

  updateQuick(patch: {
    readonly name?: string;
    readonly goal?: string;
    readonly purpose?: string;
    readonly skills?: readonly string[];
    readonly leaderMode?: LeaderMode;
    readonly connectedProjectIds?: readonly string[];
  }): BuilderDraft {
    if (this.draft.kind === "agent") {
      this.draft = {
        ...this.draft,
        name: patch.name ?? this.draft.name,
        goal: patch.goal ?? this.draft.goal,
        skills: patch.skills ? [...patch.skills] : this.draft.skills
      };
    } else {
      this.draft = {
        ...this.draft,
        name: patch.name ?? this.draft.name,
        purpose: patch.purpose ?? this.draft.purpose,
        leaderMode: patch.leaderMode ?? this.draft.leaderMode,
        connectedProjectIds: patch.connectedProjectIds
          ? [...new Set(patch.connectedProjectIds)]
          : this.draft.connectedProjectIds
      };
    }
    return this.draft;
  }

  updateAdvanced(patch: {
    readonly instructions?: string;
    readonly modelTier?: ModelTier;
    readonly permissionPreset?: PermissionPreset;
    readonly autonomyLevel?: AutonomyLevel;
    readonly reportTarget?: ReportTarget;
    readonly reportFormat?: ReportFormat;
    readonly knowledgeSourceIds?: readonly string[];
    readonly memoryPolicy?: MemoryDraftConfig;
    readonly leaderPreset?: LeaderPermissionPreset;
  }): BuilderDraft {
    if (this.draft.kind === "agent") {
      this.draft = {
        ...this.draft,
        instructions: patch.instructions ?? this.draft.instructions,
        modelTier: patch.modelTier ?? this.draft.modelTier,
        permissionPreset: patch.permissionPreset ?? this.draft.permissionPreset,
        autonomyLevel: patch.autonomyLevel ?? this.draft.autonomyLevel,
        reportTarget: patch.reportTarget ?? this.draft.reportTarget,
        reportFormat: patch.reportFormat ?? this.draft.reportFormat,
        knowledgeSourceIds: patch.knowledgeSourceIds
          ? [...patch.knowledgeSourceIds]
          : this.draft.knowledgeSourceIds,
        memoryPolicy: patch.memoryPolicy ?? this.draft.memoryPolicy
      };
    } else {
      this.draft = {
        ...this.draft,
        leaderPreset: patch.leaderPreset ?? this.draft.leaderPreset
      };
    }
    return this.draft;
  }

  saveDraft(library: DefinitionLibrary): SaveBuilderResult {
    const savedAtMs = this.clock();
    const elapsedMs = Math.max(0, savedAtMs - this.startedAtMs);

    if (this.draft.kind === "agent") {
      const def = library.createAgentFromTemplate(this.draft.scope, {
        roleId: this.draft.roleId,
        name: this.draft.name,
        goal: this.draft.goal,
        instructions: this.draft.instructions,
        skills: this.draft.skills,
        modelTier: this.draft.modelTier,
        autonomyLevel: this.draft.autonomyLevel,
        reportTarget: this.draft.reportTarget,
        reportFormat: this.draft.reportFormat
      });
      return {
        definition: def,
        metrics: {
          startedAtMs: this.startedAtMs,
          savedAtMs,
          elapsedMs,
          targetMs: AGENT_CREATION_TARGET_MS,
          withinTarget: elapsedMs <= AGENT_CREATION_TARGET_MS
        }
      };
    }

    const def = this.draft.templateId
      ? library.createTeamFromTemplate(this.draft.scope, {
          templateId: this.draft.templateId,
          name: this.draft.name,
          purpose: this.draft.purpose,
          leaderPreset: this.draft.leaderPreset
        })
      : library.createTeamBlank(this.draft.scope, {
          name: this.draft.name,
          purpose: this.draft.purpose,
          leaderMode: this.draft.leaderMode,
          leaderPreset: this.draft.leaderPreset
        });

    return {
      definition: def,
      metrics: {
        startedAtMs: this.startedAtMs,
        savedAtMs,
        elapsedMs,
        targetMs: TEAM_CREATION_TARGET_MS,
        withinTarget: elapsedMs <= TEAM_CREATION_TARGET_MS
      }
    };
  }
}
