import { reportEventSink } from "./forge/studio-report-contract";
import { reportRuntime, workflowQueue } from "./workflow";
import { channelSources } from "./forge/channel-sources";
import {productionChat} from "./forge/reply-access";
import api, { route, getAppContext } from "@forge/api";
import { executionControl } from "./forge/execution";
import { interactive } from "./forge/interactive";
import Resolver from "@forge/resolver";
import { studioCall } from "./forge/studio-host";
import { releaseRoom } from "./forge/release-bridge";
import { releaseJira } from "./forge/release-jira";
import { backgroundProjectAccess } from "./forge/jira-evidence";
import { channelSnapshot } from "./forge/channels";
import { revisions } from "./forge/database";
import { parseIdentity } from "./domain/access";
import { resolveSurface, type SurfacePort } from "./surface";

const approvalReports = reportEventSink(reportRuntime);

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
  const routes=moduleKey==="docket-global"?["workspace.call","approval.call","jira.actions","safety.scope","guardian.preferences"]:
    moduleKey==="docket-project"?["project.call","approval.call","release.review","safety.scope","guardian.preferences"]:["project.call"];
  for (const name of routes) {
    resolver.define(name,({context,payload})=>interactive(revisions,moduleKey,context,name,payload,approvalReports));
  }
  if (moduleKey === "docket-global") {
    resolver.define("execution.control", async ({context,payload}) => {
      const actor = parseIdentity(context);
      if (!actor) return null;
      return executionControl(revisions,actor.installationId,async () => {
        const permission = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
        return permission.ok && (await permission.json())?.permissions?.ADMINISTER?.havePermission === true;
      },payload,async()=>{
        const response=await api.asUser().requestJira(route`/rest/api/3/project/search?startAt=0&maxResults=25`);
        return response.ok ? response.json() : null;
      });
    });
  }
  if (moduleKey === "docket-project") {
    resolver.define("release.room", async ({context,payload}) => {
      const identity=parseIdentity(context);
      const projectId=(context.extension as {project?:{id?:string}}|undefined)?.project?.id;
      if (!identity || typeof projectId!=="string" || !/^[1-9]\d{0,254}$/.test(projectId)) return {ok:false};
      const actor={accountId:identity.accountId,installationId:identity.installationId,projectId};
      return releaseRoom(revisions,actor,releaseJira({...actor,policy:async()=>null}),payload);
    });
  }
  if (moduleKey === "docket-global" || moduleKey === "docket-project") {
    resolver.define("studio.call", ({context,payload}) =>
      studioCall(revisions,context,moduleKey==="docket-global"?"personal":"shared",payload));
    const snapshot = async (context: Record<string, unknown>,reviewOnly=false,readOnly=false) => {
      const actor = parseIdentity(context);
      if (!actor) return null;
      const { installationId, accountId } = actor;
      if (moduleKey === "docket-global") {
        const scope={ installationId, area:"personal" as const, ownerId:accountId };
        return channelSnapshot(revisions,scope,actor,async()=>true,
          {access:backgroundProjectAccess,runtime:workflowQueue(revisions,scope),workflowOnly:reviewOnly,readOnly,
           production:productionChat(getAppContext().environmentType,actor.cloudId)});
      }
      const projectId = (context.extension as {project?:{id?:string}} | undefined)?.project?.id;
      if (typeof projectId !== "string") return null;
      const scope={ installationId, area:"project" as const, projectId };
      return channelSnapshot(revisions,scope,actor, async () => {
        const surface = await resolveSurface({ ...context, moduleKey }, {}, jira);
        return surface.status === "ready" && surface.surface === "project";
      },{readOnly,access:backgroundProjectAccess,runtime:workflowQueue(revisions,scope),sources:channelSources(revisions,scope)});
    };
    resolver.define("messenger.rooms", async ({ context, payload }) => {
      const readOnly = Object.keys(payload).length===1 && payload.readOnly===true;
      if (!readOnly && Object.keys(payload).length) return null;
      const value = await snapshot(context,false,readOnly).catch(() => null);
      return value ? { scopeKey:value.scopeKey, rooms:value.rooms } : null;
    });
    resolver.define("messenger.apply", async ({ context, payload }) => {
      const action=payload?.action;
      // Recheck grants and the selected command without rendering unrelated rooms or running scheduled deliveries.
      const workflowOnly=action?.type==="continue-review" || action?.type==="workflow" ||
        (action?.type==="send" && (action?.teamReport===true || typeof action.relayCode==="string"));
      const value = await snapshot(context,workflowOnly).catch(() => null);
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
