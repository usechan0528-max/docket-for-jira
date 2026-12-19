import type { AccountId, AssessedRequest, IssueAssessment, RequestState, RiskReason } from "./types.js";

export interface IssueTally {
  fulfilled: number;
  waiting: number;
  review: number;
  excluded: number;
  /** fulfilled + waiting + review; excluded requests leave the denominator. */
  total: number;
  display: "tracked" | "no_explicit_requests" | "all_excluded" | "incomplete";
}

/** "2/3 fulfilled · 1 waiting" counts for one issue (FUNCTIONAL_SPEC §2.2). */
export function issueTally(assessment: IssueAssessment): IssueTally {
  const count = (state: RequestState) => assessment.requests.filter(r => r.state === state).length;
  const fulfilled = count("fulfilled");
  const waiting = count("waiting");
  const review = count("needs_review");
  const excluded = count("excluded");
  const total = fulfilled + waiting + review;
  const display: IssueTally["display"] =
    assessment.status === "held" ? "incomplete" :
    total > 0 ? "tracked" :
    excluded > 0 ? "all_excluded" : "no_explicit_requests";
  return { fulfilled, waiting, review, excluded, total, display };
}

export type DueBucket = "overdue" | "today" | "future" | "none";

export interface DueView {
  bucket: DueBucket;
  timeZone: string;
  /** True when the viewer's time zone was unknown and UTC was used; the UI must say so. */
  assumedUtc: boolean;
}

function calendarDate(now: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Due bucket by the viewer's calendar date. Only explicit due dates count;
 * promised or scheduled dates never become overdue.
 */
export function dueBucket(request: Pick<AssessedRequest, "due">, now: string, timeZone?: string): DueView {
  let zone = "UTC";
  let assumedUtc = true;
  if (timeZone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
      zone = timeZone;
      assumedUtc = false;
    } catch {
      zone = "UTC";
    }
  }
  if (!request.due) return { bucket: "none", timeZone: zone, assumedUtc };
  const today = calendarDate(now, zone);
  const due = request.due.date;
  const bucket: DueBucket = due < today ? "overdue" : due === today ? "today" : "future";
  return { bucket, timeZone: zone, assumedUtc };
}

export type WaitingTab = "others" | "me" | "team";

export interface WaitingEntry extends Omit<AssessedRequest, "risks"> {
  bucket: DueBucket;
  assumedUtc: boolean;
  /** Assessment risks plus view-time risks such as overdue. */
  risks: Array<RiskReason | "overdue">;
}

export interface WaitingGroup {
  accountId: AccountId;
  requests: WaitingEntry[];
}

export interface WaitingOptions {
  now: string;
  timeZone?: string;
  /** Personal "Hide for me" list; applies only to the two personal tabs. */
  hiddenRequestIds?: readonly string[];
}

const BUCKET_ORDER: Record<DueBucket, number> = { overdue: 0, today: 1, future: 2, none: 3 };

export function compareEntries(a: WaitingEntry, b: WaitingEntry): number {
  const bucket = BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket];
  if (bucket !== 0) return bucket;
  const due = (a.due?.date ?? "").localeCompare(b.due?.date ?? "");
  if (due !== 0) return due;
  const time = Date.parse(a.requestedAt) - Date.parse(b.requestedAt);
  if (time !== 0) return time;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Waiting On tabs computed per viewer (FUNCTIONAL_SPEC §3 WO). Groups are keyed by
 * account ID, so identical display names never merge. Callers must pass only requests
 * the viewer may currently read.
 */
export function waitingOn(
  requests: readonly AssessedRequest[],
  viewerId: AccountId,
  tab: WaitingTab,
  options: WaitingOptions
): WaitingGroup[] {
  const hidden = new Set(tab === "team" ? [] : options.hiddenRequestIds ?? []);
  const groups = new Map<AccountId, WaitingEntry[]>();
  const add = (key: AccountId, entry: WaitingEntry) => {
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  };
  for (const request of requests) {
    if (request.state !== "waiting" || hidden.has(request.id)) continue;
    const { bucket, assumedUtc } = dueBucket(request, options.now, options.timeZone);
    const entry: WaitingEntry = {
      ...request,
      bucket,
      assumedUtc,
      risks: bucket === "overdue" ? [...request.risks, "overdue"] : [...request.risks]
    };
    if (tab === "others") {
      if (request.requesterId !== viewerId) continue;
      for (const responder of request.responderIds) if (responder !== viewerId) add(responder, entry);
    } else if (tab === "me") {
      if (request.requesterId === viewerId || !request.responderIds.includes(viewerId)) continue;
      add(request.requesterId, entry);
    } else {
      for (const responder of request.responderIds) add(responder, entry);
    }
  }
  const result = [...groups].map(([accountId, list]) => ({ accountId, requests: list.sort(compareEntries) }));
  return result.sort((a, b) => compareEntries(a.requests[0]!, b.requests[0]!) || (a.accountId < b.accountId ? -1 : 1));
}

export type ChangeKind =
  | "requested" | "fulfilled" | "reapproved" | "approval_withdrawn" | "conflict"
  | "review_required" | "reopened" | "due_changed" | "removed";

export interface RequestChange {
  requestId: string;
  issueId: string;
  change: ChangeKind;
  from: RequestState | "new";
  to: RequestState | "removed";
}

const REVIEW_EVENTS = [["approval_withdrawn", "approval_withdrawn"], ["conflicting_evidence", "conflict"]] as const;

/**
 * Activity candidates between two confirmed results (FUNCTIONAL_SPEC Agent Activity).
 * Unchanged re-analysis yields nothing; held results never produce activity.
 */
export function diffAssessments(previous: IssueAssessment | null, next: IssueAssessment): RequestChange[] {
  if (next.status !== "current") return [];
  const before = new Map((previous?.requests ?? []).map(r => [r.id, r]));
  const changes: RequestChange[] = [];
  for (const request of next.requests) {
    const old = before.get(request.id);
    before.delete(request.id);
    const base = { requestId: request.id, issueId: request.issueId, to: request.state };
    if (!old) {
      changes.push({ ...base, change: "requested", from: "new" });
      continue;
    }
    if (old.state !== request.state) {
      const change: ChangeKind =
        request.state === "fulfilled" ? (request.reasons.includes("reapproved") ? "reapproved" : "fulfilled") :
        request.state === "needs_review" ? (
          request.reasons.includes("approval_withdrawn") ? "approval_withdrawn" :
          request.reasons.includes("conflicting_evidence") ? "conflict" : "review_required") :
        "reopened";
      changes.push({ ...base, change, from: old.state });
    } else if (request.state === "needs_review" && REVIEW_EVENTS.some(([reason]) =>
        request.reasons.includes(reason) && !old.reasons.includes(reason))) {
      // An approval and its withdrawal (or a conflicting answer) can be analysed in one pass while the
      // request is already in review. The state does not move, but the event itself must be recorded.
      const [, change] = REVIEW_EVENTS.find(([reason]) =>
        request.reasons.includes(reason) && !old.reasons.includes(reason))!;
      changes.push({ ...base, change, from: old.state });
    } else if ((old.due?.date ?? null) !== (request.due?.date ?? null)) {
      changes.push({ ...base, change: "due_changed", from: old.state });
    }
  }
  for (const old of before.values()) {
    changes.push({ requestId: old.id, issueId: old.issueId, change: "removed", from: old.state, to: "removed" });
  }
  return changes;
}
