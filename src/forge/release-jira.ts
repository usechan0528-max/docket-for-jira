import api, { route } from "@forge/api";
import { z } from "zod";
import type { JiraReader } from "../domain/release-team/index.js";
import type { RequestPolicy } from "../domain/requests/index.js";
import { projectEvidence } from "./project-evidence.js";

const id = z.string().max(255).regex(/^[1-9]\d*$/);
const key = z.string().max(255).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/);
const header = z.object({
  id, key, fields:z.object({project:z.object({id})})
});
const unavailable = () => Error("NOT_AVAILABLE");

export interface ReleaseJiraOptions {
  installationId: string;
  accountId: string;
  projectId: string;
  policy: () => Promise<RequestPolicy|null>;
  current?: () => boolean;
  dispatches?: Parameters<typeof projectEvidence>[1];
}

/**
 * Per invocation only. Bind the installation and account from the authenticated
 * resolver. asUser() never falls back to app visibility in an offline queue.
 */
export function releaseJira(options:ReleaseJiraOptions):JiraReader {
  const {installationId,accountId,projectId,policy,current=()=>true,dispatches}=options;
  if (!accountId.trim() || !installationId.trim() || !id.safeParse(projectId).success) throw unavailable();
  const evidence=projectEvidence({installationId,projectId},dispatches);

  async function canBrowseProject(actor:string, installation:string, project:string) {
    if (actor!==accountId || installation!==installationId || project!==projectId) return false;
    try {
      if (!current()) return false;
      const result=await api.asUser().requestJira(
        route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS`
      );
      if (!result.ok) return false;
      const body=await result.json();
      return body?.permissions?.BROWSE_PROJECTS?.havePermission===true && current()===true;
    } catch { return false; }
  }

  async function lookup(issue:string) {
    if (!current()) return null;
    const result=await api.asUser().requestJira(route`/rest/api/3/issue/${issue}?fields=project`);
    if (!result.ok) return null;
    const parsed=header.safeParse(await result.json());
    if (!parsed.success || parsed.data.fields.project.id!==projectId || !current()) return null;
    return parsed.data;
  }

  return {
    canBrowseProject,
    async canViewIssue(actor,installation,issueId) {
      if (!id.safeParse(issueId).success || !await canBrowseProject(actor,installation,projectId)) return false;
      try { return (await lookup(issueId))?.id===issueId; }
      catch { return false; }
    },
    async readIssue(actor,ref) {
      const {installationId:installation,issueKey}=ref;
      if (!key.safeParse(issueKey).success || !await canBrowseProject(actor,installation,projectId)) return null;
      try {
        // Do not follow historical aliases across issue renames or project moves.
        const match=await lookup(issueKey);
        if (!match || match.key!==issueKey) return null;
        const result=await evidence.getIssue(match.id);
        if (result.kind!=="facts") return null;
        const {facts}=result;
        if (facts.installationId!==installationId || facts.projectId!==projectId ||
            facts.issueId!==match.id || facts.issueKey!==issueKey ||
            !await canBrowseProject(actor,installation,projectId)) return null;
        return facts;
      } catch { return null; }
    },
    async effectivePolicy(installation,project) {
      if (!await canBrowseProject(accountId,installation,project)) throw unavailable();
      try {
        const value=await policy();
        if (!value?.version.trim() || !await canBrowseProject(accountId,installation,project))
          throw unavailable();
        return structuredClone(value);
      } catch { throw unavailable(); }
    }
  };
}
