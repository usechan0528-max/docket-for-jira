import { createHash } from "node:crypto";
import type {
  AgentDeploymentOverride,
  DeploymentOverrides,
  TeamDeployment,
  UndeployHooks
} from "../domain/deployments/types.js";
import { DeploymentDomainError, effectiveLeader } from "../domain/deployments/types.js";
import type {
  AutonomyLevel,
  LeaderMode,
  LeaderPermissionPreset,
  LibraryScope,
  TeamDefinition
} from "../domain/library/types.js";
import { scopeKey as libraryScopeKey, validateTeamDefinitionMembers } from "../domain/library/validation.js";
import {
  DEFAULT_AUTONOMY_LEVEL,
  handleLeaderReplacement,
  type LeaderReplacementResult
} from "../domain/routing/policies.js";
import type { UserRoutingRule } from "../domain/routing/types.js";
import type { RevisionStore, Scope } from "./storage.js";
import { publishTeamChannels, type TeamAssignment } from "./team-channels.js";

const DEPLOYMENTS_RESOURCE = "studio:deployments:v1";
const VALID_AUTONOMY_LEVELS: ReadonlySet<AutonomyLevel> = new Set(["A", "B", "C", "D"]);
const VALID_LEADER_PRESETS: ReadonlySet<LeaderPermissionPreset> = new Set([
  "Coordinator",
  "Advisor",
  "Manager",
  "Director",
  "Custom"
]);
const VALID_LEADER_MODES: ReadonlySet<LeaderMode> = new Set([
  "user_leader",
  "ai_leader",
  "leaderless"
]);
const RESERVED_DISPLAY_NAMES = new Set(["everyone", "leader"]);

type ChannelScope = Exclude<Scope, { area: "execution" }>;

export interface StudioDeploymentActor {
  readonly installationId: string;
  readonly accountId: string;
  readonly displayName?: string;
  readonly canManageProject?: boolean;
}

export interface ChannelHumanInput {
  readonly id: string;
  readonly name: string;
  readonly canSend: boolean;
  readonly canPin: boolean;
}

export interface DeploymentLeadershipConfig {
  readonly leaderMode: LeaderMode;
  readonly leaderAgentId: string | null;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly autonomyByAgent: Readonly<Record<string, AutonomyLevel>>;
  readonly backupsByAgent: Readonly<Record<string, string | null>>;
  readonly routingRules: readonly UserRoutingRule[];
}

export interface PersistedDeploymentRecord {
  readonly deployment: TeamDeployment;
  readonly assignmentId: string;
  readonly leadership: DeploymentLeadershipConfig;
  readonly agentConsents: Readonly<Record<string, boolean>>;
  readonly consentVersion: number;
  readonly humans: readonly ChannelHumanInput[];
  readonly agentNames: Readonly<Record<string, string>>;
  readonly activeSchedules: readonly string[];
  readonly activeRunIds: readonly string[];
  readonly revocationEpoch: number;
  readonly previousDeploymentId?: string;
  readonly lastLeaderReplacement?: LeaderReplacementResult;
}

export interface StudioDeploymentState {
  readonly stateVersion: number;
  readonly channelDirectoryVersion: number;
  readonly assignmentEpoch: number;
  readonly revocationEpoch: number;
  readonly usedAssignmentIds: readonly string[];
  readonly deployments: readonly PersistedDeploymentRecord[];
}

export interface StudioDeployOptions {
  readonly overrides?: DeploymentOverrides;
  readonly humans?: readonly ChannelHumanInput[];
  readonly agentNames?: Readonly<Record<string, string>>;
  readonly autonomyByAgent?: Readonly<Record<string, AutonomyLevel>>;
  readonly backupsByAgent?: Readonly<Record<string, string | null>>;
  readonly routingRules?: readonly UserRoutingRule[];
  readonly activeSchedules?: readonly string[];
  readonly activeRunIds?: readonly string[];
}

export interface StudioRedeployOptions extends StudioDeployOptions {
  /** When set, the previous deployment must still be active at exactly this version. */
  readonly expectedPreviousVersion?: number;
  readonly hooks?: UndeployHooks;
}

export interface UpdateLeadershipPatch {
  readonly leaderMode?: LeaderMode;
  readonly leaderAgentId?: string | null;
  readonly leaderPreset?: LeaderPermissionPreset;
  readonly autonomyByAgent?: Readonly<Record<string, AutonomyLevel>>;
  readonly backupsByAgent?: Readonly<Record<string, string | null>>;
  readonly routingRules?: readonly UserRoutingRule[];
  readonly pendingApprovalIds?: readonly string[];
}

export interface DeploymentMutationResult {
  readonly record: PersistedDeploymentRecord;
  readonly deployment: TeamDeployment;
  readonly assignmentId: string;
  readonly channelDirectoryVersion: number;
  readonly stateVersion: number;
}

export interface LeadershipUpdateResult extends DeploymentMutationResult {
  readonly leadership: DeploymentLeadershipConfig;
  readonly leaderReplacement: LeaderReplacementResult | null;
}

export interface ConsentUpdateResult extends DeploymentMutationResult {
  readonly agentId: string;
  readonly consented: boolean;
  readonly consentVersion: number;
}

export interface RevokeDeploymentResult extends DeploymentMutationResult {
  readonly revocationEpoch: number;
  readonly stoppedScheduleIds: readonly string[];
  readonly stoppedRunIds: readonly string[];
}

export interface RedeployResult extends DeploymentMutationResult {
  readonly previousDeploymentId: string;
  readonly previousAssignmentId: string;
}

export interface ParticipantUpdateResult extends DeploymentMutationResult {
  readonly humans: readonly ChannelHumanInput[];
}

export interface ChannelRecoveryStatus {
  readonly scope: LibraryScope;
  readonly inSync: boolean;
  readonly stateVersion: number;
  readonly expectedChannelDirectoryVersion: number;
  readonly actualChannelDirectoryVersion: number;
  readonly revocationEpoch: number;
  readonly authoritativeAssignments: readonly TeamAssignment[];
  readonly recoveryAction: "none" | "republish_authoritative_channels";
  readonly recommendedAction: "none" | "retry_interrupted_revocation" | "republish_authoritative_channels";
  readonly pendingRevocationDetected: boolean;
  readonly missingAssignmentIds: readonly string[];
  readonly recoveryExpectation: string;
}

export type CrossScopeExchangeKind =
  | "auto_delegation"
  | "private_material"
  | "memory_transfer"
  | "knowledge_share";

export interface CrossScopeExchangeDecision {
  readonly allowed: boolean;
  readonly code?: "CROSS_SCOPE_EXCHANGE_BLOCKED";
  readonly reason?: string;
}

/**
 * Enforces P12/P19 isolation: personal and shared teams (or distinct personal/project scopes)
 * never auto-delegate to each other or exchange private material.
 */
export function assertNoCrossScopeExchange(
  sourceScope: LibraryScope,
  targetScope: LibraryScope,
  kind: CrossScopeExchangeKind
): CrossScopeExchangeDecision {
  if (libraryScopeKey(sourceScope) === libraryScopeKey(targetScope)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    code: "CROSS_SCOPE_EXCHANGE_BLOCKED",
    reason: `Blocked ${kind} across isolated scopes (${sourceScope.scopeType} -> ${targetScope.scopeType}).`
  };
}

function initialState(): StudioDeploymentState {
  return {
    stateVersion: 0,
    channelDirectoryVersion: 0,
    assignmentEpoch: 0,
    revocationEpoch: 0,
    usedAssignmentIds: [],
    deployments: []
  };
}

function toChannelScope(scope: LibraryScope): ChannelScope {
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

function buildScopeTag(scope: LibraryScope): string {
  const prefix = scope.scopeType === "personal" ? "p" : "s";
  const digest = createHash("sha256").update(libraryScopeKey(scope)).digest("hex").slice(0, 8);
  return `${prefix}-${digest}`;
}

function assertScopeAccess(
  actor: StudioDeploymentActor,
  scope: LibraryScope,
  requireWrite: boolean
): ChannelScope {
  if (!actor.installationId.trim() || !actor.accountId.trim()) {
    throw new DeploymentDomainError("INVALID_SCOPE", "Actor identity is missing or malformed.");
  }
  if (!scope.installationId.trim() || scope.installationId !== actor.installationId) {
    throw new DeploymentDomainError("INVALID_SCOPE", "Scope installation does not match actor.");
  }
  if (scope.scopeType === "personal") {
    if (!scope.ownerAccountId.trim()) {
      throw new DeploymentDomainError("INVALID_SCOPE", "Personal scope requires ownerAccountId.");
    }
    if (scope.ownerAccountId !== actor.accountId) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Personal deployments are only accessible to their owner.");
    }
    return toChannelScope(scope);
  }
  if (scope.scopeType === "shared") {
    if (!scope.projectId.trim()) {
      throw new DeploymentDomainError("INVALID_SCOPE", "Shared scope requires projectId.");
    }
    if (requireWrite && actor.canManageProject !== true) {
      throw new DeploymentDomainError(
        "NOT_AVAILABLE",
        "Project administrator permission is required to manage shared deployments."
      );
    }
    return toChannelScope(scope);
  }
  throw new DeploymentDomainError("INVALID_SCOPE", "Unsupported deployment scope.");
}

function sanitizeDisplayName(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/@/g, "").replace(/\s+/g, " ");
  if (!cleaned || RESERVED_DISPLAY_NAMES.has(cleaned.toLowerCase())) {
    return fallback;
  }
  return cleaned;
}

function resolveHumans(
  actor: StudioDeploymentActor,
  scope: LibraryScope,
  provided: readonly ChannelHumanInput[] | undefined,
  aiMemberIds: ReadonlySet<string>
): readonly ChannelHumanInput[] {
  const list: ChannelHumanInput[] = provided
    ? provided.map((human) => {
        if (typeof human.canSend !== "boolean" || typeof human.canPin !== "boolean") {
          throw new DeploymentDomainError("INVALID_GRANT", "Human channel grants must be explicit booleans.");
        }
        const id = human.id.trim();
        const name = human.name.trim();
        if (!id || !name || name.includes("@") || RESERVED_DISPLAY_NAMES.has(name.toLowerCase())) {
          throw new DeploymentDomainError("INVALID_INPUT", `Invalid human participant '${human.id}'.`);
        }
        return { id, name, canSend: human.canSend, canPin: human.canPin };
      })
    : [
        {
          id: actor.accountId,
          name: sanitizeDisplayName(
            actor.displayName ?? (scope.scopeType === "personal" ? "Owner" : "Project Admin"),
            scope.scopeType === "personal" ? "Owner" : "Project Admin"
          ),
          canSend: true,
          canPin: true
        }
      ];

  if (list.length === 0) {
    throw new DeploymentDomainError("INVALID_INPUT", "At least one human participant is required.");
  }

  if (scope.scopeType === "personal") {
    const first = list[0];
    if (list.length !== 1 || !first || first.id !== scope.ownerAccountId) {
      throw new DeploymentDomainError(
        "INVALID_SCOPE",
        "Personal deployments must include only the owning user as the human participant."
      );
    }
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>(RESERVED_DISPLAY_NAMES);
  for (const human of list) {
    if (seenIds.has(human.id) || aiMemberIds.has(human.id)) {
      throw new DeploymentDomainError("INVALID_INPUT", `Duplicate or colliding human ID '${human.id}'.`);
    }
    const lowerName = human.name.toLowerCase();
    if (seenNames.has(lowerName)) {
      throw new DeploymentDomainError("INVALID_INPUT", `Duplicate or reserved human display name '${human.name}'.`);
    }
    seenIds.add(human.id);
    seenNames.add(lowerName);
  }
  return list;
}

function resolveAgentNames(
  teamVersion: TeamDefinition,
  humans: readonly ChannelHumanInput[],
  provided: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> {
  const reserved = new Set<string>(RESERVED_DISPLAY_NAMES);
  for (const human of humans) {
    reserved.add(human.name.toLowerCase());
  }
  for (const group of teamVersion.groups) {
    const groupKey = group.name.trim().toLowerCase();
    if (groupKey) {
      reserved.add(groupKey);
    }
  }

  const out: Record<string, string> = {};
  for (const member of teamVersion.members) {
    if (member.isHuman) continue;
    const requested = provided?.[member.agentId];
    const base = sanitizeDisplayName(
      requested ?? member.profile?.name ?? member.roleId,
      sanitizeDisplayName(member.agentId, `Agent ${member.agentId}`)
    );
    let candidate = base;
    if (reserved.has(candidate.toLowerCase())) {
      const suffix = member.agentId.trim().replace(/@/g, "");
      candidate = `${base} ${suffix}`.trim();
    }
    let counter = 2;
    while (reserved.has(candidate.toLowerCase())) {
      candidate = `${base} ${counter}`;
      counter += 1;
    }
    reserved.add(candidate.toLowerCase());
    out[member.agentId] = candidate;
  }
  return out;
}

function cloneOverrides(
  overrides: Readonly<Record<string, AgentDeploymentOverride>> | undefined
): Record<string, AgentDeploymentOverride> {
  const cloned: Record<string, AgentDeploymentOverride> = {};
  if (!overrides) return cloned;
  for (const [agentId, override] of Object.entries(overrides)) {
    cloned[agentId] = {
      ...override,
      extraSkills: override.extraSkills ? [...override.extraSkills] : undefined,
      disabledSkills: override.disabledSkills ? [...override.disabledSkills] : undefined
    };
  }
  return cloned;
}

function validateLeadershipConfig(
  deployment: Pick<TeamDeployment, "members" | "groups">,
  config: DeploymentLeadershipConfig
): number {
  if (!VALID_LEADER_MODES.has(config.leaderMode)) {
    throw new DeploymentDomainError("INVALID_INPUT", `Invalid leader mode '${config.leaderMode}'.`);
  }
  if (!VALID_LEADER_PRESETS.has(config.leaderPreset)) {
    throw new DeploymentDomainError("INVALID_INPUT", `Invalid leader preset '${config.leaderPreset}'.`);
  }

  const aiMemberIds = new Set(deployment.members.filter((m) => !m.isHuman).map((m) => m.agentId));
  if (config.leaderMode === "ai_leader") {
    if (!config.leaderAgentId || !aiMemberIds.has(config.leaderAgentId)) {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        "AI leader mode requires leaderAgentId to reference an AI member in the team."
      );
    }
  } else if (config.leaderAgentId !== null) {
    throw new DeploymentDomainError(
      "INVALID_INPUT",
      `Leader mode '${config.leaderMode}' cannot assign an AI leaderAgentId.`
    );
  }

  const validation = validateTeamDefinitionMembers(
    deployment.members,
    { leaderMode: config.leaderMode, leaderAgentId: config.leaderAgentId },
    deployment.groups
  );
  if (!validation.ok) {
    throw new DeploymentDomainError(
      validation.code ?? "INVALID_INPUT",
      validation.message ?? "Team leadership configuration failed validation."
    );
  }

  for (const [agentId, level] of Object.entries(config.autonomyByAgent)) {
    if (!aiMemberIds.has(agentId) || !VALID_AUTONOMY_LEVELS.has(level)) {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        `Invalid autonomy configuration for agent '${agentId}'.`
      );
    }
  }

  for (const [agentId, backupId] of Object.entries(config.backupsByAgent)) {
    if (!aiMemberIds.has(agentId)) {
      throw new DeploymentDomainError("INVALID_INPUT", `Backup source agent '${agentId}' is not in this team.`);
    }
    if (backupId !== null) {
      if (!aiMemberIds.has(backupId) || backupId === agentId) {
        throw new DeploymentDomainError(
          "INVALID_INPUT",
          `Backup agent '${backupId}' must be a distinct AI member of this team.`
        );
      }
    }
  }

  const seenRuleIds = new Set<string>();
  for (const rule of config.routingRules) {
    if (!rule.ruleId.trim() || seenRuleIds.has(rule.ruleId)) {
      throw new DeploymentDomainError("INVALID_INPUT", `Invalid or duplicate routing rule ID '${rule.ruleId}'.`);
    }
    if (!aiMemberIds.has(rule.targetAgentId)) {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        `Routing rule '${rule.ruleId}' targets unknown team member '${rule.targetAgentId}'.`
      );
    }
    seenRuleIds.add(rule.ruleId);
  }

  return validation.aiMemberCount;
}

function buildActiveAssignments(records: readonly PersistedDeploymentRecord[]): TeamAssignment[] {
  const assignments: TeamAssignment[] = [];
  for (const record of records) {
    if (record.deployment.status !== "Active") continue;
    const agents = record.deployment.members
      .filter((member) => !member.isHuman)
      .map((member) => ({
        id: member.agentId,
        name: record.agentNames[member.agentId] ?? member.roleId,
        roleId: member.roleId,
        consented: record.agentConsents[member.agentId] === true
      }));
    assignments.push({
      assignmentId: record.assignmentId,
      deployment: record.deployment,
      humans: record.humans,
      agents
    });
  }
  return assignments;
}

function allocateAssignmentId(
  scope: LibraryScope,
  currentEpoch: number,
  usedAssignmentIds: readonly string[]
): { readonly assignmentId: string; readonly deploymentId: string; readonly nextEpoch: number } {
  const tag = buildScopeTag(scope);
  const used = new Set(usedAssignmentIds);
  let epoch = currentEpoch + 1;
  let assignmentId = `asgn-${tag}-${epoch}`;
  while (used.has(assignmentId) || /^dep-\d+$/i.test(assignmentId)) {
    epoch += 1;
    assignmentId = `asgn-${tag}-${epoch}`;
  }
  return {
    assignmentId,
    deploymentId: `sdep-${tag}-${epoch}`,
    nextEpoch: epoch
  };
}

/**
 * Persistent deployment and channel-directory coordinator for AI Studio (P01-P05, P12, P16-P19).
 * Persists deployments, leadership, routing rules, per-agent consent, and non-reusable assignment IDs
 * in Track A's RevisionStore and immediately publishes authorized rooms via publishTeamChannels.
 */
export class StudioDeploymentStore {
  private readonly clock: () => string;

  constructor(
    private readonly revisions: RevisionStore,
    options?: { readonly now?: () => string }
  ) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  private async readState(channelScope: ChannelScope): Promise<StudioDeploymentState> {
    const row = await this.revisions.read<StudioDeploymentState>(channelScope, DEPLOYMENTS_RESOURCE);
    return row?.value ?? initialState();
  }

  private async persistState(
    channelScope: ChannelScope,
    expectedStateVersion: number,
    nextState: StudioDeploymentState
  ): Promise<void> {
    await this.revisions.transition<StudioDeploymentState, void>(
      channelScope,
      DEPLOYMENTS_RESOURCE,
      initialState(),
      (current) => {
        if (current.stateVersion !== expectedStateVersion) {
          throw new DeploymentDomainError(
            "VERSION_CONFLICT",
            "Deployment state changed concurrently. Refresh and retry."
          );
        }
        return { state: nextState, result: undefined };
      }
    );
  }

  private buildNewRecord(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    teamVersion: TeamDefinition,
    allocation: { readonly assignmentId: string; readonly deploymentId: string },
    revocationEpoch: number,
    options: StudioDeployOptions,
    previousDeploymentId?: string
  ): PersistedDeploymentRecord {
    if (libraryScopeKey(teamVersion.scope) !== libraryScopeKey(scope)) {
      throw new DeploymentDomainError(
        "INVALID_SCOPE",
        "Team definition scope must match the target deployment scope."
      );
    }
    if (teamVersion.publishedVersion === null && teamVersion.status !== "Active") {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        "Only a published team definition version can be deployed."
      );
    }

    const groupIds = new Set(teamVersion.groups.map((g) => g.groupId));
    if (groupIds.size !== teamVersion.groups.length) {
      throw new DeploymentDomainError("INVALID_INPUT", "Duplicate group IDs are not allowed.");
    }
    if (teamVersion.members.some((m) => m.groups.some((groupId) => !groupIds.has(groupId)))) {
      throw new DeploymentDomainError("INVALID_INPUT", "Member references an undefined group ID.");
    }

    const aiMembers = teamVersion.members.filter((m) => !m.isHuman);
    const aiMemberIds = new Set(aiMembers.map((m) => m.agentId));
    const leaderMode = teamVersion.leaderMode;
    const leaderAgentId = leaderMode === "ai_leader" ? teamVersion.leaderAgentId : null;

    const autonomyByAgent: Record<string, AutonomyLevel> = {};
    const backupsByAgent: Record<string, string | null> = {};
    const agentConsents: Record<string, boolean> = {};
    for (const member of aiMembers) {
      autonomyByAgent[member.agentId] = options.autonomyByAgent?.[member.agentId] ?? DEFAULT_AUTONOMY_LEVEL;
      backupsByAgent[member.agentId] = options.backupsByAgent?.[member.agentId] ?? null;
      // Consent-gated members (e.g., Work Coach with requiresConsent: true) ALWAYS start unconsented.
      agentConsents[member.agentId] = member.requiresConsent === true ? false : true;
    }

    const leadership: DeploymentLeadershipConfig = {
      leaderMode,
      leaderAgentId,
      leaderPreset: teamVersion.leaderPreset,
      autonomyByAgent,
      backupsByAgent,
      routingRules: (options.routingRules ?? []).map((rule) => ({ ...rule }))
    };

    const aiMemberCount = validateLeadershipConfig(
      { members: teamVersion.members, groups: teamVersion.groups },
      leadership
    );

    const humans = resolveHumans(actor, scope, options.humans, aiMemberIds);
    const agentNames = resolveAgentNames(teamVersion, humans, options.agentNames);

    const overrides = options.overrides ?? {};
    const connectedProjectIds =
      scope.scopeType === "shared"
        ? [scope.projectId]
        : [...new Set(overrides.projectIds ?? [])];

    const now = this.clock();
    const deployment: TeamDeployment = {
      deploymentId: allocation.deploymentId,
      teamDefinitionId: teamVersion.definitionId,
      definitionVersion: teamVersion.publishedVersion ?? teamVersion.version,
      deploymentVersion: 1,
      scope,
      status: "Active",
      name: teamVersion.name,
      leaderMode: leadership.leaderMode,
      leaderAgentId: leadership.leaderAgentId,
      leaderPreset: leadership.leaderPreset,
      leaderSuspended: false,
      effectiveLeader: effectiveLeader(leadership),
      // A redeploy may change who leads, so approvals requested before it are revalidated.
      ...(previousDeploymentId ? { leaderChangedAt: now } : {}),
      members: teamVersion.members.map((m) => ({ ...m, groups: [...m.groups] })),
      groups: teamVersion.groups.map((g) => ({ ...g })),
      aiMemberCount,
      connectedProjectIds,
      filters: overrides.filters ? { ...overrides.filters } : {},
      agentOverrides: cloneOverrides(overrides.agentOverrides),
      teamInstructionsOverride: overrides.teamInstructionsOverride,
      deployedAt: now,
      updatedAt: now
    };

    return {
      deployment,
      assignmentId: allocation.assignmentId,
      leadership,
      agentConsents,
      consentVersion: 1,
      humans,
      agentNames,
      activeSchedules: [...new Set(options.activeSchedules ?? [])],
      activeRunIds: [...new Set(options.activeRunIds ?? [])],
      revocationEpoch,
      previousDeploymentId
    };
  }

  async getState(actor: StudioDeploymentActor, scope: LibraryScope): Promise<StudioDeploymentState> {
    const channelScope = assertScopeAccess(actor, scope, false);
    return this.readState(channelScope);
  }

  async listDeployments(
    actor: StudioDeploymentActor,
    scope: LibraryScope
  ): Promise<readonly PersistedDeploymentRecord[]> {
    const state = await this.getState(actor, scope);
    return state.deployments;
  }

  async getDeployment(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string
  ): Promise<PersistedDeploymentRecord> {
    const state = await this.getState(actor, scope);
    const record = state.deployments.find((item) => item.deployment.deploymentId === deploymentId);
    if (!record) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    return record;
  }

  async registerActiveWork(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    work: { readonly schedules?: readonly string[]; readonly activeRunIds?: readonly string[] }
  ): Promise<PersistedDeploymentRecord> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    if (existing.deployment.status !== "Active") {
      throw new DeploymentDomainError("INVALID_INPUT", "Cannot register active work on an inactive deployment.");
    }

    const updated: PersistedDeploymentRecord = {
      ...existing,
      activeSchedules: [...new Set([...existing.activeSchedules, ...(work.schedules ?? [])])],
      activeRunIds: [...new Set([...existing.activeRunIds, ...(work.activeRunIds ?? [])])]
    };

    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? updated : item));
    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);
    return updated;
  }

  async deploy(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    teamVersion: TeamDefinition,
    options: StudioDeployOptions = {}
  ): Promise<DeploymentMutationResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);

    if (scope.scopeType === "shared") {
      const hasActiveShared = prevState.deployments.some((item) => item.deployment.status === "Active");
      if (hasActiveShared) {
        throw new DeploymentDomainError(
          "SHARED_TEAM_ALREADY_EXISTS",
          `Project '${scope.projectId}' already has an active shared AI team deployment.`
        );
      }
    }

    const allocation = allocateAssignmentId(scope, prevState.assignmentEpoch, prevState.usedAssignmentIds);
    const record = this.buildNewRecord(
      actor,
      scope,
      teamVersion,
      allocation,
      prevState.revocationEpoch,
      options
    );

    const nextDeployments = [...prevState.deployments, record];
    const activeAssignments = buildActiveAssignments(nextDeployments);
    const nextChannelDirectoryVersion = await publishTeamChannels(
      this.revisions,
      channelScope,
      actor,
      prevState.channelDirectoryVersion,
      activeAssignments
    );

    const nextState: StudioDeploymentState = {
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      assignmentEpoch: allocation.nextEpoch,
      revocationEpoch: prevState.revocationEpoch,
      usedAssignmentIds: [...prevState.usedAssignmentIds, record.assignmentId],
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    return {
      record,
      deployment: record.deployment,
      assignmentId: record.assignmentId,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  async updateLeadership(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    patch: UpdateLeadershipPatch
  ): Promise<LeadershipUpdateResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    if (existing.deployment.status !== "Active") {
      throw new DeploymentDomainError(
        "NOT_AVAILABLE",
        "Cannot modify an inactive or revoked deployment."
      );
    }
    if (existing.deployment.deploymentVersion !== expectedVersion) {
      throw new DeploymentDomainError(
        "VERSION_CONFLICT",
        `Deployment version mismatch (expected ${expectedVersion}, actual ${existing.deployment.deploymentVersion}).`
      );
    }

    const nextLeaderMode = patch.leaderMode ?? existing.leadership.leaderMode;
    const rawNextLeaderId =
      patch.leaderAgentId !== undefined ? patch.leaderAgentId : existing.leadership.leaderAgentId;
    const nextLeaderAgentId = nextLeaderMode === "ai_leader" ? rawNextLeaderId : null;
    const nextLeaderPreset = patch.leaderPreset ?? existing.leadership.leaderPreset;

    const nextLeadership: DeploymentLeadershipConfig = {
      leaderMode: nextLeaderMode,
      leaderAgentId: nextLeaderAgentId,
      leaderPreset: nextLeaderPreset,
      autonomyByAgent: patch.autonomyByAgent
        ? { ...existing.leadership.autonomyByAgent, ...patch.autonomyByAgent }
        : { ...existing.leadership.autonomyByAgent },
      backupsByAgent: patch.backupsByAgent
        ? { ...existing.leadership.backupsByAgent, ...patch.backupsByAgent }
        : { ...existing.leadership.backupsByAgent },
      routingRules: patch.routingRules
        ? patch.routingRules.map((rule) => ({ ...rule }))
        : existing.leadership.routingRules.map((rule) => ({ ...rule }))
    };

    const aiMemberCount = validateLeadershipConfig(existing.deployment, nextLeadership);

    const leaderChanged =
      existing.leadership.leaderMode !== nextLeadership.leaderMode ||
      existing.leadership.leaderAgentId !== nextLeadership.leaderAgentId;

    const leaderReplacement = leaderChanged
      ? handleLeaderReplacement({
          previousLeaderId: existing.leadership.leaderAgentId,
          newLeaderId: nextLeadership.leaderAgentId,
          pendingApprovalIds: patch.pendingApprovalIds ?? []
        })
      : null;

    const updatedDeployment: TeamDeployment = {
      ...existing.deployment,
      deploymentVersion: existing.deployment.deploymentVersion + 1,
      leaderMode: nextLeadership.leaderMode,
      leaderAgentId: nextLeadership.leaderAgentId,
      leaderPreset: nextLeadership.leaderPreset,
      // Naming a different leader ends any suspension of the earlier one.
      leaderSuspended: leaderChanged ? false : existing.deployment.leaderSuspended ?? false,
      effectiveLeader: effectiveLeader({ ...nextLeadership,
        leaderSuspended: leaderChanged ? false : existing.deployment.leaderSuspended }),
      ...(leaderChanged ? { leaderChangedAt: this.clock() } : {}),
      aiMemberCount,
      updatedAt: this.clock()
    };

    const updatedRecord: PersistedDeploymentRecord = {
      ...existing,
      deployment: updatedDeployment,
      leadership: nextLeadership,
      lastLeaderReplacement: leaderReplacement ?? existing.lastLeaderReplacement
    };

    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? updatedRecord : item));
    let nextChannelDirectoryVersion = prevState.channelDirectoryVersion;
    if (updatedDeployment.status === "Active") {
      nextChannelDirectoryVersion = await publishTeamChannels(
        this.revisions,
        channelScope,
        actor,
        prevState.channelDirectoryVersion,
        buildActiveAssignments(nextDeployments)
      );
    }

    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    return {
      record: updatedRecord,
      deployment: updatedDeployment,
      assignmentId: updatedRecord.assignmentId,
      leadership: nextLeadership,
      leaderReplacement,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  /** One versioned change to an active deployment, republished to its channels. */
  private async changeActive(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    change: (existing: PersistedDeploymentRecord, now: string) => PersistedDeploymentRecord
  ): Promise<DeploymentMutationResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing || existing.deployment.status !== "Active") {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found or no longer active.");
    }
    if (existing.deployment.deploymentVersion !== expectedVersion) {
      throw new DeploymentDomainError("VERSION_CONFLICT", "Deployment changed. Refresh and retry.");
    }
    const now = this.clock();
    const changed = change(existing, now);
    const record: PersistedDeploymentRecord = {
      ...changed,
      deployment: { ...changed.deployment, deploymentVersion: expectedVersion + 1, updatedAt: now }
    };
    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? record : item));
    const channelDirectoryVersion = await publishTeamChannels(
      this.revisions, channelScope, actor, prevState.channelDirectoryVersion, buildActiveAssignments(nextDeployments));
    const nextState: StudioDeploymentState = {
      ...prevState, stateVersion: prevState.stateVersion + 1, channelDirectoryVersion, deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);
    return { record, deployment: record.deployment, assignmentId: record.assignmentId, channelDirectoryVersion,
      stateVersion: nextState.stateVersion };
  }

  /**
   * Replaces the projects a personal team reads. The caller has already checked that the owner can
   * open every project. A shared team always stays on its own project.
   */
  async updateProjects(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    projectIds: readonly string[]
  ): Promise<DeploymentMutationResult> {
    if (scope.scopeType !== "personal") {
      throw new DeploymentDomainError("NOT_AVAILABLE", "A shared team is bound to its project.");
    }
    const connectedProjectIds = [...new Set(projectIds)];
    return this.changeActive(actor, scope, deploymentId, expectedVersion, (existing) => ({
      ...existing,
      deployment: { ...existing.deployment, connectedProjectIds }
    }));
  }

  /**
   * Pauses or resumes the named AI leader. While paused the person leads; no other AI is promoted
   * and approvals that were pending are revalidated, never inherited or executed (P03).
   */
  async setLeaderSuspended(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    suspended: boolean,
    pendingApprovalIds: readonly string[] = []
  ): Promise<DeploymentMutationResult> {
    return this.changeActive(actor, scope, deploymentId, expectedVersion, (existing, now) => {
      const { leaderMode, leaderAgentId } = existing.leadership;
      if (leaderMode !== "ai_leader" || !leaderAgentId || (existing.deployment.leaderSuspended ?? false) === suspended) {
        throw new DeploymentDomainError("NOT_AVAILABLE", "Only a named AI leader can be suspended or resumed.");
      }
      return {
        ...existing,
        deployment: {
          ...existing.deployment,
          leaderSuspended: suspended,
          effectiveLeader: effectiveLeader({ leaderMode, leaderAgentId, leaderSuspended: suspended }),
          leaderChangedAt: now
        },
        lastLeaderReplacement: handleLeaderReplacement({
          previousLeaderId: suspended ? leaderAgentId : null,
          newLeaderId: suspended ? null : leaderAgentId,
          pendingApprovalIds
        })
      };
    });
  }

  async setAgentConsent(    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    agentId: string,
    consented: boolean,
    expectedVersion: number
  ): Promise<ConsentUpdateResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    if (existing.deployment.status !== "Active") {
      throw new DeploymentDomainError(
        "NOT_AVAILABLE",
        "Cannot modify an inactive or revoked deployment."
      );
    }
    if (existing.deployment.deploymentVersion !== expectedVersion) {
      throw new DeploymentDomainError(
        "VERSION_CONFLICT",
        `Deployment version mismatch (expected ${expectedVersion}, actual ${existing.deployment.deploymentVersion}).`
      );
    }

    const member = existing.deployment.members.find((m) => !m.isHuman && m.agentId === agentId);
    if (!member) {
      throw new DeploymentDomainError("NOT_AVAILABLE", `Agent '${agentId}' is not a member of this deployment.`);
    }

    const nextConsents: Record<string, boolean> = {
      ...existing.agentConsents,
      [agentId]: consented
    };
    const nextConsentVersion = existing.consentVersion + 1;
    const updatedDeployment: TeamDeployment = {
      ...existing.deployment,
      deploymentVersion: existing.deployment.deploymentVersion + 1,
      updatedAt: this.clock()
    };

    const updatedRecord: PersistedDeploymentRecord = {
      ...existing,
      deployment: updatedDeployment,
      agentConsents: nextConsents,
      consentVersion: nextConsentVersion
    };

    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? updatedRecord : item));
    let nextChannelDirectoryVersion = prevState.channelDirectoryVersion;
    if (updatedDeployment.status === "Active") {
      nextChannelDirectoryVersion = await publishTeamChannels(
        this.revisions,
        channelScope,
        actor,
        prevState.channelDirectoryVersion,
        buildActiveAssignments(nextDeployments)
      );
    }

    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    return {
      record: updatedRecord,
      deployment: updatedDeployment,
      assignmentId: updatedRecord.assignmentId,
      agentId,
      consented,
      consentVersion: nextConsentVersion,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  async revokeDeployment(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    hooks?: UndeployHooks
  ): Promise<RevokeDeploymentResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    if (existing.deployment.status !== "Active") {
      throw new DeploymentDomainError(
        "NOT_AVAILABLE",
        "Cannot modify an inactive or revoked deployment."
      );
    }
    if (existing.deployment.deploymentVersion !== expectedVersion) {
      throw new DeploymentDomainError(
        "VERSION_CONFLICT",
        `Deployment version mismatch (expected ${expectedVersion}, actual ${existing.deployment.deploymentVersion}).`
      );
    }

    const nextRevocationEpoch = prevState.revocationEpoch + 1;
    const stoppedScheduleIds = [...existing.activeSchedules];
    const stoppedRunIds = [...existing.activeRunIds];

    const updatedDeployment: TeamDeployment = {
      ...existing.deployment,
      deploymentVersion: existing.deployment.deploymentVersion + 1,
      status: "Undeployed",
      updatedAt: this.clock()
    };

    const updatedRecord: PersistedDeploymentRecord = {
      ...existing,
      deployment: updatedDeployment,
      activeSchedules: [],
      activeRunIds: [],
      revocationEpoch: nextRevocationEpoch
    };

    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? updatedRecord : item));
    const remainingActiveAssignments = buildActiveAssignments(nextDeployments);
    const nextChannelDirectoryVersion = await publishTeamChannels(
      this.revisions,
      channelScope,
      actor,
      prevState.channelDirectoryVersion,
      remainingActiveAssignments
    );

    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      revocationEpoch: nextRevocationEpoch,
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    for (const scheduleId of stoppedScheduleIds) {
      hooks?.onStopSchedule?.(scheduleId);
    }
    for (const runId of stoppedRunIds) {
      hooks?.onStopRun?.(runId);
    }

    return {
      record: updatedRecord,
      deployment: updatedDeployment,
      assignmentId: updatedRecord.assignmentId,
      revocationEpoch: nextRevocationEpoch,
      stoppedScheduleIds,
      stoppedRunIds,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  async redeploy(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    teamVersion: TeamDefinition,
    previousDeploymentId: string,
    options: StudioRedeployOptions = {}
  ): Promise<RedeployResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const prevIndex = prevState.deployments.findIndex(
      (item) => item.deployment.deploymentId === previousDeploymentId
    );
    const previous = prevIndex >= 0 ? prevState.deployments[prevIndex] : undefined;
    if (!previous) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Previous deployment not found in this scope.");
    }
    // Checked on the state this write is based on, so a revoke or edit that landed first is not undone.
    if (options.expectedPreviousVersion !== undefined && (previous.deployment.status !== "Active" ||
        previous.deployment.deploymentVersion !== options.expectedPreviousVersion)) {
      throw new DeploymentDomainError("VERSION_CONFLICT", "Deployment changed. Refresh and try again.");
    }

    let nextRevocationEpoch = prevState.revocationEpoch;
    const stoppedScheduleIds: string[] = [];
    const stoppedRunIds: string[] = [];

    const baseDeployments = prevState.deployments.map((item, idx) => {
      if (idx !== prevIndex || item.deployment.status === "Undeployed") {
        return item;
      }
      nextRevocationEpoch += 1;
      stoppedScheduleIds.push(...item.activeSchedules);
      stoppedRunIds.push(...item.activeRunIds);
      return {
        ...item,
        deployment: {
          ...item.deployment,
          deploymentVersion: item.deployment.deploymentVersion + 1,
          status: "Undeployed" as const,
          updatedAt: this.clock()
        },
        activeSchedules: [],
        activeRunIds: [],
        revocationEpoch: nextRevocationEpoch
      };
    });

    if (scope.scopeType === "shared") {
      const hasOtherActiveShared = baseDeployments.some((item) => item.deployment.status === "Active");
      if (hasOtherActiveShared) {
        throw new DeploymentDomainError(
          "SHARED_TEAM_ALREADY_EXISTS",
          `Project '${scope.projectId}' already has an active shared AI team deployment.`
        );
      }
    }

    const allocation = allocateAssignmentId(scope, prevState.assignmentEpoch, prevState.usedAssignmentIds);
    const built = this.buildNewRecord(
      actor,
      scope,
      teamVersion,
      allocation,
      nextRevocationEpoch,
      options,
      previousDeploymentId
    );
    // A paused AI leader stays paused through a redeploy. Only its owner resumes it.
    const keepPaused = previous.deployment.leaderSuspended === true && built.deployment.leaderMode === "ai_leader" &&
      built.deployment.leaderAgentId === previous.deployment.leaderAgentId;
    const record: PersistedDeploymentRecord = !keepPaused ? built : { ...built, deployment: { ...built.deployment,
      leaderSuspended: true, effectiveLeader: effectiveLeader({ ...built.deployment, leaderSuspended: true }) } };

    const nextDeployments = [...baseDeployments, record];
    const nextChannelDirectoryVersion = await publishTeamChannels(
      this.revisions,
      channelScope,
      actor,
      prevState.channelDirectoryVersion,
      buildActiveAssignments(nextDeployments)
    );

    const nextState: StudioDeploymentState = {
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      assignmentEpoch: allocation.nextEpoch,
      revocationEpoch: nextRevocationEpoch,
      usedAssignmentIds: [...prevState.usedAssignmentIds, record.assignmentId],
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    for (const scheduleId of stoppedScheduleIds) {
      options.hooks?.onStopSchedule?.(scheduleId);
    }
    for (const runId of stoppedRunIds) {
      options.hooks?.onStopRun?.(runId);
    }

    return {
      record,
      deployment: record.deployment,
      assignmentId: record.assignmentId,
      previousDeploymentId,
      previousAssignmentId: previous.assignmentId,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  /**
   * Updates authorized human participant grants (canSend / canPin) for a deployment
   * and republishes the full authoritative channel directory to Track A.
   */
  async updateParticipants(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    deploymentId: string,
    expectedVersion: number,
    humansInput: readonly ChannelHumanInput[]
  ): Promise<ParticipantUpdateResult> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const index = prevState.deployments.findIndex((item) => item.deployment.deploymentId === deploymentId);
    const existing = index >= 0 ? prevState.deployments[index] : undefined;
    if (!existing) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found in this scope.");
    }
    if (existing.deployment.status !== "Active") {
      throw new DeploymentDomainError(
        "NOT_AVAILABLE",
        "Cannot modify an inactive or revoked deployment."
      );
    }
    if (existing.deployment.deploymentVersion !== expectedVersion) {
      throw new DeploymentDomainError(
        "VERSION_CONFLICT",
        `Deployment version mismatch (expected ${expectedVersion}, actual ${existing.deployment.deploymentVersion}).`
      );
    }

    const aiMemberIds = new Set(
      existing.deployment.members.filter((m) => !m.isHuman).map((m) => m.agentId)
    );
    const humans = resolveHumans(actor, scope, humansInput, aiMemberIds);
    const updatedDeployment: TeamDeployment = {
      ...existing.deployment,
      deploymentVersion: existing.deployment.deploymentVersion + 1,
      updatedAt: this.clock()
    };
    const updatedRecord: PersistedDeploymentRecord = {
      ...existing,
      deployment: updatedDeployment,
      humans
    };

    const nextDeployments = prevState.deployments.map((item, i) => (i === index ? updatedRecord : item));
    let nextChannelDirectoryVersion = prevState.channelDirectoryVersion;
    if (updatedDeployment.status === "Active") {
      nextChannelDirectoryVersion = await publishTeamChannels(
        this.revisions,
        channelScope,
        actor,
        prevState.channelDirectoryVersion,
        buildActiveAssignments(nextDeployments)
      );
    }

    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      deployments: nextDeployments
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    return {
      record: updatedRecord,
      deployment: updatedDeployment,
      assignmentId: updatedRecord.assignmentId,
      humans,
      channelDirectoryVersion: nextChannelDirectoryVersion,
      stateVersion: nextState.stateVersion
    };
  }

  /**
   * Compares Studio's persisted deployment state with Track A's messenger:deployments
   * directory version so partial-failure drift is observable and recoverable.
   */
  async getChannelRecoveryStatus(
    actor: StudioDeploymentActor,
    scope: LibraryScope
  ): Promise<ChannelRecoveryStatus> {
    const channelScope = assertScopeAccess(actor, scope, false);
    const state = await this.readState(channelScope);
    const directory = await this.revisions.read<{ rooms?: readonly { deploymentId?: string }[] }>(
      channelScope,
      "messenger:deployments"
    );
    const actualChannelDirectoryVersion = directory?.version ?? 0;
    const authoritativeAssignments = buildActiveAssignments(state.deployments);
    const inSync = state.channelDirectoryVersion === actualChannelDirectoryVersion;
    const observedAssignmentIds = new Set(
      (directory?.value?.rooms ?? [])
        .map((room) => room.deploymentId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );
    const missingAssignmentIds = authoritativeAssignments
      .map((item) => item.assignmentId)
      .filter((id) => !observedAssignmentIds.has(id));
    const pendingRevocationDetected = !inSync && missingAssignmentIds.length > 0;
    const recommendedAction = inSync
      ? "none"
      : pendingRevocationDetected
        ? "retry_interrupted_revocation"
        : "republish_authoritative_channels";

    return {
      scope,
      inSync,
      stateVersion: state.stateVersion,
      expectedChannelDirectoryVersion: state.channelDirectoryVersion,
      actualChannelDirectoryVersion,
      revocationEpoch: state.revocationEpoch,
      authoritativeAssignments,
      recoveryAction: inSync ? "none" : "republish_authoritative_channels",
      recommendedAction,
      pendingRevocationDetected,
      missingAssignmentIds,
      recoveryExpectation: inSync
        ? "Deployment state and Messenger channel directory versions match."
        : pendingRevocationDetected
          ? "Active deployment channels are absent from Messenger (interrupted revocation suspected). Retry any failed revocation before restoring committed channels."
          : "Re-read both versions and call reconcileChannelDirectory to republish active assignments without reusing revoked assignment IDs."
    };
  }

  /**
   * Idempotently reconciles Track A's messenger:deployments directory with Studio's
   * authoritative active deployments after a partial conditional-save failure.
   */
  async reconcileChannelDirectory(
    actor: StudioDeploymentActor,
    scope: LibraryScope,
    canBrowse?: (projectId:string)=>Promise<boolean>
  ): Promise<ChannelRecoveryStatus> {
    const channelScope = assertScopeAccess(actor, scope, true);
    const prevState = await this.readState(channelScope);
    const directory = await this.revisions.read<unknown>(channelScope, "messenger:deployments");
    const actualChannelDirectoryVersion = directory?.version ?? 0;
    const authoritativeAssignments = buildActiveAssignments(prevState.deployments);

    if (prevState.channelDirectoryVersion === actualChannelDirectoryVersion) {
      return {
        scope,
        inSync: true,
        stateVersion: prevState.stateVersion,
        expectedChannelDirectoryVersion: prevState.channelDirectoryVersion,
        actualChannelDirectoryVersion,
        revocationEpoch: prevState.revocationEpoch,
        authoritativeAssignments,
        recoveryAction: "none",
        recommendedAction: "none",
        pendingRevocationDetected: false,
        missingAssignmentIds: [],
        recoveryExpectation: "Deployment state and Messenger channel directory versions match."
      };
    }

    const projects = new Set(authoritativeAssignments.flatMap(item=>item.deployment.connectedProjectIds));
    for (const project of projects) {
      if (!canBrowse || !await canBrowse(project)) throw Error("NOT_AVAILABLE");
    }
    const nextChannelDirectoryVersion = await publishTeamChannels(
      this.revisions,
      channelScope,
      actor,
      actualChannelDirectoryVersion,
      authoritativeAssignments
    );
    const nextState: StudioDeploymentState = {
      ...prevState,
      stateVersion: prevState.stateVersion + 1,
      channelDirectoryVersion: nextChannelDirectoryVersion
    };
    await this.persistState(channelScope, prevState.stateVersion, nextState);

    return {
      scope,
      inSync: true,
      stateVersion: nextState.stateVersion,
      expectedChannelDirectoryVersion: nextChannelDirectoryVersion,
      actualChannelDirectoryVersion: nextChannelDirectoryVersion,
      revocationEpoch: nextState.revocationEpoch,
      authoritativeAssignments,
      recoveryAction: "none",
      recommendedAction: "none",
      pendingRevocationDetected: false,
      missingAssignmentIds: [],
      recoveryExpectation: "Reconciled Messenger channel directory with Studio authoritative active deployments."
    };
  }
}
