import api, { route } from "@forge/api";
import Resolver from "@forge/resolver";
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
  return resolver.getDefinitions();
}

export const global = entryPoint("docket-global");
export const project = entryPoint("docket-project");
export const settings = entryPoint("docket-settings");
export const issue = entryPoint("docket-issue");
