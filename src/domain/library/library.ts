import {
  RELEASE_REVIEW_TEAM_PRESET,
  ROLES_BY_ID,
  TEAM_TEMPLATES_BY_ID
} from "./catalog.js";
import { cloneDefinition, exportDefinitionJson, importDefinitionJson } from "./sanitization.js";
import type {
  AgentDefinition,
  AutonomyLevel,
  DefinitionKind,
  DefinitionVersionDiff,
  LeaderMode,
  LeaderPermissionPreset,
  LibraryScope,
  ModelTier,
  NaturalLanguageAgentGenerator,
  NaturalLanguageTeamGenerator,
  PermissionPreset,
  ReportFormat,
  ReportTarget,
  RoleId,
  ShareGrant,
  SharePermission,
  ShareVisibility,
  StoredDefinition,
  TeamDefinition,
  TeamDefinitionMember,
  TeamGroupDefinition
} from "./types.js";
import { LibraryDomainError } from "./types.js";
import {
  cleanDisplayName,
  normalizeDefinitionName,
  scopeKey,
  validateTeamDefinitionMembers
} from "./validation.js";

export interface CreateAgentFromTemplateInput {
  readonly roleId: RoleId;
  readonly name?: string;
  readonly goal?: string;
  readonly instructions?: string;
  readonly skills?: readonly string[];
  readonly modelTier?: ModelTier;
  readonly autonomyLevel?: AutonomyLevel;
  readonly reportTarget?: ReportTarget;
  readonly reportFormat?: ReportFormat;
}

export interface CreateAgentBlankInput {
  readonly roleId: RoleId;
  readonly name: string;
  readonly goal: string;
  readonly instructions: string;
  readonly skills?: readonly string[];
  readonly modelTier?: ModelTier;
  readonly permissionPreset?: PermissionPreset;
  readonly autonomyLevel?: AutonomyLevel;
  readonly reportTarget?: ReportTarget;
  readonly reportFormat?: ReportFormat;
}

export interface UpdateAgentDraftPatch {
  readonly name?: string;
  readonly goal?: string;
  readonly instructions?: string;
  readonly skills?: readonly string[];
  readonly modelTier?: ModelTier;
  readonly permissionPreset?: PermissionPreset;
  readonly autonomyLevel?: AutonomyLevel;
  readonly reportTarget?: ReportTarget;
  readonly reportFormat?: ReportFormat;
}

export interface CreateTeamFromTemplateInput {
  readonly templateId: string;
  readonly name?: string;
  readonly purpose?: string;
  readonly leaderPreset?: LeaderPermissionPreset;
}

export interface CreateTeamBlankInput {
  readonly name: string;
  readonly purpose: string;
  readonly leaderMode: LeaderMode;
  readonly leaderAgentId?: string | null;
  readonly leaderPreset?: LeaderPermissionPreset;
  readonly members?: readonly TeamDefinitionMember[];
  readonly groups?: readonly TeamGroupDefinition[];
}

export interface UpdateTeamDraftPatch {
  readonly name?: string;
  readonly purpose?: string;
  readonly leaderMode?: LeaderMode;
  readonly leaderAgentId?: string | null;
  readonly leaderPreset?: LeaderPermissionPreset;
  readonly members?: readonly TeamDefinitionMember[];
  readonly groups?: readonly TeamGroupDefinition[];
}

export function compareDefinitionVersions(
  before: StoredDefinition,
  after: StoredDefinition
): DefinitionVersionDiff {
  if (before.definitionId !== after.definitionId) {
    throw new LibraryDomainError("INVALID_INPUT", "Cannot compare versions of different definitions.");
  }

  const ignoredKeys = new Set([
    "version",
    "publishedVersion",
    "restoredFromVersion",
    "createdAt",
    "updatedAt",
    "normalizedName"
  ]);

  const beforeRec = before as unknown as Record<string, unknown>;
  const afterRec = after as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)]);

  const changedFields: string[] = [];
  const changes: Record<string, { before: unknown; after: unknown }> = {};

  for (const key of keys) {
    if (ignoredKeys.has(key)) {
      continue;
    }
    const left = beforeRec[key];
    const right = afterRec[key];
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      changedFields.push(key);
      changes[key] = { before: left, after: right };
    }
  }

  return {
    definitionId: before.definitionId,
    fromVersion: before.version,
    toVersion: after.version,
    changedFields,
    changes
  };
}

interface DefinitionRecord {
  latest: StoredDefinition;
  readonly versions: Map<number, StoredDefinition>;
  shareGrant: ShareGrant | null;
}

/**
 * In-memory authoritative domain service for Agent and Team definitions (P01-P03, P09).
 * Uses synchronous atomic key reservations to prevent duplicate names and second shared teams
 * even under concurrent async save calls. Ready to back onto Track A's Forge SQL storage port.
 */
export class DefinitionLibrary {
  private readonly records = new Map<string, DefinitionRecord>();
  private readonly nameIndex = new Map<string, string>(); // `${scopeKey}:${kind}:${normalizedName}` -> definitionId
  private readonly sharedTeamByProject = new Map<string, string>(); // `${installationId}:${projectId}` -> definitionId
  private readonly clock: () => string;
  private sequence = 0;

  constructor(options?: { now?: () => string }) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  private nextId(prefix: DefinitionKind): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  private nameIndexKey(scope: LibraryScope, kind: DefinitionKind, normalizedName: string): string {
    return `${scopeKey(scope)}:${kind}:${normalizedName}`;
  }

  private sharedProjectKey(scope: LibraryScope): string | null {
    if (scope.scopeType !== "shared") {
      return null;
    }
    return `${scope.installationId}:${scope.projectId}`;
  }

  private assertScopeAccess(scope: LibraryScope, record: DefinitionRecord): void {
    if (scopeKey(record.latest.scope) !== scopeKey(scope)) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition is not available in this scope.");
    }
  }

  private reserveNameOrThrow(
    scope: LibraryScope,
    kind: DefinitionKind,
    normalizedName: string,
    definitionId: string,
    previousNormalizedName?: string
  ): void {
    const targetKey = this.nameIndexKey(scope, kind, normalizedName);
    const existingOwner = this.nameIndex.get(targetKey);
    if (existingOwner && existingOwner !== definitionId) {
      throw new LibraryDomainError(
        "DUPLICATE_NAME",
        `A ${kind} named '${normalizedName}' already exists in this scope.`
      );
    }
    if (previousNormalizedName && previousNormalizedName !== normalizedName) {
      const oldKey = this.nameIndexKey(scope, kind, previousNormalizedName);
      if (this.nameIndex.get(oldKey) === definitionId) {
        this.nameIndex.delete(oldKey);
      }
    }
    this.nameIndex.set(targetKey, definitionId);
  }

  private reserveSharedTeamSlotOrThrow(scope: LibraryScope, definitionId: string): void {
    const projKey = this.sharedProjectKey(scope);
    if (!projKey) {
      return;
    }
    const existing = this.sharedTeamByProject.get(projKey);
    if (existing && existing !== definitionId) {
      throw new LibraryDomainError(
        "SHARED_TEAM_ALREADY_EXISTS",
        `Project '${scope.scopeType === "shared" ? scope.projectId : ""}' already has a shared AI team.`
      );
    }
    this.sharedTeamByProject.set(projKey, definitionId);
  }

  private storeNewDefinition<T extends StoredDefinition>(definition: T): T {
    this.reserveNameOrThrow(definition.scope, definition.kind, definition.normalizedName, definition.definitionId);
    if (definition.kind === "team") {
      try {
        this.reserveSharedTeamSlotOrThrow(definition.scope, definition.definitionId);
      } catch (err) {
        this.nameIndex.delete(
          this.nameIndexKey(definition.scope, definition.kind, definition.normalizedName)
        );
        throw err;
      }
    }
    const versions = new Map<number, StoredDefinition>();
    versions.set(definition.version, definition);
    this.records.set(definition.definitionId, {
      latest: definition,
      versions,
      shareGrant: null
    });
    return definition;
  }

  createAgentFromTemplate(scope: LibraryScope, input: CreateAgentFromTemplateInput): AgentDefinition {
    const role = ROLES_BY_ID.get(input.roleId);
    if (!role) {
      throw new LibraryDomainError("INVALID_INPUT", `Unknown role '${input.roleId}'.`);
    }
    const displayName = cleanDisplayName(input.name ?? role.displayName);
    const normalizedName = normalizeDefinitionName(displayName);
    const now = this.clock();

    const agent: AgentDefinition = {
      definitionId: this.nextId("agent"),
      kind: "agent",
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "template",
      name: displayName,
      normalizedName,
      roleId: role.id,
      goal: input.goal ?? role.defaultGoal,
      instructions: input.instructions ?? role.defaultInstructions,
      modelTier: input.modelTier ?? "Auto",
      skills: input.skills ? [...input.skills] : [...role.defaultSkills],
      permissionPreset: role.defaultPermissionPreset,
      autonomyLevel: input.autonomyLevel ?? "B",
      reportTarget: input.reportTarget ?? "owner_dm",
      reportFormat: input.reportFormat ?? "Brief",
      createdAt: now,
      updatedAt: now
    };

    return this.storeNewDefinition(agent);
  }

  createAgentBlank(scope: LibraryScope, input: CreateAgentBlankInput): AgentDefinition {
    const role = ROLES_BY_ID.get(input.roleId);
    if (!role) {
      throw new LibraryDomainError("INVALID_INPUT", `Unknown role '${input.roleId}'.`);
    }
    const displayName = cleanDisplayName(input.name);
    const normalizedName = normalizeDefinitionName(displayName);
    const now = this.clock();

    const agent: AgentDefinition = {
      definitionId: this.nextId("agent"),
      kind: "agent",
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "blank",
      name: displayName,
      normalizedName,
      roleId: role.id,
      goal: input.goal,
      instructions: input.instructions,
      modelTier: input.modelTier ?? "Auto",
      skills: input.skills ? [...input.skills] : [],
      permissionPreset: input.permissionPreset ?? role.defaultPermissionPreset,
      autonomyLevel: input.autonomyLevel ?? "B",
      reportTarget: input.reportTarget ?? "owner_dm",
      reportFormat: input.reportFormat ?? "Brief",
      createdAt: now,
      updatedAt: now
    };

    return this.storeNewDefinition(agent);
  }

  createAgentFromNaturalLanguage(
    scope: LibraryScope,
    prompt: string,
    generator: NaturalLanguageAgentGenerator
  ): AgentDefinition {
    if (prompt.trim().length === 0) {
      throw new LibraryDomainError("INVALID_INPUT", "Natural language prompt cannot be empty.");
    }
    const draft = generator.generate(prompt);
    const role = ROLES_BY_ID.get(draft.roleId);
    if (!role) {
      throw new LibraryDomainError("INVALID_INPUT", `Generator produced unknown role '${draft.roleId}'.`);
    }
    const displayName = cleanDisplayName(draft.name);
    const normalizedName = normalizeDefinitionName(displayName);
    const now = this.clock();

    const agent: AgentDefinition = {
      definitionId: this.nextId("agent"),
      kind: "agent",
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "natural_language",
      name: displayName,
      normalizedName,
      roleId: role.id,
      goal: draft.goal,
      instructions: draft.instructions,
      modelTier: draft.modelTier ?? "Auto",
      skills: draft.skills ? [...draft.skills] : [...role.defaultSkills],
      permissionPreset: role.defaultPermissionPreset,
      autonomyLevel: draft.autonomyLevel ?? "B",
      reportTarget: "owner_dm",
      reportFormat: "Brief",
      createdAt: now,
      updatedAt: now
    };

    return this.storeNewDefinition(agent);
  }

  /**
   * Async wrapper simulating concurrent save attempts against the atomic name index.
   */
  async createAgentAsync(
    scope: LibraryScope,
    input: CreateAgentFromTemplateInput
  ): Promise<AgentDefinition> {
    await Promise.resolve();
    return this.createAgentFromTemplate(scope, input);
  }

  createTeamFromTemplate(scope: LibraryScope, input: CreateTeamFromTemplateInput): TeamDefinition {
    const template =
      input.templateId === RELEASE_REVIEW_TEAM_PRESET.id
        ? RELEASE_REVIEW_TEAM_PRESET
        : TEAM_TEMPLATES_BY_ID.get(input.templateId);
    if (!template) {
      throw new LibraryDomainError("INVALID_INPUT", `Unknown team template '${input.templateId}'.`);
    }

    const displayName = cleanDisplayName(input.name ?? template.name);
    const normalizedName = normalizeDefinitionName(displayName);
    const now = this.clock();

    const members: TeamDefinitionMember[] = template.members.map((member, index) => ({
      agentId: `tpl-${template.id.toLowerCase()}-member-${index + 1}`,
      roleId: member.roleId,
      isHuman: false,
      teamRole: member.teamRole ?? "member",
      groups: [],
      requiresConsent: member.requiresConsent === true
    }));

    const leaderMember =
      template.leaderMode === "ai_leader" && template.leaderRoleId
        ? members.find((m) => m.roleId === template.leaderRoleId)
        : undefined;

    const validation = validateTeamDefinitionMembers(members, {
      leaderMode: template.leaderMode,
      leaderAgentId: leaderMember?.agentId ?? null
    });
    if (!validation.ok) {
      throw new LibraryDomainError(validation.code ?? "INVALID_INPUT", validation.message ?? "Invalid team.");
    }

    const team: TeamDefinition = {
      definitionId: this.nextId("team"),
      kind: "team",
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "template",
      name: displayName,
      normalizedName,
      templateId: template.id,
      purpose: input.purpose ?? template.description,
      leaderMode: template.leaderMode,
      leaderAgentId: leaderMember?.agentId ?? null,
      leaderPreset: input.leaderPreset ?? "Manager",
      members,
      groups: [],
      extraProcedures: [...template.extraProcedures],
      createdAt: now,
      updatedAt: now
    };

    return this.storeNewDefinition(team);
  }

  createTeamBlank(scope: LibraryScope, input: CreateTeamBlankInput): TeamDefinition {
    const displayName = cleanDisplayName(input.name);
    const normalizedName = normalizeDefinitionName(displayName);
    const members = input.members ? input.members.map((m) => ({ ...m, groups: [...m.groups] })) : [];
    const groups = input.groups ? input.groups.map((g) => ({ ...g })) : [];
    const leaderAgentId = input.leaderMode === "ai_leader" ? (input.leaderAgentId ?? null) : null;

    const validation = validateTeamDefinitionMembers(
      members,
      { leaderMode: input.leaderMode, leaderAgentId },
      groups
    );
    if (!validation.ok) {
      throw new LibraryDomainError(validation.code ?? "INVALID_INPUT", validation.message ?? "Invalid team.");
    }

    const now = this.clock();
    const team: TeamDefinition = {
      definitionId: this.nextId("team"),
      kind: "team",
      scope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "blank",
      name: displayName,
      normalizedName,
      templateId: null,
      purpose: input.purpose,
      leaderMode: input.leaderMode,
      leaderAgentId,
      leaderPreset: input.leaderPreset ?? "Manager",
      members,
      groups,
      extraProcedures: [],
      createdAt: now,
      updatedAt: now
    };

    return this.storeNewDefinition(team);
  }

  createTeamFromNaturalLanguage(
    scope: LibraryScope,
    prompt: string,
    generator: NaturalLanguageTeamGenerator
  ): TeamDefinition {
    if (prompt.trim().length === 0) {
      throw new LibraryDomainError("INVALID_INPUT", "Natural language prompt cannot be empty.");
    }
    const generated = generator.generate(prompt);
    const members: TeamDefinitionMember[] = generated.memberRoles.map((roleId, idx) => ({
      agentId: `nl-member-${idx + 1}`,
      roleId,
      isHuman: false,
      teamRole: "member",
      groups: []
    }));
    const leaderMember =
      generated.leaderMode === "ai_leader" && generated.leaderRoleId
        ? members.find((m) => m.roleId === generated.leaderRoleId)
        : undefined;

    const team = this.createTeamBlank(scope, {
      name: generated.name,
      purpose: generated.purpose,
      leaderMode: generated.leaderMode,
      leaderAgentId: leaderMember?.agentId ?? null,
      members
    });

    const record = this.records.get(team.definitionId);
    const updated: TeamDefinition = { ...team, createdVia: "natural_language" };
    if (record) {
      record.latest = updated;
      record.versions.set(updated.version, updated);
    }
    return updated;
  }

  saveAgentDraft(
    scope: LibraryScope,
    definitionId: string,
    expectedVersion: number,
    patch: UpdateAgentDraftPatch
  ): AgentDefinition {
    const record = this.records.get(definitionId);
    if (!record || record.latest.kind !== "agent") {
      throw new LibraryDomainError("NOT_AVAILABLE", "Agent definition not found.");
    }
    this.assertScopeAccess(scope, record);
    if (record.latest.version !== expectedVersion) {
      throw new LibraryDomainError(
        "VERSION_CONFLICT",
        `Expected version ${expectedVersion}, but current version is ${record.latest.version}.`
      );
    }

    const current = record.latest;
    const nextDisplayName = patch.name !== undefined ? cleanDisplayName(patch.name) : current.name;
    const nextNormalizedName = normalizeDefinitionName(nextDisplayName);
    this.reserveNameOrThrow(scope, "agent", nextNormalizedName, definitionId, current.normalizedName);

    const nextVersion = current.version + 1;
    const updated: AgentDefinition = {
      ...current,
      version: nextVersion,
      status: "Draft",
      name: nextDisplayName,
      normalizedName: nextNormalizedName,
      goal: patch.goal ?? current.goal,
      instructions: patch.instructions ?? current.instructions,
      skills: patch.skills ? [...patch.skills] : current.skills,
      modelTier: patch.modelTier ?? current.modelTier,
      permissionPreset: patch.permissionPreset ?? current.permissionPreset,
      autonomyLevel: patch.autonomyLevel ?? current.autonomyLevel,
      reportTarget: patch.reportTarget ?? current.reportTarget,
      reportFormat: patch.reportFormat ?? current.reportFormat,
      updatedAt: this.clock()
    };

    record.latest = updated;
    record.versions.set(nextVersion, updated);
    return updated;
  }

  saveTeamDraft(
    scope: LibraryScope,
    definitionId: string,
    expectedVersion: number,
    patch: UpdateTeamDraftPatch
  ): TeamDefinition {
    const record = this.records.get(definitionId);
    if (!record || record.latest.kind !== "team") {
      throw new LibraryDomainError("NOT_AVAILABLE", "Team definition not found.");
    }
    this.assertScopeAccess(scope, record);
    if (record.latest.version !== expectedVersion) {
      throw new LibraryDomainError(
        "VERSION_CONFLICT",
        `Expected version ${expectedVersion}, but current version is ${record.latest.version}.`
      );
    }

    const current = record.latest;
    const nextMembers = patch.members ?? current.members;
    const nextGroups = patch.groups ?? current.groups;
    const nextLeaderMode = patch.leaderMode ?? current.leaderMode;
    const nextLeaderAgentId =
      patch.leaderAgentId !== undefined ? patch.leaderAgentId : current.leaderAgentId;

    const validation = validateTeamDefinitionMembers(
      nextMembers,
      { leaderMode: nextLeaderMode, leaderAgentId: nextLeaderAgentId },
      nextGroups
    );
    if (!validation.ok) {
      throw new LibraryDomainError(validation.code ?? "INVALID_INPUT", validation.message ?? "Invalid team.");
    }

    const nextDisplayName = patch.name !== undefined ? cleanDisplayName(patch.name) : current.name;
    const nextNormalizedName = normalizeDefinitionName(nextDisplayName);
    this.reserveNameOrThrow(scope, "team", nextNormalizedName, definitionId, current.normalizedName);

    const nextVersion = current.version + 1;
    const updated: TeamDefinition = {
      ...current,
      version: nextVersion,
      status: "Draft",
      name: nextDisplayName,
      normalizedName: nextNormalizedName,
      purpose: patch.purpose ?? current.purpose,
      leaderMode: nextLeaderMode,
      leaderAgentId: nextLeaderMode === "ai_leader" ? nextLeaderAgentId : null,
      leaderPreset: patch.leaderPreset ?? current.leaderPreset,
      members: nextMembers.map((m) => ({ ...m, groups: [...m.groups] })),
      groups: nextGroups.map((g) => ({ ...g })),
      updatedAt: this.clock()
    };

    record.latest = updated;
    record.versions.set(nextVersion, updated);
    return updated;
  }

  publishDefinition(
    scope: LibraryScope,
    definitionId: string,
    expectedVersion: number
  ): StoredDefinition {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(scope, record);
    if (record.latest.version !== expectedVersion) {
      throw new LibraryDomainError(
        "VERSION_CONFLICT",
        `Expected version ${expectedVersion}, but current version is ${record.latest.version}.`
      );
    }

    const published: StoredDefinition = {
      ...record.latest,
      status: "Active",
      publishedVersion: record.latest.version,
      requiresRebinding: false,
      updatedAt: this.clock()
    };

    record.latest = published;
    record.versions.set(published.version, published);
    return published;
  }

  restoreVersion(
    scope: LibraryScope,
    definitionId: string,
    targetVersion: number,
    expectedVersion: number
  ): StoredDefinition {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(scope, record);
    if (record.latest.version !== expectedVersion) {
      throw new LibraryDomainError(
        "VERSION_CONFLICT",
        `Expected version ${expectedVersion}, but current version is ${record.latest.version}.`
      );
    }
    const historical = record.versions.get(targetVersion);
    if (!historical) {
      throw new LibraryDomainError("NOT_AVAILABLE", `Version ${targetVersion} does not exist.`);
    }

    const nextVersion = record.latest.version + 1;
    this.reserveNameOrThrow(
      scope,
      historical.kind,
      historical.normalizedName,
      definitionId,
      record.latest.normalizedName
    );

    const restored: StoredDefinition = {
      ...historical,
      version: nextVersion,
      publishedVersion: record.latest.publishedVersion,
      restoredFromVersion: targetVersion,
      status: "Draft",
      updatedAt: this.clock()
    };

    record.latest = restored;
    record.versions.set(nextVersion, restored);
    return restored;
  }

  cloneAgent(
    targetScope: LibraryScope,
    sourceDefinitionId: string,
    options: { readonly newName: string; readonly sourceScope?: LibraryScope }
  ): AgentDefinition {
    const record = this.records.get(sourceDefinitionId);
    if (!record || record.latest.kind !== "agent") {
      throw new LibraryDomainError("NOT_AVAILABLE", "Source agent definition not found.");
    }
    const sourceScope = options.sourceScope ?? targetScope;
    const isOwner = scopeKey(record.latest.scope) === scopeKey(sourceScope);
    if (!isOwner && !this.canAccessShared(record, sourceScope, "clone")) {
      throw new LibraryDomainError("NOT_AVAILABLE", "No clone permission for source definition.");
    }

    const cloned = cloneDefinition(record.latest as unknown as Record<string, unknown>, {
      newName: options.newName,
      targetScope,
      definitionId: this.nextId("agent"),
      nowIso: this.clock()
    }) as AgentDefinition;

    return this.storeNewDefinition(cloned);
  }

  shareDefinition(
    ownerScope: LibraryScope,
    definitionId: string,
    input: {
      readonly visibility: ShareVisibility;
      readonly allowedAccountIds?: readonly string[];
      readonly allowedProjectIds?: readonly string[];
      readonly permissions: readonly SharePermission[];
      readonly sharedByAccountId: string;
    }
  ): ShareGrant {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(ownerScope, record);

    const grant: ShareGrant = {
      visibility: input.visibility,
      allowedAccountIds: [...(input.allowedAccountIds ?? [])],
      allowedProjectIds: [...(input.allowedProjectIds ?? [])],
      permissions: [...new Set(input.permissions)],
      sharedByAccountId: input.sharedByAccountId,
      sharedAt: this.clock()
    };
    record.shareGrant = grant;
    return grant;
  }

  private canAccessShared(
    record: DefinitionRecord,
    requesterScope: LibraryScope,
    requiredPermission: SharePermission
  ): boolean {
    const grant = record.shareGrant;
    if (!grant || grant.visibility === "private") {
      return false;
    }
    if (!grant.permissions.includes(requiredPermission)) {
      return false;
    }
    if (record.latest.scope.installationId !== requesterScope.installationId) {
      return false;
    }
    if (grant.visibility === "specific_users" && requesterScope.scopeType === "personal") {
      return grant.allowedAccountIds.includes(requesterScope.ownerAccountId);
    }
    if (grant.visibility === "project" && requesterScope.scopeType === "shared") {
      return grant.allowedProjectIds.includes(requesterScope.projectId);
    }
    return false;
  }

  exportDefinition(scope: LibraryScope, definitionId: string): string {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(scope, record);
    return exportDefinitionJson(record.latest as unknown as Record<string, unknown>);
  }

  importDefinition(
    targetScope: LibraryScope,
    rawJson: string,
    options?: { readonly newName?: string }
  ): StoredDefinition {
    const tentative = importDefinitionJson(rawJson, {
      targetScope,
      newName: options?.newName,
      nowIso: this.clock()
    });
    const withId: StoredDefinition = {
      ...tentative,
      definitionId: this.nextId(tentative.kind)
    };
    return this.storeNewDefinition(withId);
  }

  getLatest(scope: LibraryScope, definitionId: string): StoredDefinition {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(scope, record);
    return record.latest;
  }

  getVersion(scope: LibraryScope, definitionId: string, version: number): StoredDefinition {
    const record = this.records.get(definitionId);
    if (!record) {
      throw new LibraryDomainError("NOT_AVAILABLE", "Definition not found.");
    }
    this.assertScopeAccess(scope, record);
    const snapshot = record.versions.get(version);
    if (!snapshot) {
      throw new LibraryDomainError("NOT_AVAILABLE", `Version ${version} not found.`);
    }
    return snapshot;
  }

  listDefinitions(scope: LibraryScope, kind?: DefinitionKind): readonly StoredDefinition[] {
    const targetKey = scopeKey(scope);
    const results: StoredDefinition[] = [];
    for (const record of this.records.values()) {
      if (scopeKey(record.latest.scope) !== targetKey) {
        continue;
      }
      if (kind && record.latest.kind !== kind) {
        continue;
      }
      results.push(record.latest);
    }
    return results;
  }
}
