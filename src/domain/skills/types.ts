import type {
  DefinitionLifecycleStatus,
  LibraryScope,
  SharePermission,
  ShareVisibility,
  SkillKind
} from "../library/types.js";
import type { ActionPolicyLevel, TeamActionType } from "../routing/types.js";

export const MAX_SKILL_STEPS = 20;
export const MAX_SKILL_NESTING_DEPTH = 3;
export const MAX_MOUNTED_SKILLS_PER_AGENT = 20;

export const SKILL_BLOCK_TYPES = [
  "Input",
  "Retrieve",
  "Analyze",
  "Filter",
  "Calculate",
  "Condition",
  "Parallel",
  "Run Skill",
  "Delegate",
  "Review",
  "Approval",
  "Action",
  "Generate",
  "Notify",
  "Output"
] as const;

export type SkillBlockType = (typeof SKILL_BLOCK_TYPES)[number];

export type SkillInputType =
  | "text"
  | "number"
  | "date"
  | "project"
  | "issue"
  | "user"
  | "file"
  | "jql"
  | "agent";

export type SkillInputSource =
  | "runtime"
  | "default"
  | "current_context"
  | "previous_output"
  | "dynamic_select";

export interface SkillInputField {
  readonly name: string;
  readonly type: SkillInputType;
  readonly required?: boolean;
  readonly source?: SkillInputSource;
  readonly defaultValue?: unknown;
}

export interface SkillOutputField {
  readonly name: string;
  readonly type: SkillInputType;
}

export interface SkillStepBlock {
  readonly id: string;
  readonly type: SkillBlockType;
  readonly label: string;
  readonly actionType?: TeamActionType;
  readonly targetSkillId?: string;
  readonly expression?: string;
  readonly children?: readonly SkillStepBlock[];
}

export interface SkillDefinitionInput {
  readonly skillId: string;
  readonly name: string;
  readonly description?: string;
  readonly kind: SkillKind;
  readonly inputs: readonly SkillInputField[];
  readonly outputs: readonly SkillOutputField[];
  readonly steps: readonly SkillStepBlock[];
  readonly requiredPermissions?: readonly TeamActionType[];
}

export interface StoredSkillDefinition extends SkillDefinitionInput {
  readonly scope: LibraryScope;
  readonly version: number;
  readonly publishedVersion: number | null;
  readonly status: DefinitionLifecycleStatus;
  readonly requiresOwnerReview?: boolean;
  readonly executionGrantsApplied?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SkillValidationBindings {
  readonly skillGraph?: ReadonlyMap<string, readonly string[]>;
  readonly providedInputs?: Readonly<Record<string, unknown>>;
}

export interface SkillValidationResult {
  readonly ok: boolean;
  readonly code?:
    | "STEP_LIMIT_EXCEEDED"
    | "NESTING_DEPTH_EXCEEDED"
    | "SKILL_CYCLE_DETECTED"
    | "ARBITRARY_CODE_FORBIDDEN"
    | "SCHEMA_MISMATCH"
    | "INVALID_BLOCK_TYPE";
  readonly message?: string;
  readonly stepCount: number;
  readonly maxDepth: number;
}

export interface SkillShareRecord {
  readonly visibility: ShareVisibility;
  readonly allowedAccountIds: readonly string[];
  readonly allowedProjectIds: readonly string[];
  readonly permissions: readonly SharePermission[];
  readonly active: boolean;
}

export interface SkillSubscription {
  readonly subscriptionId: string;
  readonly skillId: string;
  readonly subscriberScope: LibraryScope;
  readonly pinnedVersion: number;
  readonly subscribedAt: string;
}

export interface SkillExecutionContext {
  readonly resolveSkill?: (skillId: string) => StoredSkillDefinition | undefined;
  readonly checkStepPermission: (step: SkillStepBlock) => ActionPolicyLevel;
  readonly consumeBudget: (
    rootTaskId: string,
    stepId: string,
    estimatedCents: number
  ) => { readonly ok: true } | { readonly ok: false; readonly code: "BUDGET_HELD" };
  readonly isStopped?: () => boolean;
}

export interface SkillExecutionResult {
  readonly status: "completed" | "waiting_for_approval" | "blocked" | "budget_held" | "stopped";
  readonly rootTaskId: string;
  readonly executedStepIds: readonly string[];
  readonly pendingApprovalStepId?: string;
  readonly blockedCode?: string;
  readonly blockedReason?: string;
}

export class SkillDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "SkillDomainError";
    this.code = code;
  }
}
