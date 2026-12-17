import type {
  LibraryScope,
  TeamDefinition,
  TeamDefinitionMember,
  TeamGroupDefinition
} from "../library/types.js";
import { scopeKey, validateGroups, validateTeamDefinitionMembers } from "../library/validation.js";
import type {
  AgentDeploymentOverride,
  DeploymentHistoryEntry,
  DeploymentOverrides,
  HistoryAccessChecker,
  TeamDeployment,
  UndeployHooks
} from "./types.js";
import { DeploymentDomainError } from "./types.js";

interface ActiveWorkTracker {
  readonly schedules: Set<string>;
  readonly activeRunIds: Set<string>;
}

/**
 * Authoritative domain manager for deployed personal and shared AI teams (P01-P04, P12).
 * Enforces unique shared team per project, max 15 AI members, single-level groups,
 * isolated deployment histories, and immediate stop of schedules/runs on undeploy.
 */
export class DeploymentManager {
  private readonly deployments = new Map<string, TeamDeployment>();
  private readonly sharedDeploymentByProject = new Map<string, string>(); // `${installationId}:${projectId}` -> deploymentId
  private readonly historyByDeployment = new Map<string, DeploymentHistoryEntry[]>();
  private readonly activeWork = new Map<string, ActiveWorkTracker>();
  private readonly clock: () => string;
  private seq = 0;

  constructor(options?: { now?: () => string }) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private assertScope(scope: LibraryScope, deployment: TeamDeployment): void {
    if (scopeKey(deployment.scope) !== scopeKey(scope)) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment is not accessible in this scope.");
    }
  }

  private getMutable(scope: LibraryScope, deploymentId: string): TeamDeployment {
    const dep = this.deployments.get(deploymentId);
    if (!dep) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found.");
    }
    this.assertScope(scope, dep);
    return dep;
  }

  deployTeam(
    teamVersion: TeamDefinition,
    scope: LibraryScope,
    overrides: DeploymentOverrides = {}
  ): TeamDeployment {
    if (teamVersion.publishedVersion === null && teamVersion.status !== "Active") {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        "Only a published team definition version can be deployed."
      );
    }

    const validation = validateTeamDefinitionMembers(
      teamVersion.members,
      { leaderMode: teamVersion.leaderMode, leaderAgentId: teamVersion.leaderAgentId },
      teamVersion.groups
    );
    if (!validation.ok) {
      throw new DeploymentDomainError(
        validation.code ?? "INVALID_INPUT",
        validation.message ?? "Team members failed validation."
      );
    }

    let connectedProjectIds: string[];
    if (scope.scopeType === "shared") {
      const sharedKey = `${scope.installationId}:${scope.projectId}`;
      const existingShared = this.sharedDeploymentByProject.get(sharedKey);
      if (existingShared) {
        throw new DeploymentDomainError(
          "SHARED_TEAM_ALREADY_EXISTS",
          `Project '${scope.projectId}' already has an active shared AI team deployment.`
        );
      }
      connectedProjectIds = [scope.projectId];
    } else {
      connectedProjectIds = [...new Set(overrides.projectIds ?? [])];
    }

    const deploymentId = this.nextId("dep");
    const now = this.clock();

    const clonedOverrides: Record<string, AgentDeploymentOverride> = {};
    if (overrides.agentOverrides) {
      for (const [agentId, override] of Object.entries(overrides.agentOverrides)) {
        clonedOverrides[agentId] = {
          ...override,
          extraSkills: override.extraSkills ? [...override.extraSkills] : undefined,
          disabledSkills: override.disabledSkills ? [...override.disabledSkills] : undefined
        };
      }
    }

    const deployment: TeamDeployment = {
      deploymentId,
      teamDefinitionId: teamVersion.definitionId,
      definitionVersion: teamVersion.publishedVersion ?? teamVersion.version,
      deploymentVersion: 1,
      scope,
      status: "Active",
      name: teamVersion.name,
      leaderMode: teamVersion.leaderMode,
      leaderAgentId: teamVersion.leaderAgentId,
      leaderPreset: teamVersion.leaderPreset,
      members: teamVersion.members.map((m) => ({ ...m, groups: [...m.groups] })),
      groups: teamVersion.groups.map((g) => ({ ...g })),
      aiMemberCount: validation.aiMemberCount,
      connectedProjectIds,
      filters: overrides.filters ? { ...overrides.filters } : {},
      agentOverrides: clonedOverrides,
      teamInstructionsOverride: overrides.teamInstructionsOverride,
      deployedAt: now,
      updatedAt: now
    };

    if (scope.scopeType === "shared") {
      this.sharedDeploymentByProject.set(`${scope.installationId}:${scope.projectId}`, deploymentId);
    }

    this.deployments.set(deploymentId, deployment);
    this.historyByDeployment.set(deploymentId, []);
    this.activeWork.set(deploymentId, { schedules: new Set(), activeRunIds: new Set() });
    return deployment;
  }

  async deployTeamAsync(
    teamVersion: TeamDefinition,
    scope: LibraryScope,
    overrides: DeploymentOverrides = {}
  ): Promise<TeamDeployment> {
    await Promise.resolve();
    return this.deployTeam(teamVersion, scope, overrides);
  }

  connectProjects(
    scope: LibraryScope,
    deploymentId: string,
    projectIds: readonly string[]
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    if (dep.scope.scopeType === "shared") {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        "Shared team deployments are bound exclusively to their owning project."
      );
    }
    const merged = [...new Set([...dep.connectedProjectIds, ...projectIds])];
    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      connectedProjectIds: merged,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  disconnectProject(
    scope: LibraryScope,
    deploymentId: string,
    projectId: string,
    hooks?: UndeployHooks
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    if (dep.scope.scopeType === "shared") {
      throw new DeploymentDomainError(
        "INVALID_INPUT",
        "Use undeployTeam to disconnect a shared project team."
      );
    }
    const nextProjects = dep.connectedProjectIds.filter((id) => id !== projectId);
    if (nextProjects.length === 0) {
      this.stopActiveWork(deploymentId, hooks);
    }
    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      connectedProjectIds: nextProjects,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  addMember(
    scope: LibraryScope,
    deploymentId: string,
    member: TeamDefinitionMember
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    const nextMembers = [...dep.members, { ...member, groups: [...member.groups] }];
    const validation = validateTeamDefinitionMembers(
      nextMembers,
      { leaderMode: dep.leaderMode, leaderAgentId: dep.leaderAgentId },
      dep.groups
    );
    if (!validation.ok) {
      throw new DeploymentDomainError(
        validation.code ?? "INVALID_INPUT",
        validation.message ?? "Cannot add member."
      );
    }

    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      members: nextMembers,
      aiMemberCount: validation.aiMemberCount,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  async addMemberAsync(
    scope: LibraryScope,
    deploymentId: string,
    member: TeamDefinitionMember
  ): Promise<TeamDeployment> {
    await Promise.resolve();
    return this.addMember(scope, deploymentId, member);
  }

  removeMember(
    scope: LibraryScope,
    deploymentId: string,
    agentId: string
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    const nextMembers = dep.members.filter((m) => m.agentId !== agentId);
    const nextLeaderAgentId = dep.leaderAgentId === agentId ? null : dep.leaderAgentId;
    const validation = validateTeamDefinitionMembers(
      nextMembers,
      { leaderMode: dep.leaderMode, leaderAgentId: nextLeaderAgentId },
      dep.groups
    );

    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      leaderAgentId: nextLeaderAgentId,
      members: nextMembers,
      aiMemberCount: validation.aiMemberCount,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  replaceMember(
    scope: LibraryScope,
    deploymentId: string,
    existingAgentId: string,
    replacement: TeamDefinitionMember
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    const index = dep.members.findIndex((m) => m.agentId === existingAgentId);
    if (index === -1) {
      throw new DeploymentDomainError("NOT_AVAILABLE", `Member '${existingAgentId}' not found.`);
    }
    const nextMembers = dep.members.map((m, i) =>
      i === index ? { ...replacement, groups: [...replacement.groups] } : m
    );
    const nextLeaderAgentId =
      dep.leaderAgentId === existingAgentId ? replacement.agentId : dep.leaderAgentId;

    const validation = validateTeamDefinitionMembers(
      nextMembers,
      { leaderMode: dep.leaderMode, leaderAgentId: nextLeaderAgentId },
      dep.groups
    );
    if (!validation.ok) {
      throw new DeploymentDomainError(
        validation.code ?? "INVALID_INPUT",
        validation.message ?? "Cannot replace member."
      );
    }

    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      leaderAgentId: nextLeaderAgentId,
      members: nextMembers,
      aiMemberCount: validation.aiMemberCount,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  addGroup(
    scope: LibraryScope,
    deploymentId: string,
    group: TeamGroupDefinition
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    const nextGroups = [...dep.groups, group];
    const check = validateGroups(nextGroups);
    if (check && !check.ok) {
      throw new DeploymentDomainError(
        check.code ?? "INVALID_INPUT",
        check.message ?? "Invalid group definition."
      );
    }
    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      groups: nextGroups,
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  registerActiveWork(
    deploymentId: string,
    work: { readonly schedules?: readonly string[]; readonly activeRunIds?: readonly string[] }
  ): void {
    const tracker = this.activeWork.get(deploymentId);
    if (!tracker) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found.");
    }
    for (const s of work.schedules ?? []) {
      tracker.schedules.add(s);
    }
    for (const r of work.activeRunIds ?? []) {
      tracker.activeRunIds.add(r);
    }
  }

  private stopActiveWork(deploymentId: string, hooks?: UndeployHooks): void {
    const tracker = this.activeWork.get(deploymentId);
    if (!tracker) {
      return;
    }
    for (const scheduleId of tracker.schedules) {
      hooks?.onStopSchedule?.(scheduleId);
    }
    for (const runId of tracker.activeRunIds) {
      hooks?.onStopRun?.(runId);
    }
    tracker.schedules.clear();
    tracker.activeRunIds.clear();
  }

  undeployTeam(
    scope: LibraryScope,
    deploymentId: string,
    hooks?: UndeployHooks
  ): TeamDeployment {
    const dep = this.getMutable(scope, deploymentId);
    this.stopActiveWork(deploymentId, hooks);

    if (dep.scope.scopeType === "shared") {
      const sharedKey = `${dep.scope.installationId}:${dep.scope.projectId}`;
      if (this.sharedDeploymentByProject.get(sharedKey) === deploymentId) {
        this.sharedDeploymentByProject.delete(sharedKey);
      }
    }

    const updated: TeamDeployment = {
      ...dep,
      deploymentVersion: dep.deploymentVersion + 1,
      status: "Undeployed",
      updatedAt: this.clock()
    };
    this.deployments.set(deploymentId, updated);
    return updated;
  }

  recordDeploymentActivity(
    deploymentId: string,
    entry: { readonly threadId: string; readonly projectId?: string; readonly summary: string }
  ): DeploymentHistoryEntry {
    const list = this.historyByDeployment.get(deploymentId);
    if (!list) {
      throw new DeploymentDomainError("NOT_AVAILABLE", "Deployment not found.");
    }
    const item: DeploymentHistoryEntry = {
      entryId: this.nextId("hist"),
      deploymentId,
      threadId: entry.threadId,
      projectId: entry.projectId,
      summary: entry.summary,
      recordedAt: this.clock()
    };
    list.push(item);
    return item;
  }

  getDeploymentHistory(
    scope: LibraryScope,
    deploymentId: string,
    access: HistoryAccessChecker
  ): readonly DeploymentHistoryEntry[] {
    this.getMutable(scope, deploymentId);
    const list = this.historyByDeployment.get(deploymentId) ?? [];
    return list.filter((entry) => !entry.projectId || access.hasProjectAccess(entry.projectId));
  }

  getDeployment(scope: LibraryScope, deploymentId: string): TeamDeployment {
    return this.getMutable(scope, deploymentId);
  }

  listDeployments(scope: LibraryScope): readonly TeamDeployment[] {
    const target = scopeKey(scope);
    const out: TeamDeployment[] = [];
    for (const dep of this.deployments.values()) {
      if (scopeKey(dep.scope) === target) {
        out.push(dep);
      }
    }
    return out;
  }
}

export function deployTeam(
  manager: DeploymentManager,
  teamVersion: TeamDefinition,
  scope: LibraryScope,
  overrides: DeploymentOverrides = {}
): TeamDeployment {
  return manager.deployTeam(teamVersion, scope, overrides);
}
