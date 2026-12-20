import api, { route } from "@forge/api";
import { channelSources } from "./channel-sources.js";
import { channelSnapshot } from "./channels.js";
import type { RevisionStore } from "./storage.js";
import { StudioReportRuntime, type ReportRuntimePorts } from "./studio-report-runtime.js";

/**
 * Interactive access for the personal report inbox (P08). Every answer is read in the calling user's
 * own Jira session, for that user only, at the moment of the request. Nothing is cached, nothing is
 * taken from the browser, and a question that cannot be answered is a refusal: the inbox lists only
 * what its owner can provably read now.
 *
 * The background runtime in src/workflow.ts keeps deciding deliveries. This adapter only decides what
 * an already delivered report may show, so it never sends, schedules or spends anything.
 */

type Actor = { installationId: string; accountId: string };
type Reports = Pick<StudioReportRuntime, "inbox" | "acknowledge" | "settingsChanged" | "digest">;

const ISSUE = /^issue:([A-Za-z][A-Za-z0-9_]*-\d{1,12}|\d{1,18})$/;
const PROJECT = /^[1-9]\d{0,17}$/;
const DEFINITE = [401, 403, 404];
const denied = (): never => { throw Error("NOT_AVAILABLE"); };

/** True, false on a definite refusal, and a throw when Jira did not give an answer. */
async function browse(projectId?: string): Promise<boolean> {
  const response = await api.asUser().requestJira(projectId
    ? route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS`
    : route`/rest/api/3/mypermissions?permissions=BROWSE_PROJECTS`);
  if (DEFINITE.includes(response.status)) return false;
  if (!response.ok) throw Error("ACCESS_UNKNOWN");
  const grant = (await response.json())?.permissions?.BROWSE_PROJECTS;
  // Without a project the grant only says the session is valid; with one it must be held there.
  return projectId ? grant?.havePermission === true : !!grant && typeof grant === "object";
}

/** Ports that answer for `caller` alone. Any other subject, installation or reference kind is refused. */
export function interactiveReportPorts(store: RevisionStore, caller: Actor): Pick<ReportRuntimePorts, "room" | "evidenceAccess"> {
  const same = (subject: Actor) => !!caller.accountId && subject.accountId === caller.accountId &&
    subject.installationId === caller.installationId;
  return {
    async evidenceAccess(subject, refs) {
      if (!same(subject) || refs.length > 50) return false;
      const keys = new Set<string>();
      for (const ref of refs) {
        const key = ISSUE.exec(ref)?.[1];
        // Tasks, attachments and anything unrecognized have no interactive check here.
        if (!key) return false;
        keys.add(key);
      }
      let unknown = false;
      for (const key of keys) {
        try {
          const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=id`);
          if (DEFINITE.includes(response.status)) return false;
          if (!response.ok) unknown = true;
        } catch { unknown = true; }
      }
      return unknown ? "unknown" : true;
    },
    async room(owner, target) {
      const scope = target.scope;
      if (!same(owner) || scope?.installationId !== caller.installationId) return null;
      if (scope.area === "personal" ? scope.ownerId !== caller.accountId : !PROJECT.test(scope.projectId)) return null;
      const recheck = () => browse(scope.area === "project" ? scope.projectId : undefined);
      // Read-only: workflowOnly skips message delivery, so the per-member access port is never consulted.
      // Only project rooms have tracked Jira sources. This grant is for reading, never for delivery.
      const snapshot = await channelSnapshot(store, scope, caller, recheck, { workflowOnly: true, access: async () => false,
        ...(scope.area === "project" ? { sources: channelSources(store, scope, {viewer:caller}) } : {}),
        roomId: target.roomId, scopeKey: target.scopeKey });
      return (await snapshot?.live(caller, target.roomId)) ?? null;
    }
  };
}

/**
 * The caller's own inbox with interactive checks. Acknowledging requires the report to be listed now:
 * a report that was revoked, cannot be checked or does not exist is refused in the same way.
 */
export function ownerReports(store: RevisionStore, caller: Actor): Reports {
  const runtime = new StudioReportRuntime(store, interactiveReportPorts(store, caller));
  const mine = (owner: Actor) => owner.accountId === caller.accountId && owner.installationId === caller.installationId;
  return {
    inbox: async (owner, limit) => mine(owner) ? runtime.inbox(owner, limit) : [],
    digest: async (owner, change) => mine(owner) ? runtime.digest(owner,change) : denied(),
    async acknowledge(owner, incidentId, expectedVersion) {
      if (!mine(owner) || !(await runtime.inbox(owner)).some(entry => entry.incidentId === incidentId && entry.version === expectedVersion)) denied();
      await runtime.acknowledge(owner, incidentId, expectedVersion);
    },
    settingsChanged: async owner => { if (!mine(owner)) denied(); await runtime.settingsChanged(owner); }
  };
}
