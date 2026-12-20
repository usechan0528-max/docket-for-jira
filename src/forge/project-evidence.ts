import { createHash } from "node:crypto";
import api, { route } from "@forge/api";
import { z } from "zod";
import { collectIssueFacts } from "./issue-facts.js";
import { reader } from "./jira-evidence.js";
import { collectPeople } from "./people.js";
import type { ProjectJiraPort } from "./project/types.js";

const jiraId = z.string().regex(/^[1-9]\d*$/);
const token = z.string().min(1).max(8192);
const metadata = z.object({
  id: jiraId, key: z.string().min(1),
  fields: z.object({
    project: z.object({ id: jiraId }),
    status: z.object({
      name: z.string().min(1),
      statusCategory: z.object({ key: z.enum(["new", "indeterminate", "done"]) })
    }),
    labels: z.array(z.string().min(1)),
    updated: z.string().refine(s => Number.isFinite(Date.parse(s)))
  })
});
const listing = z.object({
  issues: z.array(metadata), nextPageToken: token.nullish(), isLast: z.boolean().optional()
});

async function issueWithLabels(id: string, user: () => ReturnType<typeof api.asUser>, background: boolean) {
  const response = await user().requestJira(
    route`/rest/api/3/issue/${id}?fields=project,description,creator,created,updated,status,labels,summary`
  );
  if (background && response.status === 401) throw Error("SOURCE_INCOMPLETE");
  if ([401,403,404].includes(response.status)) return null;
  if (!response.ok) throw Error("SOURCE_INCOMPLETE");
  const data = await response.json();
  const parsed = metadata.safeParse(data);
  if (!parsed.success || parsed.data.id !== id) throw Error("SOURCE_INCOMPLETE");
  return { data, fields: parsed.data.fields };
}

/** A supplied offline user must distinguish expired authorization from confirmed loss of access. */
export function projectEvidence(
  scope: { installationId: string; projectId: string },
  dispatches?: (issueId: string) => ReadonlyMap<string, string>,
  offlineUser?: () => ReturnType<typeof api.asUser>,
  /** Filled with display names from what this reader was shown. For labels only, never for decisions. */
  people?: Map<string, string>
): ProjectJiraPort {
  const user = offlineUser ?? (() => api.asUser());
  const evidence = reader(user, !!offlineUser);
  const { installationId, projectId } = scope;
  if (!installationId.trim() || !jiraId.safeParse(projectId).success) throw Error("NOT_AVAILABLE");
  return {
    async listIssues(requestedProject, cursor) {
      if (requestedProject !== projectId || (cursor !== null && !token.safeParse(cursor).success))
        throw Error("NOT_AVAILABLE");
      const jql = "project = " + projectId + " ORDER BY key ASC";
      const url = cursor === null
        ? route`/rest/api/3/search/jql?jql=${jql}&fields=project,status,updated,labels&maxResults=100`
        : route`/rest/api/3/search/jql?jql=${jql}&fields=project,status,updated,labels&maxResults=100&nextPageToken=${cursor}`;
      const response = await user().requestJira(url);
      // A failed listing is never an empty completed scan.
      if (!response.ok) throw Error("SOURCE_INCOMPLETE");
      const page = listing.safeParse(await response.json());
      if (!page.success) throw Error("SOURCE_INCOMPLETE");
      const next = page.data.nextPageToken ?? null;
      if ((next && next === cursor) || (page.data.isLast !== undefined && page.data.isLast !== !next))
        throw Error("SOURCE_INCOMPLETE");
      const issues = page.data.issues.map(({ id, key, fields }) => {
        if (fields.project.id !== projectId) throw Error("SOURCE_INCOMPLETE");
        return {
          projectId, issueId: id, issueKey: key, statusCategory: fields.status.statusCategory.key,
          labels: fields.labels, updatedAt: fields.updated
        };
      });
      return { issues, next };
    },

    async getIssue(issueId) {
      if (!jiraId.safeParse(issueId).success) return { kind: "unavailable" };
      const first = await issueWithLabels(issueId,user,!!offlineUser);
      if (!first) return { kind: "unavailable" };
      if (people) collectPeople(first.data, people);
      const { project, labels, updated } = first.fields;
      if (project.id !== projectId) return { kind: "moved", projectId: project.id };
      let initial = true;
      let moved: string | undefined;
      let revoked = false;
      const facts = await collectIssueFacts({ installationId, projectId, issueId }, {
        async issue(id) {
          if (initial) {
            initial = false;
            return first.data;
          }
          const last = await issueWithLabels(id,user,!!offlineUser);
          if (!last) {
            revoked = true;
            return null;
          }
          if (last.fields.project.id !== projectId) {
            moved = last.fields.project.id;
            return null;
          }
          if (JSON.stringify(labels) !== JSON.stringify(last.fields.labels)) throw Error("SOURCE_INCOMPLETE");
          return last.data;
        },
        async comments(id, startAt) {
          const page = await evidence.comments(id, startAt);
          if (page === null) revoked = true;
          else if (people) collectPeople(page, people);
          return page;
        }
      }, dispatches?.(issueId));
      if (revoked) return { kind: "unavailable" };
      if (moved) return { kind: "moved", projectId: moved };
      if (!facts) throw Error("SOURCE_INCOMPLETE");
      const {summary,creator,created}=first.data.fields;
      // Keep the summary distinct from the description. Only a title-only issue needs this fallback.
      // Its revision is bound to the public title itself. Issue `updated` also moves for a restricted
      // comment, which must neither hide a shared result nor cause another model call.
      const titleRevision=()=>createHash("sha256")
        .update(JSON.stringify(["title",projectId,issueId,creator.accountId,created,summary])).digest("hex");
      const sources=facts.complete && !facts.sources.some(s=>s.blocks.some(b=>b.kind==="text" && b.text.trim())) &&
        typeof summary==="string" && summary.trim() && typeof creator?.accountId==="string" && typeof created==="string"
        ? [...facts.sources,{id:"title",kind:"title" as const,issueId,authorId:creator.accountId,createdAt:created,
            revision:titleRevision(),visibility:"public" as const,mentions:[],references:[],blocks:[{kind:"text" as const,text:summary}]}]
        : facts.sources;
      return { kind: "facts", labels, facts: { ...facts,sources, sourceVersion: Date.parse(updated) } };
    }
  };
}
