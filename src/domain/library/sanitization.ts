import { ROLES_BY_ID } from "./catalog.js";
import type {
  AgentDefinition,
  AutonomyLevel,
  LibraryScope,
  ModelTier,
  PermissionPreset,
  ReportFormat,
  ReportTarget,
  RoleId,
  TeamDefinition,
  TeamDefinitionMember,
  TeamGroupDefinition
} from "./types.js";
import { LibraryDomainError } from "./types.js";
import { cleanDisplayName, normalizeDefinitionName, validateTeamDefinitionMembers } from "./validation.js";

/**
 * Portable JSON envelope for exporting and importing agent or team definitions.
 * Strictly allowlisted fields only: secrets, auth grants, execution permissions,
 * conversations, memories, task history, and Jira evidence are NEVER included.
 */
export interface PortableAgentPayload {
  readonly schemaVersion: "docket.definition.v1";
  readonly kind: "agent";
  readonly name: string;
  readonly roleId: RoleId;
  readonly goal: string;
  readonly instructions: string;
  readonly modelTier: ModelTier;
  readonly skills: readonly string[];
  readonly permissionPreset: PermissionPreset;
  readonly autonomyLevel: AutonomyLevel;
  readonly reportTarget: ReportTarget;
  readonly reportFormat: ReportFormat;
}

export interface PortableTeamPayload {
  readonly schemaVersion: "docket.definition.v1";
  readonly kind: "team";
  readonly name: string;
  readonly templateId: string | null;
  readonly purpose: string;
  readonly leaderMode: "user_leader" | "ai_leader" | "leaderless";
  readonly leaderAgentId: string | null;
  readonly leaderPreset: "Coordinator" | "Advisor" | "Manager" | "Director" | "Custom";
  readonly members: readonly TeamDefinitionMember[];
  readonly groups: readonly TeamGroupDefinition[];
  readonly extraProcedures: readonly string[];
}

export type PortableDefinitionPayload = PortableAgentPayload | PortableTeamPayload;

function sanitizeStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function sanitizeRoleId(value: unknown): RoleId {
  if (typeof value === "string" && ROLES_BY_ID.has(value as RoleId)) {
    return value as RoleId;
  }
  return "Custom";
}

function sanitizeModelTier(value: unknown): ModelTier {
  const valid: readonly ModelTier[] = ["Auto", "Fast", "Standard", "Reasoning", "Summary"];
  return typeof value === "string" && valid.includes(value as ModelTier) ? (value as ModelTier) : "Auto";
}

function sanitizeAutonomy(value: unknown): AutonomyLevel {
  const valid: readonly AutonomyLevel[] = ["A", "B", "C", "D"];
  return typeof value === "string" && valid.includes(value as AutonomyLevel) ? (value as AutonomyLevel) : "B";
}

function sanitizePermissionPreset(value: unknown, roleId: RoleId): PermissionPreset {
  const valid: readonly PermissionPreset[] = ["Read Only", "Assistant", "Collaborator", "Operator", "Custom"];
  if (typeof value === "string" && valid.includes(value as PermissionPreset)) {
    return value as PermissionPreset;
  }
  return ROLES_BY_ID.get(roleId)?.defaultPermissionPreset ?? "Read Only";
}

function sanitizeReportTarget(value: unknown): ReportTarget {
  const valid: readonly ReportTarget[] = [
    "owner_dm",
    "team_leader",
    "team_channel",
    "activity_log_only",
    "conditional"
  ];
  return typeof value === "string" && valid.includes(value as ReportTarget)
    ? (value as ReportTarget)
    : "owner_dm";
}

function sanitizeReportFormat(value: unknown): ReportFormat {
  const valid: readonly ReportFormat[] = ["Brief", "Detailed", "Summary"];
  return typeof value === "string" && valid.includes(value as ReportFormat)
    ? (value as ReportFormat)
    : "Brief";
}

function sanitizeMembers(value: unknown): readonly TeamDefinitionMember[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: TeamDefinitionMember[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec["agentId"] !== "string" || rec["agentId"].trim().length === 0) {
      continue;
    }
    const teamRole =
      rec["teamRole"] === "advisor" || rec["teamRole"] === "reviewer" || rec["teamRole"] === "member"
        ? rec["teamRole"]
        : "member";
    result.push({
      agentId: rec["agentId"].trim(),
      roleId: sanitizeRoleId(rec["roleId"]),
      isHuman: rec["isHuman"] === true,
      teamRole,
      groups: sanitizeStringArray(rec["groups"]),
      requiresConsent: rec["requiresConsent"] === true
    });
  }
  return result;
}

function sanitizeGroups(value: unknown): readonly TeamGroupDefinition[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: TeamGroupDefinition[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec["groupId"] !== "string" || typeof rec["name"] !== "string") {
      continue;
    }
    result.push({
      groupId: rec["groupId"].trim(),
      name: rec["name"].trim(),
      roleDescription: typeof rec["roleDescription"] === "string" ? rec["roleDescription"] : undefined,
      parentGroupId: null,
      subLeaderId: null
    });
  }
  return result;
}

/**
 * Extracts ONLY portable, non-sensitive definition fields.
 * Never retains secrets, tokens, authGrants, executionPermissions, conversations,
 * memories, taskHistory, jiraEvidence, or owner credentials.
 */
export function toPortableDefinition(source: Record<string, unknown>): PortableDefinitionPayload {
  const kind = source["kind"];
  if (kind === "agent") {
    const roleId = sanitizeRoleId(source["roleId"]);
    const rawName = typeof source["name"] === "string" ? source["name"] : roleId;
    return {
      schemaVersion: "docket.definition.v1",
      kind: "agent",
      name: cleanDisplayName(rawName),
      roleId,
      goal: typeof source["goal"] === "string" ? source["goal"] : "",
      instructions: typeof source["instructions"] === "string" ? source["instructions"] : "",
      modelTier: sanitizeModelTier(source["modelTier"]),
      skills: sanitizeStringArray(source["skills"]),
      permissionPreset: sanitizePermissionPreset(source["permissionPreset"], roleId),
      autonomyLevel: sanitizeAutonomy(source["autonomyLevel"]),
      reportTarget: sanitizeReportTarget(source["reportTarget"]),
      reportFormat: sanitizeReportFormat(source["reportFormat"])
    };
  }

  if (kind === "team") {
    const rawName = typeof source["name"] === "string" ? source["name"] : "Imported Team";
    const leaderMode =
      source["leaderMode"] === "user_leader" ||
      source["leaderMode"] === "ai_leader" ||
      source["leaderMode"] === "leaderless"
        ? source["leaderMode"]
        : "ai_leader";
    const leaderPreset =
      source["leaderPreset"] === "Coordinator" ||
      source["leaderPreset"] === "Advisor" ||
      source["leaderPreset"] === "Manager" ||
      source["leaderPreset"] === "Director" ||
      source["leaderPreset"] === "Custom"
        ? source["leaderPreset"]
        : "Manager";
    const members = sanitizeMembers(source["members"]);
    const groups = sanitizeGroups(source["groups"]);
    const leaderAgentId =
      typeof source["leaderAgentId"] === "string" && source["leaderAgentId"].trim().length > 0
        ? source["leaderAgentId"].trim()
        : null;

    const validation = validateTeamDefinitionMembers(members, { leaderMode, leaderAgentId }, groups);
    if (!validation.ok) {
      throw new LibraryDomainError(validation.code ?? "INVALID_INPUT", validation.message ?? "Invalid team members.");
    }

    return {
      schemaVersion: "docket.definition.v1",
      kind: "team",
      name: cleanDisplayName(rawName),
      templateId: typeof source["templateId"] === "string" ? source["templateId"] : null,
      purpose: typeof source["purpose"] === "string" ? source["purpose"] : "",
      leaderMode,
      leaderAgentId,
      leaderPreset,
      members,
      groups,
      extraProcedures: sanitizeStringArray(source["extraProcedures"])
    };
  }

  throw new LibraryDomainError("INVALID_INPUT", "Unsupported definition kind for export/clone.");
}

export function exportDefinitionJson(source: Record<string, unknown>): string {
  const portable = toPortableDefinition(source);
  return JSON.stringify(portable, null, 2);
}

export interface CloneOrImportOptions {
  readonly newName?: string;
  readonly targetScope: LibraryScope;
  readonly definitionId?: string;
  readonly nowIso?: string;
}

export function cloneDefinition(
  source: Record<string, unknown>,
  options: CloneOrImportOptions
): AgentDefinition | TeamDefinition {
  const portable = toPortableDefinition(source);
  const now = options.nowIso ?? new Date().toISOString();
  const displayName = cleanDisplayName(options.newName ?? portable.name);
  const normalizedName = normalizeDefinitionName(displayName);
  const definitionId = options.definitionId ?? `${portable.kind}-clone-${normalizedName.replace(/[^a-z0-9]+/g, "-")}`;

  if (portable.kind === "agent") {
    return {
      definitionId,
      kind: "agent",
      scope: options.targetScope,
      version: 1,
      publishedVersion: null,
      status: "Draft",
      createdVia: "clone",
      name: displayName,
      normalizedName,
      roleId: portable.roleId,
      goal: portable.goal,
      instructions: portable.instructions,
      modelTier: portable.modelTier,
      skills: [...portable.skills],
      permissionPreset: portable.permissionPreset,
      autonomyLevel: portable.autonomyLevel,
      reportTarget: portable.reportTarget,
      reportFormat: portable.reportFormat,
      requiresRebinding: true,
      executionGrantsApplied: false,
      createdAt: now,
      updatedAt: now
    };
  }

  return {
    definitionId,
    kind: "team",
    scope: options.targetScope,
    version: 1,
    publishedVersion: null,
    status: "Draft",
    createdVia: "clone",
    name: displayName,
    normalizedName,
    templateId: portable.templateId,
    purpose: portable.purpose,
    leaderMode: portable.leaderMode,
    leaderAgentId: portable.leaderAgentId,
    leaderPreset: portable.leaderPreset,
    members: portable.members.map((m) => ({ ...m, groups: [...m.groups] })),
    groups: portable.groups.map((g) => ({ ...g })),
    extraProcedures: [...portable.extraProcedures],
    requiresRebinding: true,
    executionGrantsApplied: false,
    createdAt: now,
    updatedAt: now
  };
}

export function importDefinitionJson(
  rawJson: string,
  options: CloneOrImportOptions
): AgentDefinition | TeamDefinition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new LibraryDomainError("INVALID_INPUT", "Invalid JSON payload.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LibraryDomainError("INVALID_INPUT", "Definition JSON must be an object.");
  }

  const base = cloneDefinition(parsed as Record<string, unknown>, options);
  return {
    ...base,
    createdVia: "import",
    status: "Draft",
    publishedVersion: null,
    requiresRebinding: true,
    executionGrantsApplied: false
  };
}
