import type { LibraryScope } from "../domain/library";
import { resolveAgentExecution } from "./studio-agent-context";
import type { ReadReference } from "./studio-references";
import type { RevisionStore } from "./storage";
import { TrackCPersistentHost } from "./track-c-host";
import type { AgentContextPort } from "./workflow-runtime";

/** Current project access of one account, checked live (Jira browse permission). */
export type ProjectAccess = (input: { installationId: string; accountId: string; projectId: string }) => Promise<boolean>;

/**
 * Establishes one owner's own authorization to read their linked sources outside an interactive request
 * (for example an offline grant that person gave). It is asked once per resolution, for the room's owner
 * and nobody else. Null, or a throw, means the authorization is not established now. An implementation
 * must read as that person: an app-level reader here would cite sources the owner may no longer open.
 */
export type OwnerReferences = (owner: { installationId: string; accountId: string }) => Promise<ReadReference | null>;

/** A failed read is an unreadable source, never a reason to keep quoting the stored copy. */
function ownerReader(reader: ReadReference | null): ReadReference | undefined {
  if (typeof reader !== "function") return undefined;
  return async (type, reference) => { try { return await reader(type, reference); } catch { return null; } };
}

/**
 * The agent-context port for room runs. A personal room reads its owner's library and a project room
 * reads that project's shared library; the room scope decides, never the job. Each call reads storage
 * again, so a change published, withdrawn or revoked between two calls is seen by the second.
 *
 * Wire it with `createWorkflowRuntime({ agentContext: studioAgentContextPort(revisions, access) })`.
 *
 * Linked sources (Jira, Confluence, approved decisions) are read only through `references`, and only for
 * a personal room run by its own owner. Without it, or when it yields nothing, those sources are not
 * citable in the run: there is no app-level or shared reader to fall back to.
 */
export function studioAgentContextPort(store: RevisionStore, access: ProjectAccess, references?: OwnerReferences,
  nowMs?: () => number): AgentContextPort {
  return async ({actor,scope,deploymentId,agentId,topic}) => {
    if (actor.installationId !== scope.installationId) return null;
    // A project room has no single owner whose authorization could stand for every member.
    const readReference = references && scope.area === "personal" && scope.ownerId === actor.accountId
      ? ownerReader(await (async () => references({ installationId: scope.installationId, accountId: scope.ownerId }))().catch(() => null))
      : undefined;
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
