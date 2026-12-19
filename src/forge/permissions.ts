import api, { route } from "@forge/api";
import type { PermissionPort } from "./hosts/common";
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
      const body = await json(route`/rest/api/3/issue/${issueId}?fields=project,status`);
      const projectId = body?.fields?.project?.id;
      if (body?.id !== issueId || typeof projectId !== "string" || typeof body.key !== "string") return null;
      const name = body.fields.status?.name;
      return { projectId, issueKey: body.key, browse: true,
        ...(typeof name === "string" && name.trim() ? {statusName:name} : {}) };
    }
  };
}
