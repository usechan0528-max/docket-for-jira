import { MAX_AI_MEMBERS_PER_TEAM } from "./catalog.js";
import type {
  LeaderMode,
  LibraryScope,
  TeamDefinitionMember,
  TeamGroupDefinition,
  TeamMemberValidationResult
} from "./types.js";
import { LibraryDomainError } from "./types.js";

/**
 * Normalizes a definition name:
 * trim leading/trailing whitespace, collapse internal whitespace runs, and lowercase.
 */
export function normalizeDefinitionName(rawName: string): string {
  const collapsed = rawName.trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) {
    throw new LibraryDomainError("INVALID_INPUT", "Definition name cannot be empty.");
  }
  return collapsed.toLowerCase();
}

export function cleanDisplayName(rawName: string): string {
  const collapsed = rawName.trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) {
    throw new LibraryDomainError("INVALID_INPUT", "Definition name cannot be empty.");
  }
  return collapsed;
}

export function scopeKey(scope: LibraryScope): string {
  if (scope.scopeType === "personal") {
    return `${scope.installationId}:personal:${scope.ownerAccountId}`;
  }
  return `${scope.installationId}:shared:${scope.projectId}`;
}

export function validateGroups(groups: readonly TeamGroupDefinition[]): TeamMemberValidationResult | null {
  for (const group of groups) {
    const raw = group as unknown as Record<string, unknown>;
    if (
      (group.parentGroupId !== undefined && group.parentGroupId !== null) ||
      Array.isArray(raw["subGroups"]) && (raw["subGroups"] as unknown[]).length > 0
    ) {
      return {
        ok: false,
        code: "NESTED_GROUP_FORBIDDEN",
        message: `Group '${group.name}' cannot contain nested sub-groups.`,
        aiMemberCount: 0
      };
    }
    if (group.subLeaderId !== undefined && group.subLeaderId !== null) {
      return {
        ok: false,
        code: "SUB_LEADER_FORBIDDEN",
        message: `Group '${group.name}' cannot assign a sub-leader.`,
        aiMemberCount: 0
      };
    }
  }
  return null;
}

/**
 * Validates AI team membership rules (P02, P03):
 * - Maximum 15 AI members per team
 * - AI leader counts toward the 15-member cap
 * - Human users are excluded from the AI cap
 * - Same AI member in multiple groups is counted once
 * - Duplicate explicit agent entries in the same team are rejected
 */
export function validateTeamDefinitionMembers(
  members: readonly TeamDefinitionMember[],
  leadership: { readonly leaderMode: LeaderMode; readonly leaderAgentId?: string | null },
  groups: readonly TeamGroupDefinition[] = []
): TeamMemberValidationResult {
  const groupCheck = validateGroups(groups);
  if (groupCheck) {
    return groupCheck;
  }

  const seenAgentIds = new Set<string>();
  const aiMemberIds = new Set<string>();

  for (const member of members) {
    if (seenAgentIds.has(member.agentId)) {
      return {
        ok: false,
        code: "DUPLICATE_TEAM_MEMBER",
        message: `Agent '${member.agentId}' cannot be added twice to the same team.`,
        aiMemberCount: aiMemberIds.size
      };
    }
    seenAgentIds.add(member.agentId);

    if (!member.isHuman) {
      aiMemberIds.add(member.agentId);
    }
  }

  const byId = new Map(members.map(m => [m.agentId,m]));
  for (const member of members) {
    const visited=new Set<string>();
    let node:TeamDefinitionMember|undefined=member;
    while (node?.reportsTo != null) {
      const parent=byId.get(node.reportsTo);
      if (node.isHuman || !parent || parent.isHuman || visited.has(node.agentId)) {
        return {ok:false,code:"INVALID_REPORTING_LINE",message:"Reports must stay within this team and cannot form a loop.",
          aiMemberCount:aiMemberIds.size};
      }
      visited.add(node.agentId);
      node=parent;
    }
  }

  if (leadership.leaderMode === "ai_leader" && leadership.leaderAgentId) {
    aiMemberIds.add(leadership.leaderAgentId);
  }

  if (aiMemberIds.size > MAX_AI_MEMBERS_PER_TEAM) {
    return {
      ok: false,
      code: "AI_MEMBER_LIMIT_EXCEEDED",
      message: `AI team cannot exceed ${MAX_AI_MEMBERS_PER_TEAM} AI members (attempted: ${aiMemberIds.size}).`,
      aiMemberCount: aiMemberIds.size
    };
  }

  return {
    ok: true,
    aiMemberCount: aiMemberIds.size
  };
}
