/**
 * Forge-bound wiring for the project host and project event handler. Interactive reads run as
 * the invoking user (api.asUser()); there is no app-identity fallback. Background work gets a
 * Jira port only from an offline grant supplied by Track A; until one exists, events are
 * parked. Not network-tested: verify on a real site (M03, T06).
 */
import { forgePermissions } from "../permissions";
export { forgePermissions };
import type { BudgetPort, Interpreter } from "../../domain/requests/types.js";
import { revisions } from "../database.js";
import { projectEvidence } from "../project-evidence.js";
import { callerFrom } from "./common.js";
import { projectHost } from "./project.js";
import { projectEventHandler, type BackgroundGrant } from "./project-events.js";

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
