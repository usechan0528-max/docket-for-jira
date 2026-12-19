import { isDeepStrictEqual } from "node:util";
import { RunService } from "./worker.js";
import type {
  LibraryScope,
  SharePermission,
  ShareVisibility
} from "../domain/library/types.js";
import { scopeKey as libraryScopeKey } from "../domain/library/validation.js";
import type { ActionPolicyLevel } from "../domain/routing/types.js";
import type { BudgetLimit } from "../domain/budget.js";
import {
  advanceRun,
  initialLedger,
  runStatus,
  type Gate,
  type Job,
  type Ledger
} from "../domain/runs.js";
import {
  MAX_MOUNTED_SKILLS_PER_AGENT,
  SkillDomainError,
  detectSkillSuggestions,
  executeSkill,
  exportSkillToJson,
  exportSkillToMarkdown,
  extractSkillFromCompletedTask,
  importSkillFromJson,
  importSkillFromMarkdown,
  selectSkillCandidate,
  validateSkill,
  type CompletedTaskExtractionInput,
  type ProcedureOccurrence,
  type SkillCreationSuggestion,
  type SkillDefinitionInput,
  type SkillSelectionInput,
  type SkillSelectionSource,
  type SkillShareRecord,
  type SkillStepBlock,
  type SkillSubscription,
  type StoredSkillDefinition
} from "../domain/skills/index.js";
import type { RevisionStore, Scope } from "./storage.js";

const SKILLS_STATE_RESOURCE = "studio:skills:state:v1";
const SHARE_DIRECTORY_RESOURCE = "studio:skills:share-directory:v1";
const RUN_LEDGER_RESOURCE = "ledger";
const MAX_PROCEDURE_HISTORY = 1000;

interface PersistedSkillEntry {
  latest: StoredSkillDefinition;
  versions: Record<string, StoredSkillDefinition>;
  share: SkillShareRecord | null;
}

interface PersistedSkillsState {
  seq: number;
  skills: Record<string, PersistedSkillEntry>;
  mountedByAgent: Record<string, string[]>;
  subscriptions: Record<string, SkillSubscription>;
  procedureOccurrences: ProcedureOccurrence[];
}

interface ShareDirectoryEntry {
  ownerScope: LibraryScope;
  share: SkillShareRecord;
}

interface PersistedShareDirectory {
  entries: Record<string, ShareDirectoryEntry>;
}

class Unchanged<T> {
  constructor(readonly result: T) {}
}

function emptySkillsState(): PersistedSkillsState {
  return {
    seq: 0,
    skills: {},
    mountedByAgent: {},
    subscriptions: {},
    procedureOccurrences: []
  };
}

function emptyShareDirectory(): PersistedShareDirectory {
  return { entries: {} };
}

function toStorageScope(scope: LibraryScope): Scope {
  if (scope.scopeType === "personal") {
    return {
      installationId: scope.installationId,
      area: "personal",
      ownerId: scope.ownerAccountId
    };
  }
  return {
    installationId: scope.installationId,
    area: "project",
    projectId: scope.projectId
  };
}

function toExecutionScope(installationId: string): Scope {
  return { installationId, area: "execution" };
}

function collectSkillCalls(steps: readonly SkillStepBlock[], out: string[]): void {
  for (const step of steps) {
    if (step.type === "Run Skill" && step.targetSkillId) {
      out.push(step.targetSkillId);
    }
    if (step.children && step.children.length > 0) {
      collectSkillCalls(step.children, out);
    }
  }
}

function buildPersistedSkillGraph(
  skills: Readonly<Record<string, PersistedSkillEntry>>
): Map<string, readonly string[]> {
  const graph = new Map<string, readonly string[]>();
  for (const entry of Object.values(skills)) {
    const targets: string[] = [];
    collectSkillCalls(entry.latest.steps, targets);
    graph.set(entry.latest.skillId, targets);
  }
  return graph;
}

function hasSharedPermission(
  ownerScope: LibraryScope,
  share: SkillShareRecord | null | undefined,
  requesterScope: LibraryScope,
  perm: SharePermission
): boolean {
  if (!share || !share.active || !share.permissions.includes(perm)) {
    return false;
  }
  if (ownerScope.installationId !== requesterScope.installationId) {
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

export interface StudioSkillStoreOptions {
  readonly nowMs?: () => number;
}

export interface ExtractedStoredSkillDefinition extends StoredSkillDefinition {
  readonly extractedFromTaskId: string;
}

export interface RunSkillGuardedInput {
  readonly rootTaskId: string;
  readonly runId?: string;
  readonly taskId?: string;
  readonly parentTaskId?: string;
  readonly teamId?: string;
  readonly agentRunId?: string;
  readonly target?: string;
  readonly path?: readonly string[];
  readonly sourceRefs?: readonly string[];
  readonly inputVersion?: string;
  readonly deadline?: number;
  readonly now?: number;
  /** Direct skill ID (treated as explicit selection) when selection is not provided. */
  readonly skillId?: string;
  readonly selection?: SkillSelectionInput;
  /** Execute a pinned subscribed skill after re-verifying live share permission. */
  readonly subscriptionId?: string;
  /** Explicit user confirmation required before an agent_selection candidate may run. */
  readonly userConfirmed?: boolean;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly checkStepPermission?: (step: SkillStepBlock) => ActionPolicyLevel;
  readonly maxStepCost?: number;
  readonly actualStepCost?: number;
  readonly budgetLimits?: readonly BudgetLimit[];
  readonly safetyLimits?: Gate["safetyLimits"];
  readonly authorized?: boolean;
  readonly approvalValid?: boolean;
  readonly lowPriority?: boolean;
  readonly appEvent?: boolean;
  /** A supplied stop can only restrict execution. The installation ledger always governs admission. */
  readonly ledger?: Ledger;
}

export interface RunSkillGuardedResult {
  readonly status: "completed" | "waiting_for_approval" | "blocked" | "budget_held" | "stopped";
  readonly rootTaskId: string;
  readonly runId: string;
  readonly skillId: string | null;
  readonly matchedBy: SkillSelectionSource | null;
  readonly executedStepIds: readonly string[];
  readonly pendingApprovalStepId?: string;
  readonly blockedCode?: string;
  readonly blockedReason?: string;
  readonly runPhase: ReturnType<typeof runStatus>;
  readonly ledger: Ledger;
}

/**
 * Persistent Studio Skill Store backed by Track A's RevisionStore (P09, P16, P17).
 * Persists skill definitions, versions, mounted skill lists (<= 20 incl. deployment additions),
 * share grants, version-pinned subscriptions, 30d/3-repeat procedure occurrences, and
 * guards execution through both Track C executeSkill and Track A advanceRun.
 */
export class StudioSkillStore {
  private readonly nowMs: () => number;

  constructor(
    private readonly revisions: RevisionStore,
    options?: StudioSkillStoreOptions
  ) {
    this.nowMs = options?.nowMs ?? (() => Date.now());
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private async updateResource<T, R>(
    storageScope: Scope,
    resource: string,
    initial: T,
    reduce: (state: T) => { state: T; result: R }
  ): Promise<R> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.revisions.transition(storageScope, resource, initial, reduce);
      } catch (error) {
        if (error instanceof Unchanged) {
          return error.result;
        }
        if (
          attempt ||
          !(error instanceof Error) ||
          !(
            ("code" in error && error.code === "ER_DUP_ENTRY") ||
            error.message === "UNIQUE constraint failed: docket_state.record_key"
          )
        ) {
          throw error;
        }
      }
    }
  }

  private async readScopeState(scope: LibraryScope): Promise<PersistedSkillsState> {
    const row = await this.revisions.read<PersistedSkillsState>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE
    );
    return row?.value ?? emptySkillsState();
  }

  private async readShareDirectory(installationId: string): Promise<PersistedShareDirectory> {
    const row = await this.revisions.read<PersistedShareDirectory>(
      toExecutionScope(installationId),
      SHARE_DIRECTORY_RESOURCE
    );
    return row?.value ?? emptyShareDirectory();
  }

  async createSkill(
    scope: LibraryScope,
    input: Omit<SkillDefinitionInput, "skillId"> & { readonly skillId?: string }
  ): Promise<StoredSkillDefinition> {
    const now = this.nowIso();
    return this.updateResource<PersistedSkillsState, StoredSkillDefinition>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const skillId = input.skillId?.trim() || `skill-${nextSeq}`;
        const graph = buildPersistedSkillGraph(state.skills);
        const check = validateSkill({ ...input, skillId }, { skillGraph: graph });
        if (!check.ok) {
          throw new SkillDomainError(
            check.code ?? "INVALID_INPUT",
            check.message ?? "Invalid skill."
          );
        }

        const skill: StoredSkillDefinition = {
          ...input,
          executionGrantsApplied:false,
          skillId,
          scope,
          version: 1,
          publishedVersion: null,
          status: "Draft",
          createdAt: now,
          updatedAt: now
        };
        const nextState: PersistedSkillsState = {
          ...state,
          seq: nextSeq,
          skills: {
            ...state.skills,
            [skillId]: {
              latest: skill,
              versions: { "1": skill },
              share: null
            }
          }
        };
        return { state: nextState, result: skill };
      }
    );
  }

  async publishSkill(
    scope: LibraryScope,
    skillId: string,
    expectedVersion: number
  ): Promise<StoredSkillDefinition> {
    const now = this.nowIso();
    return this.updateResource<PersistedSkillsState, StoredSkillDefinition>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const entry = state.skills[skillId];
        if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(scope)) {
          throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
        }
        if (entry.latest.version !== expectedVersion) {
          throw new SkillDomainError("VERSION_CONFLICT", "Skill version mismatch.");
        }
        const graph = buildPersistedSkillGraph(state.skills);
        const check = validateSkill(entry.latest, { skillGraph: graph });
        if (!check.ok) {
          throw new SkillDomainError(
            check.code ?? "INVALID_INPUT",
            check.message ?? "Invalid skill."
          );
        }

        const published: StoredSkillDefinition = {
          ...entry.latest,
          status: "Active",
          publishedVersion: entry.latest.version,
          requiresOwnerReview: false,
          updatedAt: now
        };
        const nextEntry: PersistedSkillEntry = {
          ...entry,
          latest: published,
          versions: {
            ...entry.versions,
            [String(published.version)]: published
          }
        };
        return {
          state: {
            ...state,
            skills: {
              ...state.skills,
              [skillId]: nextEntry
            }
          },
          result: published
        };
      }
    );
  }

  async getSkill(scope: LibraryScope, skillId: string): Promise<StoredSkillDefinition> {
    const state = await this.readScopeState(scope);
    const entry = state.skills[skillId];
    if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(scope)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
    }
    return entry.latest;
  }

  async listSkills(scope: LibraryScope): Promise<readonly StoredSkillDefinition[]> {
    const state = await this.readScopeState(scope);
    const targetKey = libraryScopeKey(scope);
    return Object.values(state.skills)
      .map((entry) => entry.latest)
      .filter((skill) => libraryScopeKey(skill.scope) === targetKey);
  }

  async mountSkills(
    scope: LibraryScope,
    agentId: string,
    baseSkillIds: readonly string[],
    deploymentExtraSkillIds: readonly string[] = []
  ): Promise<readonly string[]> {
    const trimmedAgentId = agentId.trim();
    if (!trimmedAgentId) {
      throw new SkillDomainError("INVALID_INPUT", "Agent ID cannot be empty.");
    }
    const combined = [...new Set([...baseSkillIds, ...deploymentExtraSkillIds])];
    if (combined.length > MAX_MOUNTED_SKILLS_PER_AGENT) {
      throw new SkillDomainError(
        "SKILL_MOUNT_LIMIT_EXCEEDED",
        `Agent '${trimmedAgentId}' cannot mount more than ${MAX_MOUNTED_SKILLS_PER_AGENT} skills including deployment additions.`
      );
    }

    return this.updateResource<PersistedSkillsState, readonly string[]>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => ({
        state: {
          ...state,
          mountedByAgent: {
            ...state.mountedByAgent,
            [trimmedAgentId]: combined
          }
        },
        result: combined
      })
    );
  }

  async getMountedSkills(scope: LibraryScope, agentId: string): Promise<readonly string[]> {
    const state = await this.readScopeState(scope);
    return state.mountedByAgent[agentId] ?? [];
  }

  async shareSkill(
    ownerScope: LibraryScope,
    skillId: string,
    grant: {
      readonly visibility: ShareVisibility;
      readonly allowedAccountIds?: readonly string[];
      readonly allowedProjectIds?: readonly string[];
      readonly permissions: readonly SharePermission[];
    }
  ): Promise<SkillShareRecord> {
    const record: SkillShareRecord = {
      visibility: grant.visibility,
      allowedAccountIds: [...(grant.allowedAccountIds ?? [])],
      allowedProjectIds: [...(grant.allowedProjectIds ?? [])],
      permissions: [...new Set(grant.permissions)],
      active: grant.visibility !== "private"
    };

    await this.updateResource<PersistedSkillsState, SkillShareRecord>(
      toStorageScope(ownerScope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const entry = state.skills[skillId];
        if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(ownerScope)) {
          throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
        }
        return {
          state: {
            ...state,
            skills: {
              ...state.skills,
              [skillId]: { ...entry, share: record }
            }
          },
          result: record
        };
      }
    );

    await this.updateResource<PersistedShareDirectory, void>(
      toExecutionScope(ownerScope.installationId),
      SHARE_DIRECTORY_RESOURCE,
      emptyShareDirectory(),
      (dir) => {
        const existing = dir.entries[skillId];
        if (
          existing &&
          existing.share.active &&
          libraryScopeKey(existing.ownerScope) !== libraryScopeKey(ownerScope)
        ) {
          throw new SkillDomainError(
            "INVALID_INPUT",
            `Shared skill ID '${skillId}' is already owned by another scope.`
          );
        }
        if (!record.active) {
          const nextEntries = { ...dir.entries };
          if (
            existing &&
            libraryScopeKey(existing.ownerScope) === libraryScopeKey(ownerScope)
          ) {
            delete nextEntries[skillId];
          }
          return { state: { entries: nextEntries }, result: undefined };
        }
        return {
          state: {
            entries: {
              ...dir.entries,
              [skillId]: { ownerScope, share: record }
            }
          },
          result: undefined
        };
      }
    );

    return record;
  }

  async revokeShare(ownerScope: LibraryScope, skillId: string): Promise<void> {
    await this.updateResource<PersistedSkillsState, void>(
      toStorageScope(ownerScope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const entry = state.skills[skillId];
        if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(ownerScope)) {
          throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
        }
        if (!entry.share) {
          throw new Unchanged(undefined);
        }
        return {
          state: {
            ...state,
            skills: {
              ...state.skills,
              [skillId]: {
                ...entry,
                share: { ...entry.share, active: false }
              }
            }
          },
          result: undefined
        };
      }
    );

    await this.updateResource<PersistedShareDirectory, void>(
      toExecutionScope(ownerScope.installationId),
      SHARE_DIRECTORY_RESOURCE,
      emptyShareDirectory(),
      (dir) => {
        const existing = dir.entries[skillId];
        if (!existing || libraryScopeKey(existing.ownerScope) !== libraryScopeKey(ownerScope)) {
          throw new Unchanged(undefined);
        }
        return {
          state: {
            entries: {
              ...dir.entries,
              [skillId]: {
                ...existing,
                share: { ...existing.share, active: false }
              }
            }
          },
          result: undefined
        };
      }
    );
  }

  private async resolveSharedEntry(
    requesterScope: LibraryScope,
    skillId: string,
    permission: SharePermission
  ): Promise<{ ownerScope: LibraryScope; entry: PersistedSkillEntry } | null> {
    const dir = await this.readShareDirectory(requesterScope.installationId);
    const dirEntry = dir.entries[skillId];
    if (!dirEntry || !hasSharedPermission(dirEntry.ownerScope, dirEntry.share, requesterScope, permission)) {
      return null;
    }
    const ownerState = await this.readScopeState(dirEntry.ownerScope);
    const skillEntry = ownerState.skills[skillId];
    if (!skillEntry || !hasSharedPermission(dirEntry.ownerScope, skillEntry.share, requesterScope, permission)) {
      return null;
    }
    return { ownerScope: dirEntry.ownerScope, entry: skillEntry };
  }

  async subscribeSkill(
    subscriberScope: LibraryScope,
    skillId: string,
    options: { readonly pinnedVersion: number }
  ): Promise<SkillSubscription> {
    const shared = await this.resolveSharedEntry(subscriberScope, skillId, "use");
    if (!shared) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill is not shared for subscription.");
    }
    if (!shared.entry.versions[String(options.pinnedVersion)]) {
      throw new SkillDomainError(
        "NOT_AVAILABLE",
        `Skill version ${options.pinnedVersion} does not exist.`
      );
    }

    const now = this.nowIso();
    return this.updateResource<PersistedSkillsState, SkillSubscription>(
      toStorageScope(subscriberScope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const sub: SkillSubscription = {
          subscriptionId: `sub-${nextSeq}`,
          skillId,
          subscriberScope,
          pinnedVersion: options.pinnedVersion,
          subscribedAt: now
        };
        return {
          state: {
            ...state,
            seq: nextSeq,
            subscriptions: {
              ...state.subscriptions,
              [sub.subscriptionId]: sub
            }
          },
          result: sub
        };
      }
    );
  }

  async canExecuteSubscription(
    subscriberScope: LibraryScope,
    subscriptionId: string
  ): Promise<boolean> {
    const state = await this.readScopeState(subscriberScope);
    const sub = state.subscriptions[subscriptionId];
    if (!sub || libraryScopeKey(sub.subscriberScope) !== libraryScopeKey(subscriberScope)) {
      return false;
    }
    const shared = await this.resolveSharedEntry(subscriberScope, sub.skillId, "use");
    if (!shared) {
      return false;
    }
    return Boolean(shared.entry.versions[String(sub.pinnedVersion)]);
  }

  async cloneSharedSkill(
    targetScope: LibraryScope,
    sourceSkillId: string,
    options: { readonly newName: string; readonly skillId?: string }
  ): Promise<StoredSkillDefinition> {
    const shared = await this.resolveSharedEntry(targetScope, sourceSkillId, "clone");
    if (!shared) {
      throw new SkillDomainError(
        "NOT_AVAILABLE",
        "Skill is not shared with clone permission."
      );
    }
    const source = shared.entry.latest;
    return this.createSkill(targetScope, {
      skillId: options.skillId,
      name: options.newName,
      description: source.description,
      kind: source.kind,
      inputs: structuredClone([...source.inputs]),
      outputs: structuredClone([...source.outputs]),
      steps: structuredClone([...source.steps]),
      requiredPermissions: source.requiredPermissions ? [...source.requiredPermissions] : undefined
    });
  }

  async importSkill(
    scope: LibraryScope,
    format: "json" | "markdown",
    content: string,
    options?: { readonly skillId?: string }
  ): Promise<StoredSkillDefinition> {
    const now = this.nowIso();
    const parsed =
      format === "json"
        ? importSkillFromJson(content, scope, { nowIso: now, skillId: options?.skillId })
        : importSkillFromMarkdown(content, scope, { nowIso: now, skillId: options?.skillId });

    return this.updateResource<PersistedSkillsState, StoredSkillDefinition>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const skillId =
          options?.skillId?.trim() ||
          (state.skills[parsed.skillId] ? `${parsed.skillId}-${nextSeq}` : parsed.skillId);
        const imported: StoredSkillDefinition = {
          ...parsed,
          skillId,
          scope,
          version: 1,
          publishedVersion: null,
          status: "Draft",
          requiresOwnerReview: true,
          executionGrantsApplied: false,
          createdAt: now,
          updatedAt: now
        };
        const graph = buildPersistedSkillGraph(state.skills);
        const check = validateSkill(imported, { skillGraph: graph });
        if (!check.ok) {
          throw new SkillDomainError(
            check.code ?? "INVALID_INPUT",
            check.message ?? "Imported skill is invalid."
          );
        }
        return {
          state: {
            ...state,
            seq: nextSeq,
            skills: {
              ...state.skills,
              [skillId]: {
                latest: imported,
                versions: { "1": imported },
                share: null
              }
            }
          },
          result: imported
        };
      }
    );
  }

  async exportSkill(
    scope: LibraryScope,
    skillId: string,
    format: "json" | "markdown"
  ): Promise<string> {
    const skill = await this.getSkill(scope, skillId);
    if (format === "json") {
      return exportSkillToJson(skill as unknown as Record<string, unknown>);
    }
    return exportSkillToMarkdown(skill);
  }

  async extractFromCompletedTask(
    scope: LibraryScope,
    taskInput: CompletedTaskExtractionInput
  ): Promise<ExtractedStoredSkillDefinition> {
    const draft = extractSkillFromCompletedTask(taskInput);
    const now = this.nowIso();

    return this.updateResource<PersistedSkillsState, ExtractedStoredSkillDefinition>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const graph = buildPersistedSkillGraph(state.skills);
        const check = validateSkill(draft, { skillGraph: graph });
        if (!check.ok) {
          throw new SkillDomainError(
            check.code ?? "INVALID_INPUT",
            check.message ?? "Extracted skill draft is invalid."
          );
        }

        const stored: ExtractedStoredSkillDefinition = {
          skillId: draft.skillId,
          name: draft.name,
          description: draft.description,
          kind: draft.kind,
          inputs: draft.inputs,
          outputs: draft.outputs,
          steps: draft.steps,
          scope,
          version: 1,
          publishedVersion: null,
          status: "Draft",
          requiresOwnerReview: true,
          executionGrantsApplied: false,
          extractedFromTaskId: draft.extractedFromTaskId,
          createdAt: now,
          updatedAt: now
        };
        return {
          state: {
            ...state,
            seq: nextSeq,
            skills: {
              ...state.skills,
              [stored.skillId]: {
                latest: stored,
                versions: { "1": stored },
                share: null
              }
            }
          },
          result: stored
        };
      }
    );
  }

  async recordProcedureAndDetectSuggestions(
    scope: LibraryScope,
    procedureKey: string,
    nowMs: number = this.nowMs(),
    options?: { readonly minRepeats?: number }
  ): Promise<readonly SkillCreationSuggestion[]> {
    const trimmedKey = procedureKey.trim();
    if (!trimmedKey) {
      throw new SkillDomainError("INVALID_INPUT", "Procedure key cannot be empty.");
    }
    return this.updateResource<PersistedSkillsState, readonly SkillCreationSuggestion[]>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextOccurrences: ProcedureOccurrence[] = [
          ...state.procedureOccurrences,
          { procedureKey: trimmedKey, occurredAtMs: nowMs }
        ].slice(-MAX_PROCEDURE_HISTORY);
        const suggestions = detectSkillSuggestions(nextOccurrences, {
          nowMs,
          minRepeats: options?.minRepeats
        });
        return {
          state: {
            ...state,
            procedureOccurrences: nextOccurrences
          },
          result: suggestions
        };
      }
    );
  }

  async getRunLedger(installationId: string): Promise<Ledger> {
    const row = await this.revisions.read<Ledger>(
      toExecutionScope(installationId),
      RUN_LEDGER_RESOURCE
    );
    return row?.value ?? initialLedger();
  }

  async setEmergencyStop(
    installationId: string,
    stopped: boolean,
    options?: { readonly authorized?: boolean; readonly now?: number }
  ): Promise<Ledger> {
    // Trusted server-only adapter. Never bind this method directly to a bridge.
    const runs = new RunService(this.revisions, installationId, async () => { throw Error("NOT_AVAILABLE"); },
      () => Promise.resolve(null), () => options?.now ?? this.nowMs(),
      async () => ({current: () => options?.authorized === true}));
    const {stopEpoch} = await runs.safetyStatus();
    if (stopped) await runs.emergencyStop(stopEpoch);
    else await runs.resume(stopEpoch);
    return this.getRunLedger(installationId);
  }

  async runSkillGuarded(
    scope: LibraryScope,
    input: RunSkillGuardedInput
  ): Promise<RunSkillGuardedResult> {
    const scopeState = await this.readScopeState(scope);
    const now = input.now ?? this.nowMs();
    const runId = input.runId?.trim() || `skill-run-${input.rootTaskId}-${now}`;
    const original = await this.getRunLedger(scope.installationId);
    let ledger = original;
    // executeSkill is a local interpreter. Its callbacks never dispatch external
    // operations. Publish the simulated steps and their cost in one fenced CAS.
    const persistLedger = (next: Ledger) => this.updateResource<Ledger, Ledger>(
      toExecutionScope(scope.installationId), RUN_LEDGER_RESOURCE, initialLedger(), current => {
        if (!isDeepStrictEqual(current, original)) throw Error("VERSION_CONFLICT");
        return {state:next, result:next};
      });

    let skill: StoredSkillDefinition | undefined;
    let matchedBy: SkillSelectionSource | null = null;
    let selectedSkillId: string | null = null;

    if (input.subscriptionId) {
      const sub = scopeState.subscriptions[input.subscriptionId];
      if (!sub || libraryScopeKey(sub.subscriberScope) !== libraryScopeKey(scope)) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: null,
          matchedBy: "explicit",
          executedStepIds: [],
          blockedCode: "SUBSCRIPTION_REVOKED",
          blockedReason: "Subscription is not available or has been revoked.",
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }
      const shared = await this.resolveSharedEntry(scope, sub.skillId, "use");
      if (!shared) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: sub.skillId,
          matchedBy: "explicit",
          executedStepIds: [],
          blockedCode: "SUBSCRIPTION_REVOKED",
          blockedReason: `Share grant for skill '${sub.skillId}' has been revoked.`,
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }
      const pinned = shared.entry.versions[String(sub.pinnedVersion)];
      if (!pinned) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: sub.skillId,
          matchedBy: "explicit",
          executedStepIds: [],
          blockedCode: "NOT_AVAILABLE",
          blockedReason: `Pinned version ${sub.pinnedVersion} is unavailable.`,
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }
      skill = pinned;
      selectedSkillId = pinned.skillId;
      matchedBy = "explicit";
    } else {
      const selectionInput: SkillSelectionInput = input.selection
        ? {
            ...input.selection,
            explicitSkillId: input.selection.explicitSkillId ?? input.skillId
          }
        : { explicitSkillId: input.skillId };

      const decision = selectSkillCandidate(selectionInput);
      selectedSkillId = decision.skillId;
      matchedBy = decision.matchedBy;

      if (!decision.skillId) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: null,
          matchedBy: null,
          executedStepIds: [],
          blockedCode: "NO_SKILL_SELECTED",
          blockedReason: "No skill candidate was selected for execution.",
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }

      if (!decision.autoExecuteAllowed && !input.userConfirmed) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: decision.skillId,
          matchedBy: decision.matchedBy,
          executedStepIds: [],
          blockedCode: "AUTO_EXECUTE_FORBIDDEN",
          blockedReason:
            "Agent-selected skill requires explicit user confirmation before execution.",
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }

      skill = scopeState.skills[decision.skillId]?.latest;
      if (!skill) {
        return {
          status: "blocked",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: decision.skillId,
          matchedBy: decision.matchedBy,
          executedStepIds: [],
          blockedCode: "NOT_AVAILABLE",
          blockedReason: `Skill '${decision.skillId}' not found.`,
          runPhase: runStatus(ledger, runId),
          ledger
        };
      }
    }

    if (skill.status !== "Active") {
      return {
        status: "blocked",
        rootTaskId: input.rootTaskId,
        runId,
        skillId: skill.skillId,
        matchedBy,
        executedStepIds: [],
        blockedCode: "SKILL_NOT_ACTIVE",
        blockedReason: `Skill '${skill.skillId}' is in '${skill.status}' status and cannot execute.`,
        runPhase: runStatus(ledger, runId),
        ledger
      };
    }

    if (ledger.safety.stopped || input.ledger?.safety.stopped) {
      return {
        status: "stopped",
        rootTaskId: input.rootTaskId,
        runId,
        skillId: skill.skillId,
        matchedBy,
        executedStepIds: [],
        blockedCode: "STOPPED",
        blockedReason: "Emergency stop is active; execution halted immediately.",
        runPhase: runStatus(ledger, runId),
        ledger
      };
    }

    const existingRoot = ledger.jobs.find((job) => job.rootTaskId === input.rootTaskId);
    const target = input.target?.trim() || "skill-runner";
    const path = input.path && input.path.length > 0 ? [...input.path] : [target];
    const teamId = input.teamId?.trim() || existingRoot?.teamId || libraryScopeKey(scope);
    const taskId = input.taskId?.trim() || input.rootTaskId;
    const agentRunId = input.agentRunId?.trim() || `${runId}:agent`;
    const inputVersion = input.inputVersion?.trim() || `${skill.skillId}@v${skill.version}`;
    const sourceRefs =
      input.sourceRefs && input.sourceRefs.length > 0
        ? [...input.sourceRefs]
        : [`skill:${skill.skillId}@v${skill.version}`];
    const deadline = input.deadline ?? existingRoot?.deadline ?? now + 60_000;
    const maxStepCost = input.maxStepCost ?? 1;
    const actualStepCost = input.actualStepCost ?? maxStepCost;
    const budgetLimits: BudgetLimit[] = input.budgetLimits
      ? [...input.budgetLimits]
      : [
          { scope: "installation", period: "day", cost: 100_000, calls: 10_000 },
          { scope: `root:${input.rootTaskId}`, period: "lifetime", cost: 10_000, calls: 40 }
        ];

    const stepGate: Gate = {
      area: scope.scopeType === "personal"
        ? {kind:"personal", installationId:scope.installationId, ownerAccountId:scope.ownerAccountId}
        : {kind:"project", installationId:scope.installationId, projectId:scope.projectId},
      now,
      authorized: input.authorized ?? true,
      approvalValid: input.approvalValid ?? true,
      inputVersion,
      limits: budgetLimits,
      maxCost: maxStepCost,
      lowPriority: input.lowPriority,
      appEvent: input.appEvent,
      safetyLimits: input.safetyLimits
    };

    // Nested steps already share one interpreter invocation. A new request
    // must not append steps to a completed, paused or interrupted run.
    if (ledger.jobs.some(job => job.runId === runId)) {
      return {
        status:"blocked", rootTaskId:input.rootTaskId, runId, skillId:skill.skillId, matchedBy,
        executedStepIds:[], blockedCode:"NOT_AVAILABLE", blockedReason:"This run is unavailable.",
        runPhase:runStatus(initialLedger(),runId), ledger
      };
    }
    let stepSeq = 0;
    let gateFailure:
      | { readonly kind: "stopped" | "budget" | "blocked"; readonly code: string; readonly message: string }
      | null = null;

    const buildJob = (stepId: string, seq: number): Job => ({
      rootTaskId: input.rootTaskId,
      taskId,
      ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
      runId,
      agentRunId,
      skillRunId: `${runId}:${skill.skillId}`,
      teamId,
      callId: `${runId}:${seq}:${stepId}`,
      action: `skill:${seq}:${stepId}`,
      target,
      inputVersion,
      path,
      sourceRefs,
      deadline,
      stopEpoch: ledger.safety.stopEpoch,
      kind: "tool"
    });

    const permissionCheck = input.checkStepPermission ?? (() => "Automatic" as const);

    const execResult = await executeSkill(
      skill,
      input.inputs ?? {},
      input.rootTaskId,
      {
        resolveSkill: (nestedSkillId) => scopeState.skills[nestedSkillId]?.latest,
        isStopped: () => ledger.safety.stopped,
        checkStepPermission: (step) => {
          const policy = permissionCheck(step);
          if (policy === "Require approval" && !ledger.safety.stopped && stepGate.authorized) {
            stepSeq += 1;
            const heldJob = buildJob(step.id, stepSeq);
            try {
              const queued = advanceRun(ledger, { type: "enqueue", job: heldJob }, stepGate);
              ledger = advanceRun(
                queued,
                { type: "hold", callId: heldJob.callId, phase: "waiting-approval" },
                stepGate
              );
            } catch {
              // Preserve existing ledger if holding fails due to an active safety boundary.
            }
          }
          return policy;
        },
        consumeBudget: (rootTaskId, stepId, _estimatedCents) => {
          stepSeq += 1;
          const job = buildJob(stepId, stepSeq);
          let queued: Ledger;
          try {
            queued = advanceRun(ledger, { type: "enqueue", job }, stepGate);
          } catch (err) {
            const code = err instanceof Error ? err.message : "BLOCKED";
            gateFailure = {
              kind: code === "STOPPED" ? "stopped" : "blocked",
              code,
              message: `Safety gate rejected step '${stepId}' for root task '${rootTaskId}': ${code}.`
            };
            return { ok: false, code: "BUDGET_HELD" };
          }

          let started: Ledger;
          try {
            started = advanceRun(queued, { type: "start", callId: job.callId }, stepGate);
          } catch (err) {
            const code = err instanceof Error ? err.message : "BUDGET_EXHAUSTED";
            if (
              code === "BUDGET_EXHAUSTED" ||
              code === "LOW_PRIORITY_HELD" ||
              code === "UNPRICED" ||
              code === "MISSING_SCOPE"
            ) {
              try {
                ledger = advanceRun(
                  queued,
                  { type: "hold", callId: job.callId, phase: "paused" },
                  stepGate
                );
              } catch {
                ledger = queued;
              }
              gateFailure = {
                kind: "budget",
                code,
                message: `Budget gate held step '${stepId}' for root task '${rootTaskId}': ${code}.`
              };
            } else if (code === "STOPPED") {
              gateFailure = {
                kind: "stopped",
                code,
                message: `Emergency stop halted step '${stepId}'.`
              };
            } else {
              gateFailure = {
                kind: "blocked",
                code,
                message: `Execution gate blocked step '${stepId}': ${code}.`
              };
            }
            return { ok: false, code: "BUDGET_HELD" };
          }

          ledger = advanceRun(
            started,
            {
              type: "finish",
              callId: job.callId,
              cost: actualStepCost,
              result: {
                conclusion: `Completed step ${stepId} for ${skill.skillId}`,
                uncertainty: "Bounded to step inputs",
                nextAction: "Continue skill workflow",
                sourceIds: sourceRefs
              }
            },
            stepGate
          );
          return { ok: true };
        }
      }
    );

    const savedLedger = await persistLedger(ledger);
    const phase = runStatus(savedLedger, runId);

    const failure = gateFailure as {
      readonly kind: "stopped" | "budget" | "blocked";
      readonly code: string;
      readonly message: string;
    } | null;

    if (failure) {
      if (failure.kind === "stopped") {
        return {
          status: "stopped",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: skill.skillId,
          matchedBy,
          executedStepIds: execResult.executedStepIds,
          blockedCode: failure.code,
          blockedReason: failure.message,
          runPhase: phase,
          ledger: savedLedger
        };
      }
      if (failure.kind === "budget") {
        return {
          status: "budget_held",
          rootTaskId: input.rootTaskId,
          runId,
          skillId: skill.skillId,
          matchedBy,
          executedStepIds: execResult.executedStepIds,
          blockedCode: failure.code,
          blockedReason: failure.message,
          runPhase: phase,
          ledger: savedLedger
        };
      }
      return {
        status: "blocked",
        rootTaskId: input.rootTaskId,
        runId,
        skillId: skill.skillId,
        matchedBy,
        executedStepIds: execResult.executedStepIds,
        blockedCode: failure.code,
        blockedReason: failure.message,
        runPhase: phase,
        ledger: savedLedger
      };
    }

    return {
      status: execResult.status,
      rootTaskId: execResult.rootTaskId,
      runId,
      skillId: skill.skillId,
      matchedBy,
      executedStepIds: execResult.executedStepIds,
      pendingApprovalStepId: execResult.pendingApprovalStepId,
      blockedCode:
        execResult.status === "stopped"
          ? (execResult.blockedCode ?? "STOPPED")
          : execResult.blockedCode,
      blockedReason: execResult.blockedReason,
      runPhase: phase,
      ledger: savedLedger
    };
  }
}
