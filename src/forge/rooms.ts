import { createHash } from "node:crypto";
import { effectiveLeader, type TeamDeployment } from "../domain/deployments/types.js";
import type { RoleId } from "../domain/library/types.js";
import { validateTeamDefinitionMembers } from "../domain/library/validation.js";
import type { Room } from "../domain/messenger.js";
import type { RoomGrant, RoomProvider } from "./chat.js";

/**
 * Produced by a trusted deployment directory, never decoded from bridge input.
 * Include only current room participants, rechecking each project membership,
 * source ACL and consent. Return null when any grant is uncertain. Rotate the
 * access version on participant, consent or policy changes. current() must
 * validate this snapshot against current deployment and permission versions.
 */
export interface DeploymentRoom extends Pick<RoomGrant, "title" | "canSend" | "canPin" |
  "allowedCommands" | "references" | "forwardTargets" | "current" | "canRead"> {
  id: string;
  kind: Room["kind"];
  sourceDeploymentId?: string;
  deployment: TeamDeployment;
  deploymentId: string;
  teamId: string;
  accountId: string;
  projectId?: string;
  accessVersion: number;
  humans: readonly { id: string; name: string; canSend?: boolean; canPin?: boolean }[];
  agents: readonly { id: string; name: string; roleId: RoleId; consented?: boolean }[];
}

export function approvalAuthority(dep: TeamDeployment, deploymentId: string, agents: string[]) {
  const {leaderMode, leaderAgentId, leaderChangedAt, deploymentVersion} = dep;
  if (!deploymentId?.trim() || !dep.deploymentId?.trim() || dep.status !== "Active" ||
      !Number.isSafeInteger(deploymentVersion) || deploymentVersion < 1 || dep.leaderSuspended ||
      !["user_leader","leaderless","ai_leader"].includes(leaderMode) ||
      (leaderChangedAt !== undefined && !Number.isFinite(Date.parse(leaderChangedAt))) ||
      (leaderMode === "ai_leader" && (!leaderAgentId || !agents.includes(leaderAgentId) ||
        !dep.members.some(m => !m.isHuman && m.agentId === leaderAgentId)))) return null;
  return {assignmentId:dep.deploymentId, deploymentId, deploymentVersion, leaderMode,
    leaderAgentId, leaderChangedAt:leaderChangedAt ?? null};
}

export type RoomDirectory = (...args: Parameters<RoomProvider>) => Promise<DeploymentRoom | null>;

export function createRoomProvider(resolve: RoomDirectory): RoomProvider {
  return async (actor, roomId) => {
    if (!actor.accountId || !actor.installationId || !roomId) return null;
    const entry = await resolve(actor, roomId);
    if (!entry || !entry.current() || entry.id !== roomId || actor.accountId !== entry.accountId ||
        !Number.isSafeInteger(entry.accessVersion) || entry.accessVersion < 1) return null;
    const { deployment: dep, humans, agents, kind } = entry;
    const { installationId, accountId } = actor;
    if (dep.scope.installationId !== installationId || dep.status !== "Active" ||
        !dep.deploymentId || dep.deploymentId !== entry.deploymentId ||
        !entry.teamId || dep.teamDefinitionId !== entry.teamId ||
        !humans.some(h => h.id === accountId)) return null;

    let scope: RoomGrant["scope"];
    if (dep.scope.scopeType === "personal") {
      if (dep.scope.ownerAccountId !== accountId || humans.length !== 1 ||
          kind === "project" || entry.projectId !== undefined) return null;
      scope = { area: "personal", ownerId: accountId, installationId };
    } else {
      if (!entry.projectId || dep.scope.projectId !== entry.projectId ||
          !dep.connectedProjectIds.includes(entry.projectId)) return null;
      scope = { area: "project", projectId: entry.projectId, installationId };
    }

    const valid = validateTeamDefinitionMembers(dep.members, dep, dep.groups);
    const groupIds = new Set(dep.groups.map(g => g.groupId));
    if (!valid.ok || valid.aiMemberCount !== dep.aiMemberCount || groupIds.size !== dep.groups.length ||
        dep.members.some(m => m.groups.some(group => !groupIds.has(group)))) return null;
    if (kind === "dm" && (humans.length !== 1 || agents.length !== 1)) return null;
    const selected = new Set(agents.map(agent => agent.id));
    for (const agent of agents) {
      const member = dep.members.find(m => m.agentId === agent.id);
      if (!member || member.isHuman || member.roleId !== agent.roleId ||
          (member.requiresConsent && agent.consented !== true)) return null;
    }
    if (humans.some(h => dep.members.some(m => !m.isHuman && m.agentId === h.id))) return null;

    const members = [
      ...humans.map(({ id, name }) => ({ id, name, kind: "human" as const })),
      ...agents.map(({ id, name }) => ({ id, name, kind: "agent" as const }))
    ];
    const groups = Object.create(null) as Record<string, string[]>;
    const names = new Set(["everyone", "leader"]);
    function reserve(name: string) {
      const key = name.trim().toLowerCase();
      if (!key || name !== name.trim() || name.includes("@") || names.has(key)) return false;
      names.add(key);
      return true;
    }
    if (members.some(m => !m.id || !reserve(m.name)) ||
        new Set(members.map(m => m.id)).size !== members.length) return null;
    if (kind !== "dm") {
      for (const group of dep.groups) {
        const ids = dep.members.filter(m => selected.has(m.agentId) && m.groups.includes(group.groupId))
          .map(m => m.agentId);
        if (!ids.length) continue;
        if (!reserve(group.name)) return null;
        groups[group.name] = ids;
      }
    }
    const leaderId = effectiveLeader(dep) === "ai" && dep.leaderAgentId && selected.has(dep.leaderAgentId)
      ? dep.leaderAgentId : undefined;
    const version = dep.deploymentVersion;
    const access = entry.accessVersion;
    const scopeKey = createHash("sha256").update(JSON.stringify([
      scope, accountId, dep.deploymentId, version, access
    ])).digest("hex");
    return {
      roles:Object.fromEntries(agents.map(a=>[a.id,a.roleId])), scope, scopeKey, title: entry.title, canSend: entry.canSend, canPin: entry.canPin,
      room: { id: roomId, installationId, teamId: dep.deploymentId, kind, members, groups, leaderId },
      allowedCommands: entry.allowedCommands, references: entry.references,
      forwardTargets: entry.forwardTargets, canRead: entry.canRead,
      current: () => entry.current() && entry.deployment.status === "Active" &&
        entry.deployment.deploymentId === dep.deploymentId && entry.deployment.deploymentVersion === version &&
        entry.accessVersion === access
    };
  };
}
