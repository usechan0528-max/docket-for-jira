import { waitingOn } from "../requests/views.js";
import type { AssessedRequest } from "../requests/types.js";
import type { ClockTime, IsoDate, OccurrenceStatus, PersonalTask, PriorityLevel, Recurrence, TimeBlock } from "./types.js";

/** Jira issue as read with the viewer's own permissions (asUser) by the Jira adapter. */
export interface JiraWorkItem {
  issueId: string;
  issueKey: string;
  projectId: string;
  summary: string;
  status: { name: string; category: "new" | "indeterminate" | "done" };
  assigneeId: string | null;
  /** Jira priority name, e.g. "High". Unknown names map to no priority. */
  priority: string | null;
  dueDate: IsoDate | null;
  startDate?: IsoDate | null;
  watcherIds?: readonly string[];
  links?: ReadonlyArray<{ type: "blocks" | "is_blocked_by"; issueId: string; assigneeId?: string | null }>;
}

export type RelationType =
  | "assigned" | "requested" | "promised" | "waiting" | "blocking_others" | "dependency" | "watching" | "needs_review";

export interface Relation {
  type: RelationType;
  /** Issue the relation points at: the item itself, the blocked issue or the blocking issue. */
  issueId?: string;
  requestId?: string;
  counterpartIds?: string[];
  date?: IsoDate;
}

export type BoardStatus = "todo" | "in_progress" | "done";

/** One unit of work in My Tasks. A Jira issue appears once whatever its relations. */
export interface WorkItem {
  id: string;
  kind: "jira" | "personal";
  title: string;
  issueId: string | null;
  issueKey: string | null;
  projectId: string | null;
  /** Personal task merged into this item (own task, or the task converted to this issue). */
  taskId: string | null;
  status: BoardStatus;
  jiraStatus: { name: string; category: string } | null;
  assigneeId: string | null;
  priority: PriorityLevel | null;
  startDate: IsoDate | null;
  dueDate: IsoDate | null;
  dueTime: ClockTime | null;
  estimateMinutes: number | null;
  recurrence: Recurrence | null;
  occurrences: Record<IsoDate, OccurrenceStatus>;
  block: TimeBlock | null;
  tags: string[];
  /** Personal teams with AI access to the task (Smart List team filter). */
  teamIds: string[];
  relations: Relation[];
}

const JIRA_PRIORITY: Record<string, PriorityLevel> = {
  highest: "highest", high: "high", medium: "medium", low: "low", lowest: "lowest"
};

export function jiraPriority(name: string | null): PriorityLevel | null {
  return name ? JIRA_PRIORITY[name.trim().toLowerCase()] ?? null : null;
}

export interface MergeInput {
  viewerId: string;
  /** Already filtered to issues the viewer can read now. */
  jiraItems: readonly JiraWorkItem[];
  /** Already filtered to requests on readable issues. */
  requests: readonly AssessedRequest[];
  tasks: readonly PersonalTask[];
  excludedProjectIds: readonly string[];
  now: string;
}

export interface MergeResult {
  items: WorkItem[];
  /** Requests on issues the Jira adapter did not return; shown as coverage, never counted. */
  unresolvedRequests: number;
}

function relationKey(r: Relation): string {
  return [r.type, r.issueId ?? "", r.requestId ?? ""].join("|");
}

function addRelation(item: WorkItem, relation: Relation): void {
  const existing = item.relations.find(r => relationKey(r) === relationKey(relation));
  if (!existing) {
    item.relations.push(relation);
    return;
  }
  if (relation.counterpartIds) {
    existing.counterpartIds = [...new Set([...(existing.counterpartIds ?? []), ...relation.counterpartIds])];
  }
}

function personalItem(task: PersonalTask): WorkItem {
  return {
    id: `task:${task.id}`,
    kind: "personal",
    title: task.title,
    issueId: null,
    issueKey: null,
    projectId: null,
    taskId: task.id,
    status: task.status === "done" ? "done" : "todo",
    jiraStatus: null,
    assigneeId: task.ownerId,
    priority: task.priority,
    startDate: task.startDate,
    dueDate: task.dueDate,
    dueTime: task.dueTime,
    estimateMinutes: task.estimateMinutes,
    recurrence: task.recurrence,
    occurrences: { ...task.occurrences },
    block: task.block,
    tags: [...task.tags],
    teamIds: task.access.mode === "default_team" || task.access.mode === "teams" ? [...task.access.teamIds] : [],
    relations: []
  };
}

function jiraItem(issue: JiraWorkItem): WorkItem {
  return {
    id: `jira:${issue.issueId}`,
    kind: "jira",
    title: issue.summary,
    issueId: issue.issueId,
    issueKey: issue.issueKey,
    projectId: issue.projectId,
    taskId: null,
    status: issue.status.category === "done" ? "done" : issue.status.category === "indeterminate" ? "in_progress" : "todo",
    jiraStatus: { name: issue.status.name, category: issue.status.category },
    assigneeId: issue.assigneeId,
    priority: jiraPriority(issue.priority),
    startDate: issue.startDate ?? null,
    dueDate: issue.dueDate,
    dueTime: null,
    estimateMinutes: null,
    recurrence: null,
    occurrences: {},
    block: null,
    tags: [],
    teamIds: [],
    relations: []
  };
}

/**
 * Merges Jira items from several projects, request relations and personal tasks into one
 * list keyed by issue. Relations are deduplicated, Jira fields stay authoritative, and items
 * from excluded projects or without any relation to the viewer are left out.
 */
export function mergeWorkItems(input: MergeInput): MergeResult {
  const excluded = new Set(input.excludedProjectIds);
  const byIssue = new Map<string, WorkItem>();
  const viewer = input.viewerId;

  for (const issue of input.jiraItems) {
    if (excluded.has(issue.projectId) || byIssue.has(issue.issueId)) continue;
    const item = jiraItem(issue);
    if (issue.assigneeId === viewer) {
      addRelation(item, { type: "assigned", issueId: issue.issueId });
      for (const link of issue.links ?? []) {
        if (link.type === "blocks" && link.assigneeId && link.assigneeId !== viewer) {
          addRelation(item, { type: "blocking_others", issueId: link.issueId });
        }
      }
    }
    for (const link of issue.links ?? []) {
      if (link.type === "is_blocked_by" && issue.assigneeId === viewer) {
        addRelation(item, { type: "dependency", issueId: link.issueId });
      }
    }
    if (issue.assigneeId !== viewer && (issue.watcherIds ?? []).includes(viewer)) {
      addRelation(item, { type: "watching", issueId: issue.issueId });
    }
    byIssue.set(issue.issueId, item);
  }

  let unresolved = 0;
  const unresolvedIds = new Set<string>();
  const attach = (request: Pick<AssessedRequest, "id" | "issueId">, relation: Relation) => {
    const item = byIssue.get(request.issueId);
    if (item) addRelation(item, relation);
    else unresolvedIds.add(request.id);
  };
  const projectOf = new Map(input.jiraItems.map(i => [i.issueId, i.projectId]));
  const requests = input.requests.filter(r => !excluded.has(projectOf.get(r.issueId) ?? ""));

  // Reuse the request engine's Waiting On semantics instead of re-deriving them.
  const now = input.now;
  for (const group of waitingOn(requests, viewer, "me", { now })) {
    for (const entry of group.requests) {
      attach(entry, { type: "requested", requestId: entry.id, counterpartIds: [entry.requesterId], ...(entry.due ? { date: entry.due.date } : {}) });
      if (entry.promisedDate) attach(entry, { type: "promised", requestId: entry.id, date: entry.promisedDate });
    }
  }
  for (const group of waitingOn(requests, viewer, "others", { now })) {
    for (const entry of group.requests) {
      attach(entry, { type: "waiting", requestId: entry.id, counterpartIds: [group.accountId] });
    }
  }
  for (const request of requests) {
    if (request.state !== "needs_review") continue;
    if (request.requesterId !== viewer && !request.responderIds.includes(viewer)) continue;
    attach(request, { type: "needs_review", requestId: request.id });
  }
  unresolved = unresolvedIds.size;

  const items: WorkItem[] = [];
  for (const item of byIssue.values()) if (item.relations.length > 0) items.push(item);

  for (const task of input.tasks) {
    if (task.status === "deleted") continue;
    if (task.jiraIssueId) {
      if (excluded.has(projectOf.get(task.jiraIssueId) ?? "")) continue;
      const linked = byIssue.get(task.jiraIssueId);
      if (linked) {
        // Converted task: the Jira item is the single entry and Jira fields win.
        if (!linked.taskId) linked.taskId = task.id;
        if (!items.includes(linked)) items.push(linked);
      }
      // A converted task never falls back to a stale personal copy after Jira access changes.
      continue;
    }
    items.push(personalItem(task));
  }
  return { items, unresolvedRequests: unresolved };
}
