import { checkInstructionDraft, draftKey, normaliseDraft } from "../../domain/review/instructions.js";
import type { InstructionDraft } from "../../domain/review/instructions.js";
import { compareEntries, dueBucket, issueTally, waitingOn } from "../../domain/requests/views.js";
import type { IssueTally, WaitingEntry, WaitingGroup, WaitingTab } from "../../domain/requests/views.js";
import type { AccountId, AssessedRequest, IssueAssessment, RequestPolicy, StateReason } from "../../domain/requests/types.js";
import type { ProjectRuntime } from "./runtime.js";
import type { ActivityRow } from "./types.js";

/** Server-side access checks. Callers never supply their own permissions. */
export interface ReviewAccessPort {
  statusName?(issueId: string): string | undefined;
  canReadIssue(viewerId: AccountId, issueId: string): Promise<boolean>;
  isProjectAdmin(viewerId: AccountId): Promise<boolean>;
}

export interface DirectoryPort {
  displayName(accountId: AccountId): string | null;
}

export type Failure<C extends string> = { ok: false; code: C };

type DecisionAction = "exclude" | "restore" | "set_waiting";

export interface Decision {
  requestId: string;
  issueId: string;
  version: number;
  action: DecisionAction;
  reason: string;
  reviewerId: AccountId;
  at: string;
  /** Evidence and policy the reviewer saw; a change sends the request back to review. */
  evidenceKey: string;
  policyVersion: string;
}

export interface Report {
  id: string;
  requestId: string;
  issueId: string;
  reporterId: AccountId;
  reason: string;
  at: string;
  open: boolean;
}

export interface ReviewerActivityRow {
  id: string;
  projectId: string;
  issueId: string;
  requestId: string;
  change: "excluded" | "restored" | "reviewer_waiting";
  from: string;
  to: string;
  policyVersion: string;
  at: string;
  actor: "reviewer";
  reason: string;
}

export type ActivityItem = (ActivityRow | ReviewerActivityRow) & { seq: number; issueKey?: string; deliverable?: string };

/** Contract of the `waitingOn.detail` host action (data of a successful result). */
export interface WaitingDetail {
  ok: true;
  request: WaitingEntry & { issueKey: string };
  /** Jira's own status. It never decides the request. */
  jiraStatus: IssueAssessment["jiraStatus"];
  /** Whether a reply is linked, and whether that reply stops short of fulfilment. */
  reply: { linked: boolean; acknowledgedOnly: boolean };
  /** Docket's fulfilment judgement. */
  fulfilment: { state: AssessedRequest["state"]; fulfilledBy: AccountId | null };
  /** What this viewer may do. canHide changes personal tabs only; canCorrect changes the team result. */
  viewer: { hidden: boolean; canHide: boolean; canCorrect: boolean; canFollowUp: boolean };
  /** Pass as expectedVersion to `correct`. */
  decisionVersion: number;
  decisions: Array<Pick<Decision, "version" | "action" | "reason" | "reviewerId" | "at">>;
  /** Newest first: what changed, from and to, and the rule version applied at the time. */
  activity: ActivityItem[];
  policyVersion: string;
  resultVersion: number | null;
  basedOn: string;
}

export interface PolicyVersionRecord {
  number: number;
  policy: RequestPolicy;
  draft: InstructionDraft;
  publishedBy: AccountId | null;
  at: string;
  restoredFrom?: number;
}

export interface ProjectReviewServiceOptions {
  runtime: ProjectRuntime;
  access: ReviewAccessPort;
  coverage?: (viewer: AccountId) => Promise<{ totalAccessible: number; analyzedCount: number; staleCount: number } | undefined>;
  clock: () => string;
  directory?: DirectoryPort;
  reviewers?: readonly AccountId[];
  dailyLimit?: number;
  /** Durable state from an earlier invocation; reviewers and dailyLimit above are then ignored. */
  state?: ReviewState;
}

/**
 * Everything the service decides that must survive the invocation. Hosts split it into the
 * shared project record (settings, policy history, decisions, reports) and the viewer's
 * personal record (hidden requests, preview tokens, pending restore).
 */
export interface ReviewState {
  decisions: Decision[];
  reviewerRows: ReviewerActivityRow[];
  reports: Report[];
  counter: number;
  versions: PolicyVersionRecord[];
  reviewers: AccountId[];
  settingsVersion: number;
  dailyLimit: number | null;
  hidden: Record<AccountId, string[]>;
  previews: Record<string, { key: string; baseVersion: number; actor: AccountId }>;
  pendingRestore: { key: string; from: number } | null;
}

const PAGE_SIZE = 25;

/** FNV-1a; distinguishes instruction texts for interpretation reuse (not a security hash). */
function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0") + "-" + text.length;
}

const evidenceKey = (request: AssessedRequest) =>
  request.evidence.map(e => `${e.sourceId}@${e.revision}:${e.relation}`).join("|");

/**
 * Resolver-level service behind Waiting On, Completion Check, Agent Activity and Agent Settings
 * (FUNCTIONAL_SPEC §3–4, TEAM_AGENT). Every read filters by the viewer's current issue access
 * before counting. Reports never change results; only designated reviewers record decisions,
 * which are versioned and re-checked against current evidence and policy. Personal hiding
 * affects only the viewer's two personal tabs. Follow-up drafts are copy-only; there is no
 * Jira write path here.
 */
export class ProjectReviewService {
  private readonly decisionsByRequest = new Map<string, Decision[]>();
  private readonly reviewerRows: ReviewerActivityRow[] = [];
  private readonly reports: Report[] = [];
  private readonly hidden = new Map<AccountId, Set<string>>();
  private readonly drafts = new Map<string, { id: string; ownerId: AccountId; requestId: string; issueId: string; resultVersion: number; text: string }>();
  private readonly previews = new Map<string, { key: string; baseVersion: number; actor: AccountId }>();
  private readonly versions: PolicyVersionRecord[];
  private reviewers: Set<AccountId>;
  private settingsVersion = 1;
  private dailyLimit: number | null;
  private counter = 0;

  constructor(private readonly options: ProjectReviewServiceOptions) {
    const state = options.state ? structuredClone(options.state) : undefined;
    if (state) {
      this.reviewers = new Set(state.reviewers);
      this.dailyLimit = state.dailyLimit;
      this.settingsVersion = state.settingsVersion;
      this.counter = state.counter;
      this.versions = state.versions;
      this.reviewerRows.push(...state.reviewerRows);
      this.reports.push(...state.reports);
      for (const decision of state.decisions) {
        this.decisionsByRequest.set(decision.requestId, [...(this.decisionsByRequest.get(decision.requestId) ?? []), decision]);
      }
      for (const [viewer, ids] of Object.entries(state.hidden)) this.hidden.set(viewer, new Set(ids));
      for (const [token, preview] of Object.entries(state.previews)) this.previews.set(token, preview);
      this.pendingRestore = state.pendingRestore;
      options.runtime.setDailyLimit(state.dailyLimit);
      return;
    }
    this.reviewers = new Set(options.reviewers ?? []);
    this.dailyLimit = options.dailyLimit ?? null;
    if (options.dailyLimit !== undefined) options.runtime.setDailyLimit(options.dailyLimit);
    const policy = options.runtime.currentPolicy();
    this.versions = [{ number: 1, policy, draft: { text: "", rules: { ...(policy.rules ?? {}) } }, publishedBy: null, at: options.clock() }];
  }

  /** Snapshot for durable storage; decisions are kept in version order. */
  exportState(): ReviewState {
    return structuredClone({
      decisions: [...this.decisionsByRequest.values()].flat(),
      reviewerRows: this.reviewerRows,
      reports: this.reports,
      counter: this.counter,
      versions: this.versions,
      reviewers: [...this.reviewers],
      settingsVersion: this.settingsVersion,
      dailyLimit: this.dailyLimit,
      hidden: Object.fromEntries([...this.hidden].map(([viewer, ids]) => [viewer, [...ids]])),
      previews: Object.fromEntries(this.previews),
      pendingRestore: this.pendingRestore
    });
  }

  // ── Shared, access-filtered results ───────────────────────────────────────

  private async visibleAssessments(viewer: AccountId): Promise<IssueAssessment[]> {
    const { current } = await this.options.runtime.results();
    const visible: IssueAssessment[] = [];
    // Each check costs Jira reads. Run a few at a time so a project's list stays inside the read deadline.
    for (let offset = 0; offset < current.length; offset += 5) {
      const batch = current.slice(offset, offset + 5);
      const grants = await Promise.all(batch.map(a => this.options.access.canReadIssue(viewer, a.issueId)));
      batch.forEach((assessment, i) => { if (grants[i]) visible.push(this.overlay(assessment)); });
    }
    return visible;
  }

  /** Personal-only projection. Apply team decisions first, then the viewer's hidden list. */
  async personalRequests(viewer: AccountId): Promise<AssessedRequest[]> {
    const hidden = this.hidden.get(viewer);
    return (await this.visibleAssessments(viewer)).flatMap(a => a.requests.filter(r =>
      r.issueId === a.issueId && (r.state === "waiting" || r.state === "needs_review") &&
      !hidden?.has(r.id) && (r.requesterId === viewer || r.responderIds.includes(viewer))));
  }

  async visibleIssueIds(viewer:AccountId) {
    return new Set((await this.visibleAssessments(viewer)).map(a=>a.issueId));
  }

  async overviewCoverage(viewer: AccountId) {
    return this.options.coverage?.(viewer);
  }

  private overlay(assessment: IssueAssessment): IssueAssessment {
    const name = this.options.access.statusName?.(assessment.issueId) ?? assessment.jiraStatus.name;
    return { ...assessment, jiraStatus: { ...assessment.jiraStatus, name },
      requests: assessment.requests.map(r => this.applyDecision(r, assessment.policyVersion)) };
  }

  private applyDecision(request: AssessedRequest, policyVersion: string): AssessedRequest {
    const decision = this.decisionsByRequest.get(request.id)?.at(-1);
    if (!decision || decision.action === "restore") return request;
    if (decision.evidenceKey !== evidenceKey(request) || decision.policyVersion !== policyVersion) {
      const reasons: StateReason[] = [...request.reasons.filter(r => r !== "decision_conflict"), "decision_conflict"];
      return { ...request, state: "needs_review", reasons };
    }
    if (decision.action === "exclude") return { ...request, state: "excluded" };
    return { ...request, state: "waiting", reasons: ["reviewer_restored"], fulfilledBy: null };
  }

  private async findRequest(viewer: AccountId, requestId: string): Promise<{ request: AssessedRequest; assessment: IssueAssessment } | null> {
    for (const assessment of await this.visibleAssessments(viewer)) {
      const request = assessment.requests.find(r => r.id === requestId);
      if (request) return { request, assessment };
    }
    return null;
  }

  async waitingOn(viewer: AccountId, tab: WaitingTab, options: { timeZone?: string } = {}): Promise<WaitingGroup[]> {
    const requests = (await this.visibleAssessments(viewer)).flatMap(a =>
      a.requests.map(request => ({ ...request, issueKey: a.issueKey })));
    return waitingOn(requests, viewer, tab, {
      now: this.options.clock(),
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
      hiddenRequestIds: [...(this.hidden.get(viewer) ?? [])]
    });
  }

  /**
   * One request for the Waiting On detail view. It is found only among assessments the viewer
   * can read right now, so an unknown id, another project's id and a revoked issue all answer
   * NOT_AVAILABLE with nothing else. Reply, fulfilment and Jira status are reported apart.
   */
  async requestDetail(viewer: AccountId, requestId: string, options: { timeZone?: string } = {}): Promise<WaitingDetail | Failure<"NOT_AVAILABLE">> {
    const found = await this.findRequest(viewer, requestId);
    if (!found) return { ok: false, code: "NOT_AVAILABLE" };
    const { request, assessment } = found;
    const { bucket, assumedUtc } = dueBucket(request, this.options.clock(), options.timeZone);
    const history = this.decisionsByRequest.get(requestId) ?? [];
    const rows: ActivityItem[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.activity(viewer, { issueId: assessment.issueId, cursor });
      rows.push(...page.items.filter(row => row.requestId === requestId));
      cursor = page.nextCursor;
    } while (cursor !== null && rows.length < PAGE_SIZE);
    const involved = request.requesterId === viewer || request.responderIds.includes(viewer);
    const draft = await this.draftable(viewer, requestId);
    return {
      ok: true,
      request: { ...request, issueKey: assessment.issueKey, bucket, assumedUtc,
        risks: bucket === "overdue" ? [...request.risks, "overdue"] : [...request.risks] },
      jiraStatus: { ...assessment.jiraStatus },
      reply: { linked: request.replyLinked, acknowledgedOnly: request.replyLinked && request.state !== "fulfilled" },
      fulfilment: { state: request.state, fulfilledBy: request.state === "fulfilled" ? request.fulfilledBy : null },
      viewer: {
        hidden: this.hidden.get(viewer)?.has(requestId) ?? false,
        canHide: involved, canCorrect: this.reviewers.has(viewer), canFollowUp: draft.ok
      },
      decisionVersion: history.length,
      decisions: history.map(d => ({ version: d.version, action: d.action, reason: d.reason, reviewerId: d.reviewerId, at: d.at })),
      activity: rows.slice(0, PAGE_SIZE),
      policyVersion: assessment.policyVersion,
      resultVersion: await this.options.runtime.resultVersion(assessment.issueId),
      basedOn: "Based on shared issue content"
    };
  }

  async hide(viewer: AccountId, requestId: string): Promise<void> {
    const set = this.hidden.get(viewer) ?? new Set<string>();
    set.add(requestId);
    this.hidden.set(viewer, set);
  }

  async unhide(viewer: AccountId, requestId: string): Promise<void> {
    this.hidden.get(viewer)?.delete(requestId);
  }

  /** Review inbox: unresolved requests and open reports, kept apart; reports are not counted as requests. */
  async needsReview(viewer: AccountId, options: { timeZone?: string } = {}): Promise<{ requests: Array<WaitingEntry & { issueKey: string }>; reports: Report[] }> {
    const visible = await this.visibleAssessments(viewer);
    const readable = new Map(visible.map(a => [a.issueId, new Set(a.requests.map(r => r.id))]));
    const now = this.options.clock();
    return {
      requests: visible.flatMap(a => a.requests.filter(r => r.state === "needs_review").map(r => {
        const { bucket, assumedUtc } = dueBucket(r, now, options.timeZone);
        return {
          ...r,
          issueKey: a.issueKey,
          bucket,
          assumedUtc,
          risks: bucket === "overdue" ? [...r.risks, "overdue" as const] : [...r.risks]
        };
      })).sort(compareEntries),
      reports: this.reports.filter(r => r.open && readable.get(r.issueId)?.has(r.requestId)).map(r => ({ ...r }))
    };
  }

  async completionCheck(viewer: AccountId, issueId: string): Promise<
    | { ok: true; issueKey: string; jiraStatus: IssueAssessment["jiraStatus"]; label: string; tally: IssueTally;
        sections: Record<"review" | "waiting" | "fulfilled" | "excluded", AssessedRequest[]>; basedOn: string; model: string }
    | Failure<"NOT_AVAILABLE">
  > {
    if (!(await this.options.access.canReadIssue(viewer, issueId))) return { ok: false, code: "NOT_AVAILABLE" };
    // Access to this issue was checked above. Other stored issues are not needed to show one issue.
    const stored = (await this.options.runtime.results()).current.find(a => a.issueId === issueId);
    if (!stored) return { ok: false, code: "NOT_AVAILABLE" };
    const assessment = this.overlay(stored);
    const tally = issueTally(assessment);
    const pick = (state: AssessedRequest["state"]) => assessment.requests.filter(r => r.state === state);
    const done = assessment.jiraStatus.category === "done";
    const open = tally.waiting + tally.review;
    const label = tally.display === "no_explicit_requests" ? "No explicit requests"
      : tally.display === "all_excluded" ? "All requests excluded from tracking"
      : `${done && open > 0 ? "Done · unresolved items · " : ""}${tally.fulfilled}/${tally.total} fulfilled · ${tally.waiting} waiting · ${tally.review} review`;
    return {
      ok: true, issueKey: assessment.issueKey, jiraStatus: assessment.jiraStatus, label, tally,
      sections: { review: pick("needs_review"), waiting: pick("waiting"), fulfilled: pick("fulfilled"), excluded: pick("excluded") },
      basedOn: "Based on shared issue content", model: assessment.interpreter.modelVersion
    };
  }

  // ── Reports and reviewer decisions ────────────────────────────────────────

  async report(viewer: AccountId, input: { requestId: string; reason: string }): Promise<{ ok: true; reportId: string } | Failure<"NOT_AVAILABLE" | "INVALID_INPUT">> {
    if (typeof input.reason !== "string" || input.reason.trim() === "") return { ok: false, code: "INVALID_INPUT" };
    const found = await this.findRequest(viewer, input.requestId);
    if (!found) return { ok: false, code: "NOT_AVAILABLE" };
    const id = "report-" + ++this.counter;
    this.reports.push({ id, requestId: input.requestId, issueId: found.assessment.issueId, reporterId: viewer,
      reason: input.reason.trim(), at: this.options.clock(), open: true });
    return { ok: true, reportId: id };
  }

  async correct(viewer: AccountId, input: { requestId: string; action: DecisionAction; reason: string; expectedVersion: number }):
    Promise<{ ok: true; version: number } | Failure<"FORBIDDEN" | "NOT_AVAILABLE" | "VERSION_CONFLICT" | "INVALID_INPUT">> {
    if (!this.reviewers.has(viewer)) return { ok: false, code: "FORBIDDEN" };
    if (!["exclude", "restore", "set_waiting"].includes(input.action) || typeof input.reason !== "string" || input.reason.trim() === "") {
      return { ok: false, code: "INVALID_INPUT" };
    }
    const found = await this.findRequest(viewer, input.requestId);
    if (!found) return { ok: false, code: "NOT_AVAILABLE" };
    const history = this.decisionsByRequest.get(input.requestId) ?? [];
    if (input.expectedVersion !== history.length) return { ok: false, code: "VERSION_CONFLICT" };
    // Compare against the shared result without the previous decision applied.
    const { current } = await this.options.runtime.results();
    const raw = current.find(a => a.issueId === found.assessment.issueId)?.requests.find(r => r.id === input.requestId);
    if (!raw) return { ok: false, code: "NOT_AVAILABLE" };
    const decision: Decision = {
      requestId: input.requestId, issueId: found.assessment.issueId, version: history.length + 1, action: input.action,
      reason: input.reason.trim(), reviewerId: viewer, at: this.options.clock(), evidenceKey: evidenceKey(raw),
      policyVersion: found.assessment.policyVersion
    };
    // Re-check after every await: a concurrent decision must not be overwritten.
    const latest = this.decisionsByRequest.get(input.requestId) ?? [];
    if (latest.length !== history.length) return { ok: false, code: "VERSION_CONFLICT" };
    this.decisionsByRequest.set(input.requestId, [...history, decision]);
    const after = this.applyDecision(raw, found.assessment.policyVersion);
    this.reviewerRows.push({
      id: `decision:${input.requestId}@${decision.version}`, projectId: found.assessment.projectId,
      issueId: found.assessment.issueId, requestId: input.requestId,
      change: input.action === "exclude" ? "excluded" : input.action === "restore" ? "restored" : "reviewer_waiting",
      from: found.request.state, to: after.state, policyVersion: found.assessment.policyVersion, at: decision.at,
      actor: "reviewer", reason: decision.reason
    });
    for (const report of this.reports) if (report.requestId === input.requestId) report.open = false;
    return { ok: true, version: decision.version };
  }

  /** Decision history of a request the viewer can currently read. */
  async decisions(viewer: AccountId, requestId: string): Promise<Decision[]> {
    const history = this.decisionsByRequest.get(requestId) ?? [];
    const issueId = history[0]?.issueId;
    if (!issueId || (await this.findRequest(viewer, requestId))?.assessment.issueId !== issueId) return [];
    return history.map(d => ({ ...d }));
  }

  // ── Agent Activity ────────────────────────────────────────────────────────

  async activity(viewer: AccountId, filters: { issueId?: string; change?: string; actor?: "agent" | "reviewer"; cursor?: string | null } = {}):
    Promise<{ items: ActivityItem[]; nextCursor: string | null; emptyState: "no_activity" | "no_match" | null; canClearFilters: boolean }> {
    const agentRows = await this.options.runtime.activity();
    // Retain the history of still-visible requests, including prior approvals and withdrawals.
    const { current } = await this.options.runtime.results();
    const requests = new Map(current.map(a => [a.issueId, new Set(a.requests.map(r => r.id))]));
    // People read issue keys and request text, not internal ids.
    const named = new Map(current.map(a => [a.issueId, { issueKey: a.issueKey, text: new Map(a.requests.map(r => [r.id, r.deliverable])) }]));
    const all: ActivityItem[] = [
      ...agentRows.map((row, i) => ({ ...row, seq: i })),
      ...this.reviewerRows.map((row, i) => ({ ...row, seq: 1_000_000 + i }))
        .filter(row => this.options.runtime.isShown(row.issueId))
    ];
    const tracked = all.filter(row => requests.get(row.issueId)?.has(row.requestId));
    // One access check per issue, a few at a time, so a busy project stays inside the read deadline.
    const issueIds = [...new Set(tracked.map(row => row.issueId))];
    const readable = new Map<string, boolean>();
    for (let offset = 0; offset < issueIds.length; offset += 5) {
      const batch = issueIds.slice(offset, offset + 5);
      const grants = await Promise.all(batch.map(id => this.options.access.canReadIssue(viewer, id)));
      batch.forEach((id, i) => readable.set(id, grants[i]!));
    }
    const visible: ActivityItem[] = [];
    for (const row of tracked) {
      if (!readable.get(row.issueId)) continue;
      const label = named.get(row.issueId);
      const deliverable = label?.text.get(row.requestId);
      visible.push({ ...row, ...(label ? { issueKey: label.issueKey } : {}), ...(deliverable ? { deliverable } : {}), seq: visible.length });
    }
    visible.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.seq - a.seq));
    const filtered = visible.filter(row =>
      (!filters.issueId || row.issueId === filters.issueId) &&
      (!filters.change || row.change === filters.change) &&
      (!filters.actor || row.actor === filters.actor));
    const start = filters.cursor ? Number(filters.cursor) : 0;
    const items = filtered.slice(start, start + PAGE_SIZE);
    const hasFilters = Boolean(filters.issueId || filters.change || filters.actor);
    return {
      items,
      nextCursor: start + PAGE_SIZE < filtered.length ? String(start + PAGE_SIZE) : null,
      emptyState: filtered.length > 0 ? null : visible.length === 0 && !hasFilters ? "no_activity" : "no_match",
      canClearFilters: hasFilters
    };
  }

  async activityDetail(viewer: AccountId, rowId: string): Promise<{ ok: true; row: ActivityItem; current: AssessedRequest | null } | Failure<"NOT_AVAILABLE">> {
    let cursor: string | null = null;
    do {
      const page = await this.activity(viewer, { cursor });
      const row = page.items.find(r => r.id === rowId);
      if (row) {
        const found = await this.findRequest(viewer, row.requestId);
        return found ? { ok: true, row, current: found.request } : { ok: false, code: "NOT_AVAILABLE" };
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    return { ok: false, code: "NOT_AVAILABLE" };
  }

  // ── Follow-up drafts (copy only) ──────────────────────────────────────────

  private async draftable(viewer: AccountId, requestId: string): Promise<
    { ok: true; request: AssessedRequest; assessment: IssueAssessment; resultVersion: number } | Failure<"NOT_AVAILABLE" | "SOURCE_CHANGED">
  > {
    const issueId = requestId.split("/")[0] ?? "";
    if (!(await this.options.access.canReadIssue(viewer, issueId))) return { ok: false, code: "NOT_AVAILABLE" };
    const resultVersion = await this.options.runtime.resultVersion(issueId);
    if (resultVersion === null) return { ok: false, code: "SOURCE_CHANGED" };
    const found = await this.findRequest(viewer, requestId);
    if (!found) return { ok: false, code: "NOT_AVAILABLE" };
    const { request } = found;
    const responders = request.responderIds.filter(id => id !== viewer);
    if (request.requesterId !== viewer || request.state !== "waiting" || request.responderIds.length !== 1 || responders.length !== 1) {
      return { ok: false, code: "NOT_AVAILABLE" };
    }
    return { ok: true, request, assessment: found.assessment, resultVersion };
  }

  /** Forge invocations do not share a draft cache. Rebuild from current authorized facts on copy. */
  async followUpText(viewer: AccountId, requestId: string, expectedVersion?: number): Promise<
    { ok: true; text: string; resultVersion: number; issueId: string } | Failure<"NOT_AVAILABLE" | "SOURCE_CHANGED">
  > {
    const check = await this.draftable(viewer, requestId);
    if (!check.ok) return check;
    if (expectedVersion !== undefined && check.resultVersion !== expectedVersion)
      return { ok: false, code: "SOURCE_CHANGED" };
    const { request, assessment } = check;
    const name = this.options.directory?.displayName(request.responderIds[0]!) ?? "Hi";
    const subject = request.target?.subject ?? `${assessment.issueKey} ${request.deliverable.toLowerCase()}`;
    const text = request.kind === "approval"
      ? `${name}, could you confirm whether you approve the ${subject}? If approval is pending, what still needs to happen?`
      : `${name}, could you give an update on this request for ${assessment.issueKey}?\n\n${request.deliverable}`;
    return {ok: true, text, issueId: assessment.issueId, resultVersion: check.resultVersion};
  }

  async followUpDraft(viewer: AccountId, requestId: string): Promise<
    { ok: true; draft: { id: string; text: string; canCopy: true; canPost: false; resultVersion: number } } | Failure<"NOT_AVAILABLE" | "SOURCE_CHANGED">
  > {
    const result = await this.followUpText(viewer, requestId);
    if (!result.ok) return result;
    const {text, issueId, resultVersion} = result;
    const id = "draft-" + ++this.counter;
    this.drafts.set(id, { id, ownerId: viewer, requestId, issueId, resultVersion, text });
    return { ok: true, draft: { id, text, canCopy: true, canPost: false, resultVersion } };
  }

  /** Re-checks source, result version and access before returning text for the clipboard. */
  async copyDraft(viewer: AccountId, draftId: string): Promise<{ ok: true; text: string } | Failure<"NOT_AVAILABLE" | "SOURCE_CHANGED">> {
    const draft = this.drafts.get(draftId);
    if (!draft || draft.ownerId !== viewer) return { ok: false, code: "NOT_AVAILABLE" };
    const check = await this.draftable(viewer, draft.requestId);
    if (!check.ok || check.resultVersion !== draft.resultVersion) {
      const found = await this.findRequest(viewer, draft.requestId);
      if (!found || found.request.state !== "waiting" || (!check.ok && check.code === "NOT_AVAILABLE")) this.drafts.delete(draftId);
      return { ok: false, code: check.ok ? "SOURCE_CHANGED" : check.code === "NOT_AVAILABLE" ? "SOURCE_CHANGED" : check.code };
    }
    return { ok: true, text: draft.text };
  }

  /** The first integration is copy-only: there is no Jira write path. */
  async postDraft(_viewer: AccountId, _draftId: string): Promise<Failure<"NOT_SUPPORTED">> {
    return { ok: false, code: "NOT_SUPPORTED" };
  }

  // ── Project instructions ──────────────────────────────────────────────────

  async previewPolicy(viewer: AccountId, draft: InstructionDraft, sample?: string): Promise<
    | { ok: true; previewToken: string; issues: Array<{ issueId: string; changes: Array<{ requestId: string; from: string; to: string; reasons: string[] }> }> }
    | Failure<"FORBIDDEN" | "UNSAFE_INSTRUCTION" | "INVALID_INPUT" | "STOPPED" | "BUDGET_HELD">
  > {
    if (!(await this.options.access.isProjectAdmin(viewer))) return { ok: false, code: "FORBIDDEN" };
    const problem = checkInstructionDraft(draft);
    if (problem) return { ok: false, code: problem };
    const base = this.versions.at(-1)!;
    if (sample && !await this.options.access.canReadIssue(viewer, sample)) return {ok:false,code:"FORBIDDEN"};
    const result = await this.options.runtime.preview(this.policyFor(normaliseDraft(draft), base, "preview"), sample ? [sample] : undefined);
    if (!result.ok) return result;
    const readable: typeof result.issues = [];
    for (const issue of result.issues) {
      if ((sample || issue.changes.length > 0) && await this.options.access.canReadIssue(viewer, issue.issueId)) readable.push(issue);
    }
    if (sample && (readable.length !== 1 || readable[0]?.issueId !== sample ||
        !await this.options.access.isProjectAdmin(viewer))) return {ok:false,code:"FORBIDDEN"};
    // Unguessable and independent of shared counters: a preview changes no shared state.
    const token = `preview-${globalThis.crypto.randomUUID()}`;
    this.previews.set(token, { key: draftKey(draft), baseVersion: base.number, actor: viewer });
    return { ok: true, previewToken: token, issues: readable };
  }

  async publishPolicy(viewer: AccountId, input: { draft: InstructionDraft; baseVersion: number; previewToken: string }):
    Promise<{ ok: true; version: number } | Failure<"FORBIDDEN" | "VERSION_CONFLICT" | "PREVIEW_REQUIRED" | "UNSAFE_INSTRUCTION" | "INVALID_INPUT">> {
    if (!(await this.options.access.isProjectAdmin(viewer))) return { ok: false, code: "FORBIDDEN" };
    const problem = checkInstructionDraft(input.draft);
    if (problem) return { ok: false, code: problem };
    const base = this.versions.at(-1)!;
    if (input.baseVersion !== base.number) return { ok: false, code: "VERSION_CONFLICT" };
    const preview = this.previews.get(input.previewToken);
    if (!preview || preview.key !== draftKey(input.draft) || preview.baseVersion !== base.number || preview.actor !== viewer) {
      return { ok: false, code: "PREVIEW_REQUIRED" };
    }
    this.previews.delete(input.previewToken);
    const draft = normaliseDraft(input.draft);
    const number = base.number + 1;
    const policy = this.policyFor(draft, base, `policy-${number}`);
    const restoredFrom = this.pendingRestore?.key === draftKey(draft) ? this.pendingRestore.from : undefined;
    this.pendingRestore = null;
    this.versions.push({ number, policy, draft, publishedBy: viewer, at: this.options.clock(),
      ...(restoredFrom !== undefined ? { restoredFrom } : {}) });
    this.options.runtime.applyPolicy(policy);
    return { ok: true, version: number };
  }

  private pendingRestore: { key: string; from: number } | null = null;

  /** Restore copies an old version into a draft; it still needs preview and publish. */
  async restorePolicy(viewer: AccountId, version: number): Promise<{ ok: true; draft: InstructionDraft } | Failure<"FORBIDDEN" | "NOT_AVAILABLE">> {
    if (!(await this.options.access.isProjectAdmin(viewer))) return { ok: false, code: "FORBIDDEN" };
    const record = this.versions.find(v => v.number === version);
    if (!record) return { ok: false, code: "NOT_AVAILABLE" };
    const draft = normaliseDraft({ text: record.draft.text, rules: { ...record.draft.rules } });
    this.pendingRestore = { key: draftKey(draft), from: version };
    return { ok: true, draft };
  }

  policyHistory(): PolicyVersionRecord[] {
    return this.versions.map(v => ({ ...v }));
  }

  private policyFor(draft: InstructionDraft, base: PolicyVersionRecord, version: string): RequestPolicy {
    const instructionsVersion = draft.text === base.draft.text
      ? base.policy.instructionsVersion ?? base.policy.version
      : `text-${hashText(draft.text)}`;
    return { version, instructionsVersion, ...(draft.text ? { instructionsText: draft.text } : {}), rules: { ...draft.rules } };
  }

  // ── Agent Settings ────────────────────────────────────────────────────────

  async settingsView(viewer: AccountId): Promise<{
    canEdit: boolean; version: number; policyVersion: number; instructions: string;
    enabled: boolean; mode: string; paused: boolean; excludedLabels: string[]; dailyLimit: number | null; reviewers: AccountId[] | null;
    status: ReturnType<ProjectRuntime["status"]> | Pick<ReturnType<ProjectRuntime["status"]>, "state" | "reasons">
  }> {
    const admin = await this.options.access.isProjectAdmin(viewer);
    const settings = this.options.runtime.settings();
    const latest = this.versions.at(-1)!;
    const status = this.options.runtime.status();
    return {
      canEdit: admin, version: this.settingsVersion, policyVersion: latest.number, instructions: latest.draft.text,
      enabled: settings.enabled, mode: settings.mode, paused: settings.paused, excludedLabels: settings.excludedLabels,
      dailyLimit: this.dailyLimit, reviewers: admin ? [...this.reviewers] : null,
      // Project-wide counts are admin-only; other viewers see only the operating state.
      status: admin ? status : { state: status.state, reasons: status.reasons }
    };
  }

  async updateSettings(viewer: AccountId, input: {
    expectedVersion: number; enabled?: boolean; mode?: "automatic" | "manual"; paused?: boolean; excludedLabels?: string[];
    reviewers?: AccountId[]; dailyLimit?: number | null;
  }): Promise<{ ok: true; version: number } | Failure<"FORBIDDEN" | "VERSION_CONFLICT" | "INVALID_INPUT">> {
    if (!(await this.options.access.isProjectAdmin(viewer))) return { ok: false, code: "FORBIDDEN" };
    if (input.expectedVersion !== this.settingsVersion) return { ok: false, code: "VERSION_CONFLICT" };
    if ((input.mode !== undefined && input.mode !== "automatic" && input.mode !== "manual")
        || (input.reviewers !== undefined && (!Array.isArray(input.reviewers) || input.reviewers.some(r => typeof r !== "string" || r === "")))
        || (input.excludedLabels !== undefined && (!Array.isArray(input.excludedLabels) || input.excludedLabels.some(l => typeof l !== "string")))) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    if (input.dailyLimit !== undefined && input.dailyLimit !== null && (!Number.isInteger(input.dailyLimit) || input.dailyLimit < 0)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") return { ok: false, code: "INVALID_INPUT" };
    const runtime = this.options.runtime;
    if (input.enabled === true) runtime.enable();
    if (input.enabled === false) runtime.disable();
    if (input.mode) runtime.setMode(input.mode);
    if (input.excludedLabels) runtime.setExcludedLabels(input.excludedLabels);
    if (input.paused === true) runtime.pause();
    if (input.paused === false) runtime.resume();
    if (input.reviewers) this.reviewers = new Set(input.reviewers);
    if (input.dailyLimit !== undefined) {
      this.dailyLimit = input.dailyLimit;
      runtime.setDailyLimit(input.dailyLimit);
    }
    return { ok: true, version: ++this.settingsVersion };
  }
}
