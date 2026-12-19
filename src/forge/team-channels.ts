import type { TeamDeployment } from "../domain/deployments/types";
import type { RoleId } from "../domain/library/types";
import { publishRooms } from "./channels";
import { createRoomProvider } from "./rooms";
import { scopeKey, type RevisionStore } from "./storage";

type ChannelScope = Parameters<typeof publishRooms>[1];
type PublishedRoom = Parameters<typeof publishRooms>[4][number];
type Actor = { installationId: string; accountId: string; canManageProject?: boolean };

/** Trusted server input only. Rotate assignmentId on redeployment and never reuse it. */
export interface TeamAssignment {
  assignmentId: string;
  deployment: TeamDeployment;
  humans: readonly { id: string; name: string; canSend: boolean; canPin: boolean }[];
  agents: readonly { id: string; name: string; roleId: RoleId; consented: boolean }[];
}

async function projectRooms(scope: ChannelScope, assignment: TeamAssignment): Promise<PublishedRoom[]> {
  const { assignmentId, deployment: source } = assignment;
  const shared = scope.area === "project";
  if (!assignmentId.trim() || assignmentId !== assignmentId.trim() || /^dep-\d+$/i.test(assignmentId) ||
      source.status !== "Active" || source.scope.installationId !== scope.installationId ||
      (shared ? source.scope.scopeType !== "shared" || source.scope.projectId !== scope.projectId :
        source.scope.scopeType !== "personal" || source.scope.ownerAccountId !== scope.ownerId))
    throw Error("INVALID_SCOPE");

  const humans = assignment.humans.map(({ id, name, canSend, canPin }) => {
    if (typeof canSend !== "boolean" || typeof canPin !== "boolean") throw Error("INVALID_GRANT");
    return { id, name, canSend, canPin };
  });
  const agents = assignment.agents.filter(a => a.consented === true)
    .map(({ id, name, roleId }) => ({ id, name, roleId, consented: true }));
  const viewer = humans[0];
  if (!viewer || !agents.length) return [];

  // Project only the deployment metadata needed by the room validator, never instructions or filters.
  const { teamInstructionsOverride: _, ...metadata } = source;
  const deployment = { ...metadata, deploymentId: assignmentId, filters: {}, agentOverrides: {} };
  const base = { sourceDeploymentId: source.deploymentId, deployment, deploymentId: assignmentId, teamId: source.teamDefinitionId };
  const roomId = (...parts: string[]) =>
    scopeKey(scope, JSON.stringify(["conversation", assignmentId, source.teamDefinitionId, ...parts]));
  const kind = shared ? "project" : "team";
  const main: PublishedRoom = {
    ...base, id: roomId(kind), kind, title: source.name, humans, agents,
    canSend: humans.some(h => h.canSend), canPin: humans.some(h => h.canPin)
  };
  const provider = createRoomProvider(async () => ({
    ...main, accountId: viewer.id, projectId: shared ? scope.projectId : undefined,
    accessVersion: 1, allowedCommands: [], references: [], canRead: () => false, current: () => true
  }));
  if (!await provider({ installationId: scope.installationId, accountId: viewer.id }, main.id))
    throw Error("INVALID_ASSIGNMENT");

  const rooms: PublishedRoom[] = [main];
  for (const human of humans) {
    for (const agent of agents) {
      rooms.push({
        ...base, id: roomId("dm", human.id, agent.id), kind: "dm", title: agent.name,
        humans: [human], agents: [agent], canSend: human.canSend, canPin: human.canPin
      });
    }
  }
  return rooms;
}

/**
 * Replace the full authorized directory, including on membership changes and revocation.
 * The server must establish current Jira membership and action grants before calling.
 * An empty assignment list withdraws every channel without deleting message history.
 */
export async function publishTeamChannels(store: RevisionStore, scope: ChannelScope, actor: Actor,
  expectedVersion: number, assignments: readonly TeamAssignment[]) {
  if (!actor.accountId.trim() || scope.installationId !== actor.installationId ||
      (scope.area === "personal" ? scope.ownerId !== actor.accountId :
        scope.area !== "project" || actor.canManageProject !== true || assignments.length > 1) ||
      new Set(assignments.map(a => a.assignmentId)).size !== assignments.length) throw Error("INVALID_SCOPE");
  const rooms = await Promise.all(structuredClone(assignments).map(item => projectRooms(scope, item)));
  return publishRooms(store, scope, actor.accountId, expectedVersion, rooms.flat());
}
