/**
 * Shared Track C domain contracts for AI Studio & Library (P01-P03, P09).
 * Designed to integrate cleanly with Track A storage/access/engine and Track B presets.
 */

export type DefinitionKind = "agent" | "team" | "skill";

export type DefinitionLifecycleStatus = "Draft" | "Active" | "Paused" | "Archived";

export type CreationMode = "template" | "natural_language" | "blank" | "clone" | "import";

export type ScopeType = "personal" | "shared";

export interface PersonalLibraryScope {
  readonly installationId: string;
  readonly scopeType: "personal";
  readonly ownerAccountId: string;
}

export interface SharedLibraryScope {
  readonly installationId: string;
  readonly scopeType: "shared";
  readonly projectId: string;
}

export type LibraryScope = PersonalLibraryScope | SharedLibraryScope;

export type BaseRoleId =
  | "PM"
  | "Scrum Master"
  | "Schedule Manager"
  | "Risk Analyst"
  | "QA Engineer"
  | "Tech Lead"
  | "Release Manager"
  | "Follow-up Manager"
  | "Reporter"
  | "Personal Assistant"
  | "Work Coach";

export type RoleId = BaseRoleId | "Custom";

export type PermissionPreset =
  | "Read Only"
  | "Assistant"
  | "Collaborator"
  | "Operator"
  | "Custom";

export type LeaderMode = "user_leader" | "ai_leader" | "leaderless";

export type LeaderPermissionPreset =
  | "Coordinator"
  | "Advisor"
  | "Manager"
  | "Director"
  | "Custom";

export type AutonomyLevel = "A" | "B" | "C" | "D";

export type SkillCategoryCode =
  | "S01"
  | "S02"
  | "S03"
  | "S04"
  | "S05"
  | "S06"
  | "S07"
  | "S08"
  | "S09";

export type SkillKind = "Instruction" | "Action" | "Workflow";

export type ModelTier = "Auto" | "Fast" | "Standard" | "Reasoning" | "Summary";

export type ReportTarget =
  | "owner_dm"
  | "team_leader"
  | "team_channel"
  | "activity_log_only"
  | "conditional";

export type ReportFormat = "Brief" | "Detailed" | "Summary";

export interface BaseSkillSpec {
  readonly id: string;
  readonly name: string;
  readonly categoryCode: SkillCategoryCode;
  readonly categoryName: string;
  readonly kind: SkillKind;
  readonly description: string;
}

export interface RoleSpec {
  readonly id: RoleId;
  readonly displayName: string;
  readonly isCustom: boolean;
  readonly defaultSkills: readonly string[];
  readonly defaultPermissionPreset: PermissionPreset;
  readonly expectedInput: string;
  readonly expectedOutput: string;
  readonly defaultGoal: string;
  readonly defaultInstructions: string;
}

export interface TeamTemplateMemberSpec {
  readonly roleId: RoleId;
  readonly requiresConsent?: boolean;
  readonly teamRole?: "member" | "advisor" | "reviewer";
}

export interface TeamTemplateSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly leaderMode: LeaderMode;
  readonly leaderRoleId: RoleId | null;
  readonly members: readonly TeamTemplateMemberSpec[];
  readonly extraProcedures: readonly string[];
}

export interface AgentDefinition {
  readonly definitionId: string;
  readonly kind: "agent";
  readonly scope: LibraryScope;
  readonly version: number;
  readonly publishedVersion: number | null;
  readonly restoredFromVersion?: number;
  readonly status: DefinitionLifecycleStatus;
  readonly createdVia: CreationMode;
  readonly name: string;
  readonly normalizedName: string;
  readonly roleId: RoleId;
  readonly goal: string;
  readonly instructions: string;
  readonly modelTier: ModelTier;
  readonly skills: readonly string[];
  readonly permissionPreset: PermissionPreset;
  readonly autonomyLevel: AutonomyLevel;
  readonly reportTarget: ReportTarget;
  readonly reportFormat: ReportFormat;
  readonly requiresRebinding?: boolean;
  readonly executionGrantsApplied?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TeamAgentProfile {
  readonly instructions?: string;
  readonly name: string;
  readonly goal: string;
  readonly skills: readonly string[];
}

export type ReportingParent = number | "none" | null;
export interface TeamPlan {
  /** Slot indices are resolved to stable member IDs on save. Null follows the team lead. */
  readonly parents?: readonly ReportingParent[];
  readonly leader: "me" | "none" | number;
  readonly slots: readonly ({agentId:string} | (TeamAgentProfile & {roleId:RoleId; memberId?:string}))[];
}

export interface TeamDefinitionMember {
  /** Omitted follows the team lead. Null explicitly disconnects the reporting line. */
  readonly reportsTo?: string | null;
  readonly profile?: TeamAgentProfile;
  readonly agentId: string;
  readonly roleId: RoleId;
  readonly isHuman?: boolean;
  readonly teamRole?: "member" | "advisor" | "reviewer";
  readonly groups: readonly string[];
  readonly requiresConsent?: boolean;
}

export interface TeamGroupDefinition {
  readonly groupId: string;
  readonly name: string;
  readonly roleDescription?: string;
  /** Strictly single-level groups: subGroups and subLeaderId are forbidden. */
  readonly parentGroupId?: null;
  readonly subLeaderId?: null;
}

export interface TeamDefinition {
  readonly definitionId: string;
  readonly kind: "team";
  readonly scope: LibraryScope;
  readonly version: number;
  readonly publishedVersion: number | null;
  readonly restoredFromVersion?: number;
  readonly status: DefinitionLifecycleStatus;
  readonly createdVia: CreationMode;
  readonly name: string;
  readonly normalizedName: string;
  readonly templateId: string | null;
  readonly purpose: string;
  readonly leaderMode: LeaderMode;
  readonly leaderAgentId: string | null;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly members: readonly TeamDefinitionMember[];
  readonly groups: readonly TeamGroupDefinition[];
  readonly extraProcedures: readonly string[];
  readonly requiresRebinding?: boolean;
  readonly executionGrantsApplied?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type StoredDefinition = AgentDefinition | TeamDefinition;

export type ShareVisibility = "private" | "specific_users" | "project";

export type SharePermission = "use" | "clone" | "edit";

export interface ShareGrant {
  readonly visibility: ShareVisibility;
  readonly allowedAccountIds: readonly string[];
  readonly allowedProjectIds: readonly string[];
  readonly permissions: readonly SharePermission[];
  readonly sharedByAccountId: string;
  readonly sharedAt: string;
}

export interface DefinitionVersionDiff {
  readonly definitionId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly changedFields: readonly string[];
  readonly changes: Readonly<Record<string, { before: unknown; after: unknown }>>;
}

export interface NaturalLanguageAgentGenerator {
  generate(prompt: string): {
    roleId: RoleId;
    name: string;
    goal: string;
    instructions: string;
    skills?: readonly string[];
    modelTier?: ModelTier;
    autonomyLevel?: AutonomyLevel;
  };
}

export interface NaturalLanguageTeamGenerator {
  generate(prompt: string): {
    name: string;
    purpose: string;
    leaderMode: LeaderMode;
    leaderRoleId?: RoleId | null;
    memberRoles: readonly RoleId[];
  };
}

export interface TeamMemberValidationResult {
  readonly ok: boolean;
  readonly code?:
    | "AI_MEMBER_LIMIT_EXCEEDED"
    | "INVALID_REPORTING_LINE"
    | "DUPLICATE_TEAM_MEMBER"
    | "NESTED_GROUP_FORBIDDEN"
    | "SUB_LEADER_FORBIDDEN";
  readonly message?: string;
  readonly aiMemberCount: number;
}

export class LibraryDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "LibraryDomainError";
    this.code = code;
  }
}
