import type { LibraryScope } from "../domain/library";
import { resolveAgentExecution } from "./studio-agent-context";
import type { ReadReference } from "./studio-references";
import type { RevisionStore } from "./storage";
import { TrackCPersistentHost } from "./track-c-host";
import type { AgentContextPort } from "./workflow-runtime";

/** Current project access of one account, checked live (Jira browse permission). */
export type ProjectAccess = (input: { installationId: string; accountId: string; projectId: string }) => Promise<boolean>;

/**
 * The agent-context port for room runs. A personal room reads its owner's library and a project room
 * reads that project's shared library; the room scope decides, never the job. Each call reads storage
 * again, so a change published, withdrawn or revoked between two calls is seen by the second.
 *
 * Wire it with `createWorkflowRuntime({ agentContext: studioAgentContextPort(revisions, access) })`.
 */
export function studioAgentContextPort(store: RevisionStore, access: ProjectAccess, readReference?: ReadReference,
  nowMs?: () => number): AgentContextPort {
  return async ({actor,scope,deploymentId,agentId,topic}) => {
    if (actor.installationId !== scope.installationId) return null;
    const library: LibraryScope = scope.area === "personal"
      ? { scopeType: "personal", ownerAccountId: scope.ownerId, installationId: scope.installationId }
      : { scopeType: "shared", projectId: scope.projectId, installationId: scope.installationId };
    const browse = (projectId: string) => access({ installationId: actor.installationId, accountId: actor.accountId, projectId });
    const host = new TrackCPersistentHost(store, nowMs ? { nowMs } : {});
    const input = await resolveAgentExecution(host, library, { installationId: actor.installationId, accountId: actor.accountId },
      { deploymentId, agentId, ...(topic?.length ? { topic } : {}) }, browse, readReference).catch(() => null);
    return input;
  };
}
