import { createHash } from "node:crypto";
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
  type SharedSkillOffer,
  type SkillMountAgent,
  type SkillMountView,
  type SkillShareRecord,
  type SkillStepBlock,
  type SkillSubscriptionView,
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
  /** Suggestion key to the time it may be offered again. Only the key is kept, never task text. */
  dismissedSuggestions?: Record<string, number>;
}

interface ShareDirectoryEntry {
  ownerScope: LibraryScope;
  share: SkillShareRecord;
  /** Absent on older entries, which were keyed by the bare skill ID. */
  skillId?: string;
}

/** Opaque per-owner share reference. Local skill IDs repeat across owners and are never a directory key. */
function shareKey(ownerScope: LibraryScope, skillId: string): string {
  return "shr-" + createHash("sha256").update(libraryScopeKey(ownerScope) + "\n" + skillId).digest("hex").slice(0, 32);
}

function mountView(agent: SkillMountAgent, mounted: readonly string[]): SkillMountView {
  return {
    agentId: agent.agentId,
    name: agent.name,
    mounted,
    effectiveCount: new Set([...agent.baseSkills, ...agent.deploymentExtras, ...mounted]).size,
    limit: MAX_MOUNTED_SKILLS_PER_AGENT
  };
}

function requesterFor(scope: LibraryScope, viaProjectId?: string): LibraryScope {
  return viaProjectId ? { scopeType: "shared", installationId: scope.installationId, projectId: viaProjectId } : scope;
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
  /** Current project access of the caller, checked live. Required to run a project-offered subscription. */
  readonly hasProjectAccess?: (projectId: string) => Promise<boolean>;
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
    input: Omit<SkillDefinitionInput, "skillId"> & { readonly skillId?: string },
    options?: { readonly requiresOwnerReview?: boolean }
  ): Promise<StoredSkillDefinition> {
    const now = this.nowIso();
    return this.updateResource<PersistedSkillsState, StoredSkillDefinition>(
      toStorageScope(scope),
      SKILLS_STATE_RESOURCE,
      emptySkillsState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const skillId = input.skillId?.trim() || `skill-${nextSeq}`;
        // A new skill never replaces an existing one, whatever ID the caller supplies.
        if (state.skills[skillId]) {
          throw new SkillDomainError("INVALID_INPUT", "A skill with this ID already exists.");
        }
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
          ...(options?.requiresOwnerReview ? { requiresOwnerReview: true } : {}),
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

  /**
   * The version of each skill that runs: the published one. While its owner edits a newer draft,
   * the published version keeps running. Skills that were never published are left out.
   */
  async listPublishedSkills(scope: LibraryScope): Promise<readonly StoredSkillDefinition[]> {
    const state = await this.readScopeState(scope);
    const targetKey = libraryScopeKey(scope);
    return Object.values(state.skills)
      .filter((entry) => libraryScopeKey(entry.latest.scope) === targetKey && entry.latest.publishedVersion !== null)
      .flatMap((entry) => {
        if (entry.latest.status === "Active") return [entry.latest];
        const published = entry.latest.status === "Draft" ? entry.versions[String(entry.latest.publishedVersion)] : undefined;
        return published ? [published] : [];
      });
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
        const nextEntries = { ...dir.entries };
        // Replace only this owner's older entry, which was keyed by the bare skill ID.
        const legacy = nextEntries[skillId];
        if (legacy && !legacy.skillId && libraryScopeKey(legacy.ownerScope) === libraryScopeKey(ownerScope)) {
          delete nextEntries[skillId];
        }
        const key = shareKey(ownerScope, skillId);
        if (record.active) nextEntries[key] = { ownerScope, skillId, share: record };
        else delete nextEntries[key];
        return { state: { entries: nextEntries }, result: undefined };
      }
    );

    return record;
  }

  /** Saves an edit as the next draft version. The published version stays in use until the draft is published. */
  async updateSkill(
    scope: LibraryScope,
    skillId: string,
    expectedVersion: number,
    input: Omit<SkillDefinitionInput, "skillId">
  ): Promise<StoredSkillDefinition> {
    const now = this.nowIso();
    return this.updateResource<PersistedSkillsState, StoredSkillDefinition>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => {
        const entry = state.skills[skillId];
        if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(scope)) {
          throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
        }
        if (entry.latest.version !== expectedVersion) {
          throw new SkillDomainError("VERSION_CONFLICT", "Skill version mismatch.");
        }
        const check = validateSkill({ ...input, skillId }, { skillGraph: buildPersistedSkillGraph(state.skills) });
        if (!check.ok) {
          throw new SkillDomainError(check.code ?? "INVALID_INPUT", check.message ?? "Invalid skill.");
        }
        // Every edit is a new version. Stored versions are never rewritten.
        const version = entry.latest.version + 1;
        const updated: StoredSkillDefinition = {
          ...input,
          skillId,
          scope,
          version,
          publishedVersion: entry.latest.publishedVersion,
          status: "Draft",
          executionGrantsApplied: false,
          createdAt: entry.latest.createdAt,
          updatedAt: now
        };
        return {
          state: { ...state, skills: { ...state.skills, [skillId]: {
            ...entry, latest: updated, versions: { ...entry.versions, [String(version)]: updated }
          } } },
          result: updated
        };
      });
  }

  /** Removes the skill, its mounts and its share. Subscribers lose it at once; independent clones remain. */
  async deleteSkill(scope: LibraryScope, skillId: string, expectedVersion: number): Promise<void> {
    await this.updateResource<PersistedSkillsState, void>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => {
        const entry = state.skills[skillId];
        if (!entry || libraryScopeKey(entry.latest.scope) !== libraryScopeKey(scope)) {
          throw new SkillDomainError("NOT_AVAILABLE", "Skill not found.");
        }
        if (entry.latest.version !== expectedVersion) {
          throw new SkillDomainError("VERSION_CONFLICT", "Skill version mismatch.");
        }
        const callers = [...buildPersistedSkillGraph(state.skills)]
          .filter(([caller, targets]) => caller !== skillId && targets.includes(skillId));
        if (callers.length > 0) {
          throw new SkillDomainError("INVALID_INPUT", "Another skill runs this skill. Remove that step first.");
        }
        const skills = { ...state.skills };
        delete skills[skillId];
        const mountedByAgent = Object.fromEntries(Object.entries(state.mountedByAgent)
          .map(([agentId, ids]) => [agentId, ids.filter((id) => id !== skillId)]));
        return { state: { ...state, skills, mountedByAgent }, result: undefined };
      });
    await this.updateResource<PersistedShareDirectory, void>(
      toExecutionScope(scope.installationId), SHARE_DIRECTORY_RESOURCE, emptyShareDirectory(), (dir) => {
        const nextEntries = { ...dir.entries };
        const legacy = nextEntries[skillId];
        const key = shareKey(scope, skillId);
        const ownsLegacy = legacy && !legacy.skillId && libraryScopeKey(legacy.ownerScope) === libraryScopeKey(scope);
        if (!ownsLegacy && !nextEntries[key]) throw new Unchanged(undefined);
        if (ownsLegacy) delete nextEntries[skillId];
        delete nextEntries[key];
        return { state: { entries: nextEntries }, result: undefined };
      });
  }

  /**
   * Equips one skill on exactly the listed agents. Each agent may carry at most 20 skills,
   * counting its definition's own skills and deployment additions. A refusal changes nothing.
   */
  async setSkillMounts(
    scope: LibraryScope,
    skillRef: string,
    agentIds: readonly string[],
    agents: readonly SkillMountAgent[]
  ): Promise<readonly SkillMountView[]> {
    const known = new Set(agents.map((agent) => agent.agentId));
    if (agentIds.some((id) => !known.has(id))) {
      throw new SkillDomainError("NOT_AVAILABLE", "Agent not found.");
    }
    return this.updateResource<PersistedSkillsState, readonly SkillMountView[]>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => {
        const own = state.skills[skillRef];
        const usable = own ? own.latest.publishedVersion !== null : Boolean(state.subscriptions[skillRef]);
        if (!usable && agentIds.length > 0) {
          throw new SkillDomainError("NOT_AVAILABLE", "Only a published or subscribed skill can be equipped.");
        }
        const mountedByAgent = { ...state.mountedByAgent };
        for (const agent of agents) {
          const current = mountedByAgent[agent.agentId] ?? [];
          const selected = agentIds.includes(agent.agentId);
          const next = selected ? [...new Set([...current, skillRef])] : current.filter((id) => id !== skillRef);
          if (selected && mountView(agent, next).effectiveCount > MAX_MOUNTED_SKILLS_PER_AGENT) {
            throw new SkillDomainError(
              "SKILL_MOUNT_LIMIT_EXCEEDED",
              `Agent '${agent.name}' cannot carry more than ${MAX_MOUNTED_SKILLS_PER_AGENT} skills including deployment additions.`
            );
          }
          mountedByAgent[agent.agentId] = next;
        }
        return { state: { ...state, mountedByAgent }, result: agents.map((agent) => mountView(agent, mountedByAgent[agent.agentId] ?? [])) };
      });
  }

  async listSkillMounts(scope: LibraryScope, agents: readonly SkillMountAgent[]): Promise<readonly SkillMountView[]> {
    const state = await this.readScopeState(scope);
    return agents.map((agent) => mountView(agent, state.mountedByAgent[agent.agentId] ?? []));
  }

  /** Skills currently offered to the caller: directly, or through a project the caller can see right now. */
  async listSharedOffers(requesterScope: LibraryScope, viaProjectId?: string): Promise<readonly SharedSkillOffer[]> {
    const requester = requesterFor(requesterScope, viaProjectId);
    const dir = await this.readShareDirectory(requesterScope.installationId);
    const offers: SharedSkillOffer[] = [];
    for (const [key, listed] of Object.entries(dir.entries)) {
      if (libraryScopeKey(listed.ownerScope) === libraryScopeKey(requesterScope)) continue;
      const shared = await this.resolveSharedEntry(requester, key, "use")
        ?? await this.resolveSharedEntry(requester, key, "clone");
      const version = shared?.entry.latest.publishedVersion;
      const live = version ? shared.entry.versions[String(version)] : undefined;
      if (!shared || !live || !shared.entry.share) continue;
      offers.push({
        shareId: key, name: live.name, kind: live.kind, description: live.description ?? "",
        latestVersion: live.version,
        permissions: shared.entry.share.permissions.filter((perm) => perm !== "edit"),
        via: viaProjectId ? "project" : "member", ...(viaProjectId ? { projectId: viaProjectId } : {})
      });
    }
    return offers;
  }

  async listSubscriptions(
    scope: LibraryScope,
    hasProjectAccess: (projectId: string) => Promise<boolean>
  ): Promise<readonly SkillSubscriptionView[]> {
    const state = await this.readScopeState(scope);
    const views: SkillSubscriptionView[] = [];
    for (const sub of Object.values(state.subscriptions)) {
      if (libraryScopeKey(sub.subscriberScope) !== libraryScopeKey(scope)) continue;
      const allowed = !sub.viaProjectId || await hasProjectAccess(sub.viaProjectId) === true;
      const shared = allowed
        ? await this.resolveSharedEntry(requesterFor(scope, sub.viaProjectId), sub.shareId ?? sub.skillId, "use") : null;
      const pinned = shared?.entry.versions[String(sub.pinnedVersion)];
      const latestVersion = shared?.entry.latest.publishedVersion ?? null;
      // Once the grant is gone, nothing derived from the skill is shown, not even its name.
      views.push(!shared || !pinned || latestVersion === null
        ? { subscriptionId: sub.subscriptionId, name: null, pinnedVersion: sub.pinnedVersion, latestVersion: null, state: "revoked" }
        : { subscriptionId: sub.subscriptionId, name: pinned.name, pinnedVersion: sub.pinnedVersion, latestVersion,
            state: latestVersion > sub.pinnedVersion ? "update_available" : "current" });
    }
    return views;
  }

  /** Moves a subscription to another published version after the subscriber reviewed it. Never automatic. */
  async repinSubscription(
    scope: LibraryScope,
    subscriptionId: string,
    version: number,
    hasProjectAccess: (projectId: string) => Promise<boolean>
  ): Promise<SkillSubscription> {
    const current = (await this.readScopeState(scope)).subscriptions[subscriptionId];
    if (!current || libraryScopeKey(current.subscriberScope) !== libraryScopeKey(scope) ||
        (current.viaProjectId && await hasProjectAccess(current.viaProjectId) !== true)) {
      throw new SkillDomainError("NOT_AVAILABLE", "Subscription not found.");
    }
    const shared = await this.resolveSharedEntry(
      requesterFor(scope, current.viaProjectId), current.shareId ?? current.skillId, "use");
    if (shared?.entry.versions[String(version)]?.status !== "Active") {
      throw new SkillDomainError("NOT_AVAILABLE", "That version is not available.");
    }
    return this.updateResource<PersistedSkillsState, SkillSubscription>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => {
        const sub = state.subscriptions[subscriptionId];
        if (!sub) throw new SkillDomainError("NOT_AVAILABLE", "Subscription not found.");
        const next = { ...sub, pinnedVersion: version };
        return { state: { ...state, subscriptions: { ...state.subscriptions, [subscriptionId]: next } }, result: next };
      });
  }

  async unsubscribe(scope: LibraryScope, subscriptionId: string): Promise<void> {
    await this.updateResource<PersistedSkillsState, void>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => {
        if (!state.subscriptions[subscriptionId]) throw new SkillDomainError("NOT_AVAILABLE", "Subscription not found.");
        const subscriptions = { ...state.subscriptions };
        delete subscriptions[subscriptionId];
        const mountedByAgent = Object.fromEntries(Object.entries(state.mountedByAgent)
          .map(([agentId, ids]) => [agentId, ids.filter((id) => id !== subscriptionId)]));
        return { state: { ...state, subscriptions, mountedByAgent }, result: undefined };
      });
  }

  async dismissedSuggestionKeys(scope: LibraryScope): Promise<ReadonlySet<string>> {
    const now = this.nowMs();
    const dismissed = (await this.readScopeState(scope)).dismissedSuggestions ?? {};
    return new Set(Object.entries(dismissed).filter(([, until]) => until > now).map(([key]) => key));
  }

  /** Hides a suggestion for 30 days. Accepting one hides it the same way once its draft exists. */
  async dismissSuggestion(scope: LibraryScope, key: string): Promise<void> {
    const until = this.nowMs() + 30 * 24 * 60 * 60 * 1000;
    await this.updateResource<PersistedSkillsState, void>(
      toStorageScope(scope), SKILLS_STATE_RESOURCE, emptySkillsState(), (state) => ({
        state: { ...state, dismissedSuggestions: { ...Object.fromEntries(
          Object.entries(state.dismissedSuggestions ?? {}).filter(([, at]) => at > this.nowMs())), [key]: until } },
        result: undefined
      }));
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
        const keys = [shareKey(ownerScope, skillId), skillId].filter((key) => {
          const existing = dir.entries[key];
          return existing && existing.share.active &&
            libraryScopeKey(existing.ownerScope) === libraryScopeKey(ownerScope);
        });
        if (keys.length === 0) {
          throw new Unchanged(undefined);
        }
        const nextEntries = { ...dir.entries };
        for (const key of keys) {
          const existing = nextEntries[key]!;
          nextEntries[key] = { ...existing, share: { ...existing.share, active: false } };
        }
        return { state: { entries: nextEntries }, result: undefined };
      }
    );
  }

  /**
   * Resolves a share by its opaque reference, or by the owner's skill ID for older callers.
   * Both the directory and the owner's own record must still grant the permission.
   */
  private async resolveSharedEntry(
    requesterScope: LibraryScope,
    reference: string,
    permission: SharePermission
  ): Promise<{ ownerScope: LibraryScope; entry: PersistedSkillEntry; shareId: string } | null> {
    const dir = await this.readShareDirectory(requesterScope.installationId);
    // A bare skill ID is only accepted while it names one share. Two owners can hold the same ID.
    if (!dir.entries[reference] && Object.values(dir.entries).filter(e => e.skillId === reference &&
        hasSharedPermission(e.ownerScope, e.share, requesterScope, permission)).length > 1) return null;
    for (const [key, dirEntry] of Object.entries(dir.entries)) {
      const skillId = dirEntry.skillId ?? key;
      if (key !== reference && skillId !== reference) continue;
      if (!hasSharedPermission(dirEntry.ownerScope, dirEntry.share, requesterScope, permission)) continue;
      const ownerState = await this.readScopeState(dirEntry.ownerScope);
      const skillEntry = ownerState.skills[skillId];
      if (!skillEntry || !hasSharedPermission(dirEntry.ownerScope, skillEntry.share, requesterScope, permission)) {
        continue;
      }
      return { ownerScope: dirEntry.ownerScope, entry: skillEntry, shareId: key };
    }
    return null;
  }

  async subscribeSkill(
    subscriberScope: LibraryScope,
    skillId: string,
    options: { readonly pinnedVersion: number; readonly viaProjectId?: string }
  ): Promise<SkillSubscription> {
    const shared = await this.resolveSharedEntry(requesterFor(subscriberScope, options.viaProjectId), skillId, "use");
    if (!shared) {
      throw new SkillDomainError("NOT_AVAILABLE", "Skill is not shared for subscription.");
    }
    // Only a published version can be pinned. An owner's unpublished draft is never exposed.
    if (shared.entry.versions[String(options.pinnedVersion)]?.status !== "Active") {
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
          skillId: shared.entry.latest.skillId,
          subscriberScope,
          pinnedVersion: options.pinnedVersion,
          subscribedAt: now,
          shareId: shared.shareId,
          ...(options.viaProjectId ? { viaProjectId: options.viaProjectId } : {})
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

  /**
   * The pinned version of a subscribed skill, read through the live share grant. Null once the share,
   * the pinned version or (for a project offer) the caller's project access is gone. Used by a run.
   */
  async resolveSubscribedSkill(
    subscriberScope: LibraryScope,
    subscriptionId: string,
    hasProjectAccess: (projectId: string) => Promise<boolean>
  ): Promise<StoredSkillDefinition | null> {
    const sub = (await this.readScopeState(subscriberScope)).subscriptions[subscriptionId];
    if (!sub || libraryScopeKey(sub.subscriberScope) !== libraryScopeKey(subscriberScope)) return null;
    if (sub.viaProjectId && await hasProjectAccess(sub.viaProjectId) !== true) return null;
    const shared = await this.resolveSharedEntry(requesterFor(subscriberScope, sub.viaProjectId), sub.shareId ?? sub.skillId, "use");
    const pinned = shared?.entry.versions[String(sub.pinnedVersion)];
    return shared && pinned && shared.entry.latest.publishedVersion !== null ? pinned : null;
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
    // A project-offered subscription needs the caller's project access, which only a live check can show.
    if (sub.viaProjectId) {
      return false;
    }
    const shared = await this.resolveSharedEntry(subscriberScope, sub.shareId ?? sub.skillId, "use");
    if (!shared) {
      return false;
    }
    return Boolean(shared.entry.versions[String(sub.pinnedVersion)]);
  }

  async cloneSharedSkill(
    targetScope: LibraryScope,
    sourceSkillId: string,
    options: { readonly newName: string; readonly skillId?: string; readonly viaProjectId?: string }
  ): Promise<StoredSkillDefinition> {
    const shared = await this.resolveSharedEntry(requesterFor(targetScope, options.viaProjectId), sourceSkillId, "clone");
    const published = shared?.entry.latest.publishedVersion;
    // The copy is taken from the published version. An unpublished draft is never handed out.
    const source = published ? shared.entry.versions[String(published)] : undefined;
    if (!shared || !source) {
      throw new SkillDomainError(
        "NOT_AVAILABLE",
        "Skill is not shared with clone permission."
      );
    }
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
      // A project-offered skill runs only while the caller can still see that project.
      const projectAllowed = !sub.viaProjectId || await input.hasProjectAccess?.(sub.viaProjectId) === true;
      const shared = projectAllowed
        ? await this.resolveSharedEntry(requesterFor(scope, sub.viaProjectId), sub.shareId ?? sub.skillId, "use")
        : null;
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

      const owned = scopeState.skills[decision.skillId];
      // While the next version is an unpublished draft, the published version keeps running.
      skill = owned && owned.latest.status === "Draft" && owned.latest.publishedVersion !== null
        ? owned.versions[String(owned.latest.publishedVersion)] ?? owned.latest
        : owned?.latest;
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
