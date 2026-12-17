import api, { route } from "@forge/api";
import Resolver from "@forge/resolver";
import { channelSnapshot } from "./forge/channels";
import { revisions } from "./forge/database";
import { parseIdentity } from "./domain/access";
import { resolveSurface, type SurfacePort } from "./surface";

const jira: SurfacePort = {
  async project(projectId) {
    const user = api.asUser();
    const project = await user.requestJira(route`/rest/api/3/project/${projectId}`);
    if (!project.ok) return null;
    const { id, key } = await project.json();
    const permissions = await user.requestJira(
      route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=ADMINISTER_PROJECTS`
    );
    if (!permissions.ok) return null;
    const body = await permissions.json();
    return { id, key, canManage: body?.permissions?.ADMINISTER_PROJECTS?.havePermission === true };
  },

  async issue(issueKey) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`);
    if (!response.ok) return null;
    const { id, key, fields } = await response.json();
    return { id, key, projectId: fields?.project?.id };
  }
};

// Bind each entry point on the server, independently of browser-supplied input.
function entryPoint(moduleKey: string) {
  const resolver = new Resolver();
  resolver.define("resolveSurface", ({ context, payload }) =>
    parseIdentity(context) ? resolveSurface({ ...context, moduleKey }, payload, jira)
      : { status: "unavailable" }
  );
  if (moduleKey === "docket-global" || moduleKey === "docket-project") {
    const snapshot = async (context: Record<string, unknown>) => {
      const actor = parseIdentity(context);
      if (!actor) return null;
      const { installationId, accountId } = actor;
      if (moduleKey === "docket-global") {
        return channelSnapshot(revisions, { installationId, area:"personal", ownerId:accountId },
          actor, async () => true);
      }
      const projectId = (context.extension as {project?:{id?:string}} | undefined)?.project?.id;
      if (typeof projectId !== "string") return null;
      return channelSnapshot(revisions, { installationId, area:"project", projectId }, actor, async () => {
        const surface = await resolveSurface({ ...context, moduleKey }, {}, jira);
        return surface.status === "ready" && surface.surface === "project";
      });
    };
    resolver.define("messenger.rooms", async ({ context, payload }) => {
      if (Object.keys(payload).length) return null;
      const value = await snapshot(context).catch(() => null);
      return value ? { scopeKey:value.scopeKey, rooms:value.rooms } : null;
    });
    resolver.define("messenger.apply", async ({ context, payload }) => {
      const value = await snapshot(context).catch(() => null);
      if (!value) return { ok:false };
      return value.apply(payload).catch(() => ({ok:false}));
    });
  }
  return resolver.getDefinitions();
}

export const global = entryPoint("docket-global");
export const project = entryPoint("docket-project");
export const settings = entryPoint("docket-settings");
export const issue = entryPoint("docket-issue");
