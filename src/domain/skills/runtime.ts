import type { LibraryScope, SharePermission, ShareVisibility } from "../library/types.js";
import { scopeKey } from "../library/validation.js";
import {
  MAX_MOUNTED_SKILLS_PER_AGENT,
  MAX_SKILL_NESTING_DEPTH,
  SkillDomainError,
  type SkillDefinitionInput,
  type SkillExecutionContext,
  type SkillExecutionResult,
  type SkillShareRecord,
  type SkillStepBlock,
  type SkillSubscription,
  type StoredSkillDefinition
} from "./types.js";
import { validateSkill } from "./validator.js";

export type SkillSelectionSource = "explicit" | "workflow" | "team_rule" | "agent_selection";

export interface SkillSelectionInput {
  readonly explicitSkillId?: string;
  readonly workflowSkillId?: string;
  readonly teamRuleSkillId?: string;
  readonly agentSuggestedSkillId?: string;
}

export interface SkillSelectionDecision {
  readonly skillId: string | null;
  readonly matchedBy: SkillSelectionSource | null;
  /** Auto-selection alone NEVER starts execution without explicit confirmation. */
  readonly autoExecuteAllowed: boolean;
}

/**
 * Resolves skill priority per docs/STUDIO.md:
 * explicit -> workflow -> team_rule -> agent_selection (never auto-executes).
 */
export function selectSkillCandidate(input: SkillSelectionInput): SkillSelectionDecision {
  if (input.explicitSkillId) {
    return { skillId: input.explicitSkillId, matchedBy: "explicit", autoExecuteAllowed: true };
  }
  if (input.workflowSkillId) {
    return { skillId: input.workflowSkillId, matchedBy: "workflow", autoExecuteAllowed: true };
  }
  if (input.teamRuleSkillId) {
    return { skillId: input.teamRuleSkillId, matchedBy: "team_rule", autoExecuteAllowed: true };
  }
  if (input.agentSuggestedSkillId) {
    return { skillId: input.agentSuggestedSkillId, matchedBy: "agent_selection", autoExecuteAllowed: false };
  }
  return { skillId: null, matchedBy: null, autoExecuteAllowed: false };
}

interface SkillEntry {
  latest: StoredSkillDefinition;
  readonly versions: Map<number, StoredSkillDefinition>;
  share: SkillShareRecord | null;
}

/**
 * Manages skill definitions, versions, agent mount limits (<=20 incl. deployment additions),
 * sharing, subscriptions (with revocation), and independent clones.
 */
export class SkillRegistry {
  private readonly entries = new Map<string, SkillEntry>();
  private readonly mountedByAgent = new Map<string, readonly string[]>();
  private readonly subscriptions = new Map<string, SkillSubscription>();
  private readonly clock: () => string;
  private seq = 0;

  constructor(options?: { now?: () => string }) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private buildSkillGraph(): Map<string, readonly string[]> {
    const graph = new Map<string, readonly string[]>();
    const collectCalls = (steps: readonly SkillStepBlock[], out: string[]): void => {
      for (const s of steps) {
        if (s.type === "Run Skill" && s.targetSkillId) {
          out.push(s.targetSkillId);
        }
        if (s.children) {
          collectCalls(s.children, out);
        }
      }
    };
    for (const entry of this.entries.values()) {
      const targets: string[] = [];
      collectCalls(entry.latest.steps, targets);
      graph.set(entry.latest.skillId, targets);
    }
    return graph;
  }

  createSkill(
    scope: LibraryScope,
    input: Omit<SkillDefinitionInput, "skillId"> & { readonly skillId?: string }
  ): StoredSkillDefinition {
    const skillId = input.skillId ?? this.nextId("skill");
    const check = validateSkill(
      { ...input, skillId },
      { skillGraph: this.buildSkillGraph() }
    );
    if (!check.ok) {
      throw new SkillDomainError(check.code ?? "INVALID_INPUT", check.message ?? "Invalid skill.");
    }

    const now = this.clock();
    const skill: StoredSkillDefinition = {
      ...input,
      skillId,
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdAt: now,
      updatedAt: now
    };
    const versions = new Map<number, StoredSkillDefinition>();
    versions.set(1, skill);
    this.entries.set(skillId, { latest: skill, versions, share: null });
    return skill;
  }

  publishSkill(
    scope: LibraryScope,
    skillId: string,
    expectedVersion: number
  ): StoredSkillDefinition {
    const entry = this.entries.get(skillId);
    if (!entry || scopeKey(entry.latest.scope) !== scopeKey(scope)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
    }
    if (entry.latest.version !== expectedVersion) {
      throw new SkillDomainError("VERSION_CONFLICT", "Skill version mismatch.");
    }

    const check = validateSkill(entry.latest, { skillGraph: this.buildSkillGraph() });
    if (!check.ok) {
      throw new SkillDomainError(check.code ?? "INVALID_INPUT", check.message ?? "Invalid skill.");
    }

    const published: StoredSkillDefinition = {
      ...entry.latest,
      status: "Active",
      publishedVersion: entry.latest.version,
      requiresOwnerReview: false,
      updatedAt: this.clock()
    };
    entry.latest = published;
    entry.versions.set(published.version, published);
    return published;
  }

  getSkill(scope: LibraryScope, skillId: string): StoredSkillDefinition {
    const entry = this.entries.get(skillId);
    if (!entry || scopeKey(entry.latest.scope) !== scopeKey(scope)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
    }
    return entry.latest;
  }

  setAgentMountedSkills(
    agentId: string,
    baseSkillIds: readonly string[],
    deploymentExtraSkillIds: readonly string[] = []
  ): readonly string[] {
    const combined = [...new Set([...baseSkillIds, ...deploymentExtraSkillIds])];
    if (combined.length > MAX_MOUNTED_SKILLS_PER_AGENT) {
      throw new SkillDomainError(
        "SKILL_MOUNT_LIMIT_EXCEEDED",
        `Agent '${agentId}' cannot mount more than ${MAX_MOUNTED_SKILLS_PER_AGENT} skills including deployment additions.`
      );
    }
    this.mountedByAgent.set(agentId, combined);
    return combined;
  }

  getEffectiveMountedSkills(agentId: string): readonly string[] {
    return this.mountedByAgent.get(agentId) ?? [];
  }

  shareSkill(
    ownerScope: LibraryScope,
    skillId: string,
    grant: {
      readonly visibility: ShareVisibility;
      readonly allowedAccountIds?: readonly string[];
      readonly allowedProjectIds?: readonly string[];
      readonly permissions: readonly SharePermission[];
    }
  ): SkillShareRecord {
    const entry = this.entries.get(skillId);
    if (!entry || scopeKey(entry.latest.scope) !== scopeKey(ownerScope)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
    }
    const record: SkillShareRecord = {
      visibility: grant.visibility,
      allowedAccountIds: [...(grant.allowedAccountIds ?? [])],
      allowedProjectIds: [...(grant.allowedProjectIds ?? [])],
      permissions: [...new Set(grant.permissions)],
      active: grant.visibility !== "private"
    };
    entry.share = record;
    return record;
  }

  revokeShare(ownerScope: LibraryScope, skillId: string): void {
    const entry = this.entries.get(skillId);
    if (!entry || scopeKey(entry.latest.scope) !== scopeKey(ownerScope)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
    }
    if (entry.share) {
      entry.share = { ...entry.share, active: false };
    }
  }

  private hasSharedPermission(
    entry: SkillEntry,
    requesterScope: LibraryScope,
    perm: SharePermission
  ): boolean {
    const share = entry.share;
    if (!share || !share.active || !share.permissions.includes(perm)) {
      return false;
    }
    if (entry.latest.scope.installationId !== requesterScope.installationId) {
      return false;
    }
    if (share.visibility === "specific_users" && requesterScope.scopeType === "personal") {
      return share.allowedAccountIds.includes(requesterScope.ownerAccountId);
    }
    if (share.visibility === "project" && requesterScope.scopeType === "shared") {
      return share.allowedProjectIds.includes(requesterScope.projectId);
    }
    return false;
  }

  subscribeSkill(
    subscriberScope: LibraryScope,
    skillId: string,
    options: { readonly pinnedVersion: number }
  ): SkillSubscription {
    const entry = this.entries.get(skillId);
    if (!entry || !this.hasSharedPermission(entry, subscriberScope, "use")) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill is not shared for subscription.");
    }
    if (!entry.versions.has(options.pinnedVersion)) {
      throw new SkillDomainError("NOT_AVAILABLE", `Skill version ${options.pinnedVersion} does not exist.`);
    }
    const sub: SkillSubscription = {
      subscriptionId: this.nextId("sub"),
      skillId,
      subscriberScope,
      pinnedVersion: options.pinnedVersion,
      subscribedAt: this.clock()
    };
    this.subscriptions.set(sub.subscriptionId, sub);
    return sub;
  }

  canExecuteSubscription(subscriberScope: LibraryScope, subscriptionId: string): boolean {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || scopeKey(sub.subscriberScope) !== scopeKey(subscriberScope)) {
      return false;
    }
    const entry = this.entries.get(sub.skillId);
    if (!entry) {
      return false;
    }
    return this.hasSharedPermission(entry, subscriberScope, "use");
  }

  cloneSharedSkill(
    targetScope: LibraryScope,
    sourceSkillId: string,
    options: { readonly newName: string }
  ): StoredSkillDefinition {
    const entry = this.entries.get(sourceSkillId);
    if (!entry || !this.hasSharedPermission(entry, targetScope, "clone")) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill is not shared with clone permission.");
    }
    return this.createSkill(targetScope, {
      name: options.newName,
      description: entry.latest.description,
      kind: entry.latest.kind,
      inputs: [...entry.latest.inputs],
      outputs: [...entry.latest.outputs],
      steps: [...entry.latest.steps]
    });
  }
}

/**
 * Pluggable skill workflow processor invoked by Track A's common run engine (P09, P16, P17).
 * Enforces Active lifecycle, schema binding, recursion guards, per-step permission gates,
 * and shared rootTaskId budget accounting across nested Run Skill steps.
 */
export async function executeSkill(
  skill: StoredSkillDefinition,
  inputs: Readonly<Record<string, unknown>>,
  rootTaskId: string,
  context: SkillExecutionContext,
  internalState: { readonly callStack: readonly string[]; readonly depth: number } = {
    callStack: [],
    depth: 0
  }
): Promise<SkillExecutionResult> {
  if (skill.status !== "Active") {
    return {
      status: "blocked",
      rootTaskId,
      executedStepIds: [],
      blockedCode: "SKILL_NOT_ACTIVE",
      blockedReason: `Skill '${skill.skillId}' is in '${skill.status}' status and cannot execute.`
    };
  }

  if (internalState.callStack.includes(skill.skillId)) {
    return {
      status: "blocked",
      rootTaskId,
      executedStepIds: [],
      blockedCode: "SKILL_CYCLE_DETECTED",
      blockedReason: `Recursive skill invocation detected for '${skill.skillId}'.`
    };
  }

  if (internalState.depth > MAX_SKILL_NESTING_DEPTH) {
    return {
      status: "blocked",
      rootTaskId,
      executedStepIds: [],
      blockedCode: "NESTING_DEPTH_EXCEEDED",
      blockedReason: `Nested skill execution depth exceeds ${MAX_SKILL_NESTING_DEPTH}.`
    };
  }

  const check = validateSkill(skill, { providedInputs: inputs });
  if (!check.ok) {
    return {
      status: "blocked",
      rootTaskId,
      executedStepIds: [],
      blockedCode: check.code ?? "INVALID_INPUT",
      blockedReason: check.message ?? "Skill validation failed."
    };
  }

  const executedStepIds: string[] = [];
  const nextCallStack = [...internalState.callStack, skill.skillId];

  const runSteps = async (steps: readonly SkillStepBlock[]): Promise<SkillExecutionResult | null> => {
    for (const step of steps) {
      if (context.isStopped?.()) {
        return { status: "stopped", rootTaskId, executedStepIds };
      }

      const policy = context.checkStepPermission(step);
      if (policy === "Disabled") {
        return {
          status: "blocked",
          rootTaskId,
          executedStepIds,
          blockedCode: "ACTION_DISABLED",
          blockedReason: `Step '${step.id}' is disabled by effective policy.`
        };
      }
      if (policy === "Require approval") {
        return {
          status: "waiting_for_approval",
          rootTaskId,
          executedStepIds,
          pendingApprovalStepId: step.id
        };
      }

      const budget = context.consumeBudget(rootTaskId, step.id, 1);
      if (!budget.ok) {
        return {
          status: "budget_held",
          rootTaskId,
          executedStepIds,
          blockedCode: budget.code,
          blockedReason: `Root task '${rootTaskId}' budget exhausted at step '${step.id}'.`
        };
      }

      if (step.type === "Run Skill" && step.targetSkillId) {
        const nestedSkill = context.resolveSkill?.(step.targetSkillId);
        if (!nestedSkill) {
          return {
            status: "blocked",
            rootTaskId,
            executedStepIds,
            blockedCode: "NOT_AVAILABLE",
            blockedReason: `Nested skill '${step.targetSkillId}' is not available.`
          };
        }
        const nestedRes = await executeSkill(nestedSkill, {}, rootTaskId, context, {
          callStack: nextCallStack,
          depth: internalState.depth + 1
        });
        executedStepIds.push(...nestedRes.executedStepIds);
        if (nestedRes.status !== "completed") {
          return {
            ...nestedRes,
            executedStepIds
          };
        }
      }

      executedStepIds.push(step.id);

      if (step.children && step.children.length > 0) {
        const childStop = await runSteps(step.children);
        if (childStop) {
          return childStop;
        }
      }
    }
    return null;
  };

  const halted = await runSteps(skill.steps);
  if (halted) {
    return halted;
  }

  return {
    status: "completed",
    rootTaskId,
    executedStepIds
  };
}
