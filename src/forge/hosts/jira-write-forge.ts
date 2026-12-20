/**
 * Forge-bound Jira adapters for the Jira actions host. Every call runs as the invoking user
 * (api.asUser()); there is no app-identity fallback. Bind one instance per resolver
 * invocation to the server-derived caller. Not network-tested: verify on a real site before
 * enabling `gates.jiraWrites` (Track A).
 *
 * Writes carry the dispatch marker as an entity property `docket.dispatch` ({ dispatchId }):
 * on the comment for comments, and on the issue for creation, field edits and transitions.
 * 2xx → succeeded; 400/401/403/404/409/422/429 → failed (Jira refused, nothing applied);
 * anything else, including network errors and timeouts → unknown (reconcile, never resend).
 */
import api, { route } from "@forge/api";
import type {
  ActionKind, ActionPayload, DispatchLookup, JiraUserClient, JiraUserGateway, TargetRef, TargetSnapshot, WriteResult
} from "../../domain/actions/index.js";
import type { CreateField, CreateMetaReader } from "../../domain/conversion/index.js";
import type { ActionTargetResolver } from "../../domain/integration/index.js";
import type { JiraWorkItem, JiraWorkPort } from "../../domain/workspace/index.js";
import type { Caller } from "./common.js";
import type { CurrentFieldReader } from "./jira-actions.js";

import {writeAccess} from "../activation";
import {forgePermissions} from "../permissions";

export const DISPATCH_PROPERTY = "docket.dispatch";
const NUMERIC = /^[1-9]\d{0,17}$/;
const DISPATCH_ID = /^dsp-[a-f0-9]{32}$/;
const REFUSED = new Set([400, 401, 403, 404, 409, 422, 429]);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

async function getJson(path: ReturnType<typeof route>, strict = false): Promise<Json | null> {
  try {
    const response = await api.asUser().requestJira(path, { headers: { Accept: "application/json" } });
    if (response.status === 403 || response.status === 404) return null;
    const body = response.ok ? obj(await response.json()) : null;
    if (body) return body;
  } catch { /* Never propagate Jira error details. */ }
  if (strict) throw Error("RESULT_UNKNOWN");
  return null;
}

const PERMISSIONS: Readonly<Record<ActionKind, string>> = {
  comment: "ADD_COMMENTS",
  create_issue: "CREATE_ISSUES",
  assignee: "ASSIGN_ISSUES",
  priority: "EDIT_ISSUES",
  due_date: "SCHEDULE_ISSUES",
  transition: "TRANSITION_ISSUES"
};

/** Plain text as an Atlassian Document Format document (no markup is interpreted). */
export function adf(text: string) {
  return {
    type: "doc", version: 1,
    content: text.split(/\r?\n\r?\n/).map(block => ({
      type: "paragraph",
      content: block.split(/\r?\n/).flatMap((line, i) => [
        ...(i > 0 ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])
      ])
    }))
  };
}

/** Converts string fields of a create payload to Jira REST v3 field values. */
export function createFields(projectId: string, issueTypeId: string, fields: Readonly<Record<string, string>>, meta: readonly CreateField[] = []): Json {
  const out: Json = {};
  for (const [id, value] of Object.entries(fields)) {
    const encoding = meta.find(field => field.id === id)?.encoding;
    if (encoding === "labels" || id === "labels") out[id] = value.split(",").map(s => s.trim()).filter(Boolean);
    else if (encoding === "option") out[id] = NUMERIC.test(value) ? { id: value } : { value };
    else if (encoding === "user") out[id] = { accountId: value };
    else if (id === "description" || id === "environment" || encoding === "adf") out[id] = adf(value);
    else if (id === "priority") out[id] = NUMERIC.test(value) ? { id: value } : { name: value };
    // Jira REST v3 takes user fields as account references, never as a bare string.
    else if (id === "assignee") out[id] = { accountId: value };
    else out[id] = value;
  }
  // Set last so no field entry can redirect the issue to another project or type.
  out.project = { id: projectId };
  out.issuetype = { id: issueTypeId };
  return out;
}

function request(payload: ActionPayload, dispatchId: string, meta: readonly CreateField[]): { path: ReturnType<typeof route>; method: "POST" | "PUT"; body: Json } {
  const properties = [{ key: DISPATCH_PROPERTY, value: { dispatchId } }];
  switch (payload.kind) {
    case "comment":
      return { path: route`/rest/api/3/issue/${payload.issueId}/comment`, method: "POST", body: { body: adf(payload.body), properties } };
    case "create_issue":
      return { path: route`/rest/api/3/issue`, method: "POST",
        body: { fields: createFields(payload.projectId, payload.issueTypeId, payload.fields, meta), properties } };
    case "assignee":
      return { path: route`/rest/api/3/issue/${payload.issueId}`, method: "PUT",
        body: { fields: { assignee: payload.accountId === null ? null : { accountId: payload.accountId } }, properties } };
    case "priority":
      return { path: route`/rest/api/3/issue/${payload.issueId}`, method: "PUT", body: { fields: { priority: { id: payload.priorityId } }, properties } };
    case "due_date":
      return { path: route`/rest/api/3/issue/${payload.issueId}`, method: "PUT", body: { fields: { duedate: payload.dueDate }, properties } };
    case "transition":
      return { path: route`/rest/api/3/issue/${payload.issueId}/transitions`, method: "POST",
        body: { transition: { id: payload.transitionId }, properties } };
  }
}

function client(accountId: string, installationId: string): JiraUserClient {
  return {
    accountId,
    async readTarget(target: TargetRef): Promise<TargetSnapshot | null> {
      if (target.type === "issue") {
        const issue = await getJson(route`/rest/api/3/issue/${target.issueId}?fields=updated`, true);
        const version = str(obj(issue?.fields)?.updated);
        if (!issue) return null;
        if (!version) throw Error("RESULT_UNKNOWN");
        const transitions = await getJson(route`/rest/api/3/issue/${target.issueId}/transitions`);
        const ids = Array.isArray(transitions?.transitions)
          ? transitions.transitions.map(t => str(obj(t)?.id)).filter((v): v is string => v !== null) : [];
        return { version, transitions: ids };
      }
      const meta = await getJson(route`/rest/api/3/issue/createmeta/${target.projectId}/issuetypes?maxResults=200`, true);
      const list = meta?.issueTypes ?? meta?.values;
      if (!meta) return null;
      if (!Array.isArray(list)) throw Error("RESULT_UNKNOWN");
      return { version: "project", issueTypes: list.map(t => str(obj(t)?.id)).filter((v): v is string => v !== null) };
    },
    async hasPermission(kind, target) {
      const key = PERMISSIONS[kind];
      const body = target.type === "issue"
        ? await getJson(route`/rest/api/3/mypermissions?issueId=${target.issueId}&permissions=${key}`, true)
        : await getJson(route`/rest/api/3/mypermissions?projectId=${target.projectId}&permissions=${key}`, true);
      if (!body) return false;
      const granted = obj(obj(body?.permissions)?.[key])?.havePermission;
      return typeof granted === "boolean" ? granted : null;
    },
    async write(payload, marker): Promise<WriteResult> {
      if (!DISPATCH_ID.test(marker.dispatchId)) return { status: "failed", code: "INVALID_MARKER" };
      const grant=writeAccess(installationId);
      if(!grant?.writes) return {status:"failed",code:"DISABLED"};
      let targetProject:string;
      {
        const project=payload.kind==="create_issue" ?
          await getJson(route`/rest/api/3/project/${payload.projectId}`) :
          obj(obj((await getJson(route`/rest/api/3/issue/${payload.issueId}?fields=project`))?.fields)?.project);
        const id=str(project?.id);
        if(!id || !NUMERIC.test(id) || (payload.kind==="create_issue" && payload.projectId!==id) ||
          (!grant.reviewer && (id!==grant.projectId || project?.key!==grant.key))) return {status:"failed",code:"NOT_AVAILABLE"};
        targetProject=id;
      }
      let meta: readonly CreateField[] = [];
      if (payload.kind === "create_issue" && Object.keys(payload.fields).some(id => id.startsWith("customfield_"))) {
        meta = await forgeCreateMeta.fields({ installationId, accountId, actor: "user" }, payload.projectId, payload.issueTypeId) ?? [];
        if (Object.keys(payload.fields).some(id => !meta.some(field => field.id === id))) {
          return { status: "failed", code: "INVALID_FIELDS" };
        }
      }
      if(grant.reviewer && !(await forgePermissions(accountId).project(accountId,targetProject))?.admin)
        return {status:"failed",code:"NOT_AVAILABLE"};
      const current=writeAccess(installationId,targetProject);
      if(!current?.writes || current.key!==grant.key || current.writes!==grant.writes || current.expires!==grant.expires)
        return {status:"failed",code:"DISABLED"};
      const { path, method, body } = request(payload, marker.dispatchId, meta);
      let response;
      try {
        response = await api.asUser().requestJira(path, {
          method, headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
      } catch { return { status: "unknown" }; }
      if (response.ok) {
        if (payload.kind === "comment" || payload.kind === "create_issue") {
          const created = obj(await response.json().catch(() => null));
          const id = str(created?.id);
          if (!id) return { status: "unknown" };
          const key = str(created?.key);
          return { status: "succeeded", resultId: id, ...(key ? { resultKey: key } : {}) };
        }
        return { status: "succeeded", resultId: payload.issueId };
      }
      return REFUSED.has(response.status) ? { status: "failed", code: `HTTP_${response.status}` } : { status: "unknown" };
    },
    async findDispatch(target, dispatchId): Promise<DispatchLookup | null> {
      if (!DISPATCH_ID.test(dispatchId)) return { found: false };
      if (target.type === "project") {
        const jql = `project = ${target.projectId} AND issue.property[${DISPATCH_PROPERTY}].dispatchId = "${dispatchId}"`;
        if (!NUMERIC.test(target.projectId)) return null;
        try {
          const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
            method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
            body: JSON.stringify({ jql, fields: ["key"], maxResults: 2 })
          });
          if (!response.ok) return null;
          const page = obj(await response.json());
          const issues = page?.issues;
          if (!Array.isArray(issues) || issues.length > 1 || page?.nextPageToken || page?.isLast === false) return null;
          const hit = obj(issues[0]);
          const id = str(hit?.id);
          const key = str(hit?.key);
          return id ? { found: true, resultId: id, ...(key ? { resultKey: key } : {}) } : { found: false };
        } catch { return null; }
      }
      // Comments: the marker is a comment property; scan the issue's comments with properties.
      for (let startAt = 0; startAt < 5000; startAt += 100) {
        const page = await getJson(route`/rest/api/3/issue/${target.issueId}/comment?startAt=${String(startAt)}&maxResults=100&expand=properties`);
        if (!page || !Array.isArray(page.comments)) return startAt === 0 ? null : { found: false };
        for (const raw of page.comments) {
          const comment = obj(raw);
          const props = Array.isArray(comment?.properties) ? comment.properties : [];
          if (props.some(p => obj(p)?.key === DISPATCH_PROPERTY && obj(obj(p)?.value)?.dispatchId === dispatchId)) {
            const id = str(comment?.id);
            if (id) return { found: true, resultId: id };
          }
        }
        if (page.comments.length < 100) break;
      }
      // Field edits and transitions: the issue property holds the latest marker.
      const property = await getJson(route`/rest/api/3/issue/${target.issueId}/properties/${DISPATCH_PROPERTY}`);
      return obj(property?.value)?.dispatchId === dispatchId ? { found: true, resultId: target.issueId } : { found: false };
    }
  };
}

/**
 * Gateway bound to the invoking user. asUser() for any other account returns null, so a
 * queued or scheduled job can never write as someone else.
 */
export function forgeJiraGateway(caller: Pick<Caller, "installationId" | "accountId">): JiraUserGateway {
  return {
    asUser(user) {
      return user.installationId === caller.installationId && user.accountId === caller.accountId ? client(user.accountId, user.installationId) : null;
    }
  };
}

/** Resolves an issue or project target as the invoking user. */
export function forgeTargetResolver(caller: Pick<Caller, "installationId">): ActionTargetResolver {
  return {
    async resolve(installationId, target) {
      if (installationId !== caller.installationId) return null;
      if (target.type === "project") {
        const project = await getJson(route`/rest/api/3/project/${target.projectId}`);
        return str(project?.id) === target.projectId ? { projectId: target.projectId } : null;
      }
      const issue = await getJson(route`/rest/api/3/issue/${target.issueId}?fields=project`);
      const projectId = str(obj(obj(issue?.fields)?.project)?.id);
      const issueKey = str(issue?.key);
      return projectId && issueKey ? { projectId, issueKey } : null;
    }
  };
}

/** Current Jira version of an approval target: the issue's `updated`, matching readTarget. */
export async function forgeTargetVersion(target: { projectId: string; issueKey?: string }): Promise<string | null> {
  // Only confirmed denial or removal is an empty answer. Propagate outages as incomplete evidence.
  const path = target.issueKey
    ? route`/rest/api/3/issue/${target.issueKey}?fields=updated,project`
    : route`/rest/api/3/project/${target.projectId}`;
  try {
    const response = await api.asUser().requestJira(path, { headers: { Accept: "application/json" } });
    if (response.status === 403 || response.status === 404) return null;
    if (response.ok) {
      const data = obj(await response.json());
      const fields = obj(data?.fields);
      const projectId = str(target.issueKey ? obj(fields?.project)?.id : data?.id);
      if (projectId && projectId !== target.projectId) return null;
      const version = target.issueKey ? str(fields?.updated) : "project";
      if (projectId && version) return version;
    }
  } catch { /* Do not propagate Jira response details. */ }
  // 401, rate limits, outages and malformed answers prove nothing about access.
  throw Error("RESULT_UNKNOWN");
}

const FIELD_TYPES: Readonly<Record<string, CreateField["type"]>> = { date: "date", priority: "priority" };

export const forgeCreateMeta: CreateMetaReader = {
  async fields(_caller, projectId, issueTypeId) {
    if (!NUMERIC.test(projectId) || !NUMERIC.test(issueTypeId)) return null;
    const meta = await getJson(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes/${issueTypeId}?maxResults=200`);
    const list = meta?.fields ?? meta?.values;
    if (!Array.isArray(list) || !list.length || meta?.isLast===false ||
        (typeof meta?.total==="number" && meta.total!==list.length)) return null;
    return list.flatMap(raw => {
      const f = obj(raw);
      const id = str(f?.fieldId) ?? str(f?.key);
      const name = str(f?.name);
      if (!id || !name || id === "project" || id === "issuetype" || id === "reporter" || id === "security") return [];
      const schema = str(obj(f?.schema)?.type) ?? "string";
      const type: CreateField["type"] = id === "description" ? "text" : FIELD_TYPES[schema] ?? "string";
      const encoding: CreateField["encoding"] = schema === "user" || schema === "option" ? schema :
        schema === "array" && obj(f?.schema)?.items === "string" ? "labels" :
        str(obj(f?.schema)?.custom)?.endsWith(":textarea") ? "adf" : undefined;
      return [{ id, name, required: f?.required === true, type, ...(encoding ? { encoding } : {}) }];
    });
  }
};

export const forgeCurrentFields: CurrentFieldReader = {
  async current(_caller, issueId) {
    const issue = await getJson(route`/rest/api/3/issue/${issueId}?fields=assignee,priority,duedate,status`);
    const fields = obj(issue?.fields);
    if (!fields) return null;
    return {
      assignee: str(obj(fields.assignee)?.accountId), priority: str(obj(fields.priority)?.name),
      dueDate: str(fields.duedate), status: str(obj(fields.status)?.name)
    };
  }
};

const CATEGORY: Readonly<Record<string, JiraWorkItem["status"]["category"]>> = { new: "new", indeterminate: "indeterminate", done: "done" };

function workLinks(raw: unknown): JiraWorkItem["links"] {
  const links: NonNullable<JiraWorkItem["links"]>[number][] = [];
  for (const value of Array.isArray(raw) ? raw : []) {
    const link = obj(value);
    const type = obj(link?.type);
    const outward = obj(link?.outwardIssue);
    const inward = obj(link?.inwardIssue);
    if (!!outward === !!inward) continue;
    const issueId = str((outward ?? inward)?.id);
    if (!issueId || !NUMERIC.test(issueId)) continue;
    // Jira administrators can rename or reverse link types. Only use known end labels.
    const label = str(outward ? type?.outward : type?.inward)?.trim().toLowerCase();
    if (label === "blocks" || label === "is blocked by") {
      links.push({issueId, type: label === "blocks" ? "blocks" : "is_blocked_by"});
    }
  }
  return links;
}

async function workPage(accountId: string, jql: string, token?: string) {
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      jql, fields: ["summary", "status", "assignee", "priority", "duedate", "project", "watches", "issuelinks"],
      maxResults: 100, ...(token ? { nextPageToken: token } : {})
    })
  });
  if (!response.ok) throw Error("NOT_AVAILABLE");
  const body = obj(await response.json());
  if (!Array.isArray(body?.issues)) throw Error("NOT_AVAILABLE");
  const items: JiraWorkItem[] = [];
  for (const raw of body.issues) {
    const issue = obj(raw);
    const fields = obj(issue?.fields);
    const issueId = str(issue?.id), issueKey = str(issue?.key), projectId = str(obj(fields?.project)?.id);
    if (!issueId || !NUMERIC.test(issueId) || !issueKey || !projectId || !fields) continue;
    const status = obj(fields.status);
    const watching = obj(fields.watches ?? fields.watcher)?.isWatching === true;
    items.push({
      issueId, issueKey, projectId, summary: str(fields.summary) ?? issueKey,
      status: { name: str(status?.name) ?? "", category: CATEGORY[str(obj(status?.statusCategory)?.key) ?? ""] ?? "indeterminate" },
      assigneeId: str(obj(fields.assignee)?.accountId), priority: str(obj(fields.priority)?.name), dueDate: str(fields.duedate),
      watcherIds: watching ? [accountId] : [], links: workLinks(fields.issuelinks) ?? []
    });
  }
  const next = str(body.nextPageToken);
  return {items, next, valid: items.length === body.issues.length && (body.isLast !== false || !!next)};
}

/** Both passes run as the current user. Never carry a permission result between calls. */
export function forgeJiraWorkPort(): JiraWorkPort {
  return {
    async workItems(ctx) {
      const items: JiraWorkItem[] = [];
      let token: string | undefined;
      let complete = true;
      const query = "(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND statusCategory != Done ORDER BY updated DESC";
      for (let page = 0; page < 5; page++) {
        try {
          const result = await workPage(ctx.accountId, query, token);
          items.push(...result.items);
          complete &&= result.valid;
          if (!result.next) return {items, complete};
          token = result.next;
        } catch { break; }
      }
      return {items, complete: false};
    },
    async recheckWorkItems(ctx, ids) {
      const items: JiraWorkItem[] = [];
      // Bound the second pass to ten pages, with primary issues before dependency targets.
      const batch = [...new Set(ids.filter(id => NUMERIC.test(id)))].slice(0, 1000);
      let complete = batch.length === ids.length;
      for (let index = 0; index < batch.length; index += 100) {
        const group = batch.slice(index, index + 100);
        try {
          const result = await workPage(ctx.accountId, "id in (" + group.join(",") + ")");
          items.push(...result.items.filter(item => group.includes(item.issueId)));
          if (!result.valid || result.next) complete = false;
        } catch { return {items, complete: false}; }
      }
      return {items, complete};
    },
    async canRead(_ctx, issueId) {
      if (!NUMERIC.test(issueId)) return false;
      return (await getJson(route`/rest/api/3/issue/${issueId}?fields=id`)) !== null;
    }
  };
}

/** Reject redirects from a moved key and verify the numeric target as the same Jira user. */
export async function resolveJiraIssue(issueKey:string,accountId:string,
  access:{projectId?:string;key?:string;reviewer:boolean}|null){
  if(!/^[A-Z][A-Z0-9_]*-[1-9]\d{0,17}$/.test(issueKey) || issueKey.length>255) return null;
  const issue=await getJson(route`/rest/api/3/issue/${issueKey}?fields=project`);
  const project=obj(obj(issue?.fields)?.project);
  const issueId=str(issue?.id),projectId=str(project?.id);
  if(!issueId || !NUMERIC.test(issueId) || issue?.key!==issueKey || !projectId || !NUMERIC.test(projectId) ||
    !project || project.key!==issueKey.slice(0,issueKey.indexOf("-")) || (access?.projectId && access.projectId!==projectId) ||
    (access?.key && access.key!==project.key)) return null;
  const permissions=forgePermissions(accountId);
  const current=await permissions.issue(accountId,issueId);
  if(!current?.browse || current.issueKey!==issueKey || current.projectId!==projectId) return null;
  if(access?.reviewer && !(await permissions.project(accountId,projectId))?.admin) return null;
  return {issueKey,issueId};
}

/** Resolve user-visible options without exposing the rest of Jira's edit metadata. */
export async function jiraChoices(issueId:string,kind:"priority"|"transition",projectId:string|undefined,key:string|undefined,accountId?:string){
  if(!NUMERIC.test(issueId)) return null;
  const issue=await getJson(route`/rest/api/3/issue/${issueId}?fields=project`);
  const project=obj(obj(issue?.fields)?.project);
  const id=str(project?.id);
  if(!id || (projectId && projectId!==id)) return null;
  if(key ? project?.key!==key : !accountId || !(await forgePermissions(accountId).project(accountId,id))?.admin) return null;
  let raw:unknown=kind==="priority"
    ? obj(obj((await getJson(route`/rest/api/3/issue/${issueId}/editmeta`))?.fields)?.priority)?.allowedValues
    : (await getJson(route`/rest/api/3/issue/${issueId}/transitions`))?.transitions;
  // Some team-managed projects omit priority from edit metadata. Display the
  // site catalog as a reference only. Jira still enforces edits on this issue.
  if(kind==="priority" && raw===undefined){
    const response=await api.asUser().requestJira(route`/rest/api/3/priority`,{headers:{Accept:"application/json"}});
    if(!response.ok) return null;
    raw=await response.json();
  }
  if(!Array.isArray(raw)) return null;
  return raw.slice(0,100).flatMap(value=>{
    const item=obj(value);
    const id=str(item?.id),name=str(item?.name),to=str(obj(item?.to)?.name);
    if(!id || !NUMERIC.test(id) || !name || item?.isAvailable===false) return [];
    return [{id,name:(to && name!==to ? name+" → "+to : name).slice(0,512)}];
  });
}
