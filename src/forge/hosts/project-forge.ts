/**
 * Forge-bound wiring for the project host and project event handler. Interactive reads run as
 * the invoking user (api.asUser()); there is no app-identity fallback. Background work gets a
 * Jira port only from an offline grant supplied by Track A; until one exists, events are
 * parked. Not network-tested: verify on a real site (M03, T06).
 */
import api, { route } from "@forge/api";
import type { BudgetPort, Interpreter } from "../../domain/requests/types.js";
import { revisions } from "../database.js";
import { projectEvidence } from "../project-evidence.js";
import { callerFrom, type PermissionPort } from "./common.js";
import { projectHost } from "./project.js";
import { projectEventHandler, type BackgroundGrant } from "./project-events.js";

const NUMERIC = /^[1-9]\d{0,17}$/;

async function json(path: ReturnType<typeof route>): Promise<Record<string, any> | null> {
  try {
    const response = await api.asUser().requestJira(path, { headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const body = await response.json();
    return body && typeof body === "object" ? body : null;
  } catch { return null; }
}

/** Fresh as-user permission checks; nothing is cached. The account id must be the caller's. */
export function forgePermissions(callerAccountId: string): PermissionPort {
  return {
    async project(accountId, projectId) {
      if (accountId !== callerAccountId || !NUMERIC.test(projectId)) return null;
      const body = await json(route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`);
      const grants = body?.permissions;
      if (!grants) return null;
      return {
        browse: grants.BROWSE_PROJECTS?.havePermission === true,
        admin: grants.BROWSE_PROJECTS?.havePermission === true && grants.ADMINISTER_PROJECTS?.havePermission === true
      };
    },
    async issue(accountId, issueId) {
      if (accountId !== callerAccountId || !NUMERIC.test(issueId)) return null;
      const body = await json(route`/rest/api/3/issue/${issueId}?fields=project`);
      const projectId = body?.fields?.project?.id;
      if (body?.id !== issueId || typeof projectId !== "string" || typeof body.key !== "string") return null;
      return { projectId, issueKey: body.key, browse: true };
    }
  };
}

export interface ProjectForgePorts {
  interpreter: Interpreter;
  budget: BudgetPort;
}

/** Resolver body for the project page, project settings page and issue panel. */
export function projectResolver(ports: ProjectForgePorts, moduleKey: string) {
  return async ({ payload, context }: { payload: unknown; context: unknown }) => {
    const caller = callerFrom(context, moduleKey);
    return projectHost({
      revisions, interpreter: ports.interpreter, budget: ports.budget, clock: () => new Date().toISOString(),
      permissions: forgePermissions(caller?.accountId ?? ""),
      jira: (c, projectId) => projectEvidence({ installationId: c.installationId, projectId })
    }, caller, payload);
  };
}

/** Trigger body for Jira product events and the scheduled reconcile. */
export function projectTrigger(ports: ProjectForgePorts & {
  installationId(context: unknown): string | null;
  backgroundGrant(installationId: string, projectId: string): Promise<BackgroundGrant | null>;
}) {
  return async (event: unknown, context: unknown) => {
    const installationId = ports.installationId(context);
    if (!installationId) return [];
    return projectEventHandler({
      installationId, revisions, interpreter: ports.interpreter, budget: ports.budget,
      clock: () => new Date().toISOString(),
      backgroundGrant: projectId => ports.backgroundGrant(installationId, projectId)
    }, event);
  };
}
