/**
 * Personal evidence feed for Track C (personal Overview, Insights, Coach).
 *
 * Contract
 * - Read-only and server-internal: call it from a Track C host with the server-derived Caller.
 *   It never writes to Jira and never calls a model.
 * - Every item comes through the same hosts the Jira screens use, so the caller's live access is
 *   re-checked on every call: projects through projectHost (project browse, then per-issue
 *   access and a current, unchanged shared result), approvals through approvalsHost
 *   (scope grant, approver eligibility, current target).
 * - Items carry IDs, states and routes only: no quotes, comment bodies, deliverable text, names
 *   or evidence. Show text by opening the route, which re-checks access again.
 * - Counts cover exactly the returned items. `complete: false` means a project could not be read
 *   right now (not that it has nothing); show "unavailable", not zero, for it.
 * - `fingerprint` changes when any item appears, disappears or changes state. Consumers drop
 *   derived data for items that are no longer returned and re-key derived results on it.
 */
import { createHash } from "node:crypto";
import type { WaitingEntry, WaitingGroup } from "../../domain/requests/index.js";
import type { ApprovalView } from "../../domain/approvals/index.js";
import { approvalsHost, type ApprovalsHostDeps } from "./approvals.js";
import { fail, ok, type Caller, type HostResult } from "./common.js";
import { projectHost, type ProjectHostDeps } from "./project.js";

export interface EvidenceFeedDeps {
  project: ProjectHostDeps;
  approvals: ApprovalsHostDeps;
  /** Candidate project IDs for this caller, enumerated on the server. Each is re-checked. */
  projects(caller: Caller): Promise<readonly string[]>;
}

export interface WaitingItem {
  requestId: string;
  projectId: string;
  issueId: string;
  issueKey?: string;
  kind: WaitingEntry["kind"];
  bucket: WaitingEntry["bucket"];
  dueDate: string | null;
  risks: WaitingEntry["risks"];
  route: string;
}

export interface ApprovalItem {
  approvalId: string;
  scope: "personal" | "project";
  projectId: string | null;
  issueKey: string | null;
  action: ApprovalView["action"];
  risk: ApprovalView["risk"];
  expiresAt: number;
  route: string;
}

export interface RiskItem {
  riskId: string;
  projectId: string;
  issueId: string;
  severity: "high" | "medium";
  reasons: WaitingEntry["risks"];
  route: string;
}

export interface EvidenceFeedPage {
  /** Requests the caller must answer. */
  waitingOnMe: WaitingItem[];
  /** The caller's requests still waiting on others. */
  waitingOnOthers: WaitingItem[];
  /** Approval requests the caller can decide now. */
  approvals: ApprovalItem[];
  /** Waiting requests with a risk reason, from both lists. */
  risks: RiskItem[];
  counts: { waitingOnMe: number; waitingOnOthers: number; approvals: number; risks: number };
  complete: boolean;
  fingerprint: string;
  /**
   * Every resource handle used in `overview` (`issue:<id>`, `key:<issue key>`, `project:<id>`,
   * `approval:<id>`). Build PersonalOverview `hasResourceAccess` from exactly this set.
   */
  resourceIds: string[];
  /** Shapes of PersonalOverviewFeeds (studio-workspace-data.ts); `issueKey` holds a handle from `resourceIds`. */
  overview: {
    waitingOn: { requestId: string; issueKey: string; route: string }[];
    approvals: { approvalId: string; issueKey: string; route: string }[];
    risks: { riskId: string; issueKey: string; severity: string }[];
  };
}

const MAX_PROJECTS = 50;
const HIGH: ReadonlySet<string> = new Set(["overdue", "rejected", "approval_withdrawn", "quality_failed"]);

function waitingItems(projectId: string, groups: WaitingGroup[]): WaitingItem[] {
  const seen = new Map<string, WaitingItem>();
  for (const group of groups) for (const e of group.requests) {
    if (seen.has(e.id) || typeof e.issueId !== "string") continue;
    const key="issueKey" in e && typeof e.issueKey==="string" && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(e.issueKey)?e.issueKey:null;
    seen.set(e.id, {
      ...(key?{issueKey:key}:{}),
      requestId: e.id, projectId, issueId: e.issueId, kind: e.kind, bucket: e.bucket, dueDate: e.due?.date ?? null,
      risks: [...e.risks], route: `/project/${projectId}/waiting/${encodeURIComponent(e.id)}`
    });
  }
  return [...seen.values()];
}

type Read<T> = { ok: true; value: T } | { ok: false; denied: boolean };

async function readWaiting(deps: EvidenceFeedDeps, caller: Caller, projectId: string, tab: "me" | "others"): Promise<Read<WaitingItem[]>> {
  const result = await projectHost(deps.project, { ...caller, projectId, issueId: undefined, moduleKey: "docket-project" },
    { action: "waitingOn", tab });
  // Browse was just confirmed, so a failure here (including a lost permission race) is "unknown", not "none".
  if (!result.ok) return { ok: false, denied: false };
  return Array.isArray(result.data) ? { ok: true, value: waitingItems(projectId, result.data as WaitingGroup[]) }
    : { ok: false, denied: false };
}

async function readApprovals(deps: EvidenceFeedDeps, caller: Caller,
  ref: { kind: "personal" } | { kind: "project"; projectId: string }): Promise<Read<ApprovalItem[]>> {
  const global: Caller = { ...caller, projectId: undefined, issueId: undefined, moduleKey: "docket-global" };
  const result = await approvalsHost(deps.approvals, global, { action: "list", scopes: [ref], filter: "awaiting_me" });
  // The host folds errors into NOT_AVAILABLE, and project browse was already confirmed (personal is
  // the caller's own), so any failure here is "unknown", never "no access".
  if (!result.ok) return { ok: false, denied: false };
  const items = (result.data as { items: ApprovalView[] }).items.filter(v => v.canDecide && v.status === "pending");
  return {
    ok: true,
    value: items.map(v => ({
      approvalId: v.id, scope: ref.kind, projectId: ref.kind === "project" ? ref.projectId : null,
      issueKey: v.target.issueKey ?? null, action: v.action, risk: v.risk, expiresAt: v.expiresAt,
      route: `/approvals/${encodeURIComponent(v.id)}`
    }))
  };
}

export async function personalEvidenceFeed(deps: EvidenceFeedDeps, caller: Caller | null): Promise<HostResult<EvidenceFeedPage>> {
  try {
    if (!caller) return fail("NOT_AVAILABLE");
    const listed = [...new Set(await deps.projects(caller))];
    const valid = listed.filter(id => /^[1-9]\d{0,254}$/.test(id)).sort();
    const candidates = valid.slice(0, MAX_PROJECTS);
    // Projects left out (malformed or over the cap) were not read: their items are unknown, not zero.
    let complete = candidates.length === listed.length;
    const take = <T>(read: Read<T[]>): T[] => {
      if (read.ok) return read.value;
      // No access is an empty answer; any other failure means this part is unknown right now.
      if (!read.denied) complete = false;
      return [];
    };
    const settle = async <T>(work: Promise<Read<T[]>>): Promise<Read<T[]>> => work.catch(() => ({ ok: false, denied: false }));

    const waitingOnMe: WaitingItem[] = [];
    const waitingOnOthers: WaitingItem[] = [];
    const approvals: ApprovalItem[] = [];
    for (const projectId of candidates) {
      // Hosts fold every failure into NOT_AVAILABLE; ask first so "no access" and "could not read" stay apart.
      let browse: boolean;
      try {
        browse = (await deps.project.permissions.project(caller.accountId, projectId))?.browse === true;
      } catch {
        complete = false;
        continue;
      }
      if (!browse) continue;
      // One at a time: each projectHost invocation re-reads and may CAS project records; parallel
      // reads of one project would only race each other into retries.
      const me = await settle(readWaiting(deps, caller, projectId, "me"));
      const others = await settle(readWaiting(deps, caller, projectId, "others"));
      const pending = await settle(readApprovals(deps, caller, { kind: "project", projectId }));
      waitingOnMe.push(...take(me));
      waitingOnOthers.push(...take(others));
      approvals.push(...take(pending));
    }
    approvals.push(...take(await settle(readApprovals(deps, caller, { kind: "personal" }))));

    const byId = new Map<string, WaitingItem>();
    for (const item of [...waitingOnMe, ...waitingOnOthers]) if (!byId.has(item.requestId)) byId.set(item.requestId, item);
    const risks: RiskItem[] = [...byId.values()].filter(i => i.risks.length > 0).map(i => ({
      riskId: i.requestId, projectId: i.projectId, issueId: i.issueId,
      severity: i.risks.some(r => HIGH.has(r)) ? "high" : "medium", reasons: [...i.risks], route: i.route
    }));
    approvals.sort((a, b) => a.expiresAt - b.expiresAt || (a.approvalId < b.approvalId ? -1 : 1));

    // Resource handles are namespaced so issue IDs, issue keys and project IDs never collide.
    const overview: EvidenceFeedPage["overview"] = {
      waitingOn: [...byId.values()].map(i => ({ requestId: i.requestId, issueKey: `issue:${i.issueId}`, route: i.route })),
      approvals: approvals.map(a => ({
        approvalId: a.approvalId, route: a.projectId ? `/project/${a.projectId}${a.route}` : a.route,
        issueKey: a.issueKey ? `key:${a.issueKey}` : a.projectId ? `project:${a.projectId}` : `approval:${a.approvalId}`
      })),
      risks: risks.map(r => {
        const key=byId.get(r.riskId)?.issueKey;
        return {riskId:r.riskId,issueKey:key?"key:"+key:"issue:"+r.issueId,severity:r.severity};
      })
    };
    const fingerprint = createHash("sha256").update(JSON.stringify([
      waitingOnMe.map(i => [i.requestId, i.bucket, i.risks]).sort(),
      waitingOnOthers.map(i => [i.requestId, i.bucket, i.risks]).sort(),
      approvals.map(a => a.approvalId).sort(),
      complete
    ])).digest("hex");

    return ok({
      waitingOnMe, waitingOnOthers, approvals, risks,
      counts: { waitingOnMe: waitingOnMe.length, waitingOnOthers: waitingOnOthers.length, approvals: approvals.length, risks: risks.length },
      complete, fingerprint, resourceIds: [...new Set([...overview.waitingOn, ...overview.approvals, ...overview.risks]
        .map(i => i.issueKey))].sort(),
      overview
    });
  } catch {
    return fail("NOT_AVAILABLE");
  }
}
