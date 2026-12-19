import { hashOf, isAction, type ActionKind } from "../policy/index.js";
import { evaluate, plainTarget, recheck } from "./checks.js";
import {
  allSatisfied, awaiting, approvedBy, computeChangeHash, effectiveStatus, failure, isLapsed, isSatisfied,
  participants, recordHash, toView
} from "./model.js";
import type {
  ApprovalPorts, ApprovalRecord, ApprovalView, CallerContext, Executor, Failure, HandlerResult, HistoryEntry,
  HistoryKind, Risk, Visibility
} from "./types.js";

const HOUR = 60 * 60 * 1000;
const MAX_BULK = 20;
const MAX_TEXT = 2000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const posInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const ok = <T>(value: T): HandlerResult<T> => ({ ok: true, value });

/** Accept only the listed keys; reject unknown fields such as a payload-supplied approver identity. */
function shape(payload: unknown, required: readonly string[], optional: readonly string[] = []): Obj | null {
  if (!isObj(payload)) return null;
  const allowed = new Set([...required, ...optional]);
  if (Object.keys(payload).some(k => !allowed.has(k))) return null;
  return required.every(k => payload[k] !== undefined) ? payload : null;
}

const validCaller = (c: CallerContext) => !!c && str(c.installationId) && str(c.accountId) &&
  (c.agentId === undefined || str(c.agentId));
const isAi = (c: CallerContext) => c.agentId !== undefined;

const entry = (caller: CallerContext, kind: HistoryKind, revision: number, now: number,
  extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at: now, actorId: caller.accountId, ...(caller.agentId ? { agentId: caller.agentId } : {}), kind, revision, ...extra
});

type Loaded = { record: ApprovalRecord } | { fail: Failure };

export function approvalHandlers(ports: ApprovalPorts) {
  const now = () => ports.clock.now();

  async function canView(accountId: string, r: ApprovalRecord) {
    return participants(r).has(accountId) &&
      (await ports.permissions.canViewTarget(accountId, plainTarget(r.target))) === "granted";
  }

  async function loadVisible(caller: CallerContext, id: unknown): Promise<Loaded> {
    if (!str(id)) return { fail: failure("INVALID_INPUT") };
    const record = await ports.store.read(caller.installationId, id);
    if (!record || !(await canView(caller.accountId, record))) return { fail: failure("NOT_AVAILABLE") };
    return { record };
  }

  async function commit(prev: ApprovalRecord, next: Omit<ApprovalRecord, "version">): Promise<ApprovalRecord | null> {
    const record = { ...next, version: prev.version + 1 } as ApprovalRecord;
    return (await ports.store.write(record, prev.version)) ? record : null;
  }

  /** Same caller + key + content returns the current state; same key with other content is a conflict. */
  function replay(r: ApprovalRecord, caller: CallerContext, key: string, signature: string): "none" | "same" | "conflict" {
    const prior = r.history.find(h => h.idempotencyKey === key && h.actorId === caller.accountId);
    if (!prior) return "none";
    return prior.signature === signature ? "same" : "conflict";
  }

  const view = (r: ApprovalRecord, caller: CallerContext) => toView(r, caller.accountId, now());

  async function lapse(r: ApprovalRecord, caller: CallerContext, kind: "expired" | "superseded") {
    await commit(r, { ...r, status: kind, history: [...r.history, entry(caller, kind, r.revision, now())] });
  }

  /** Shared prelude for state-changing commands on one request. */
  async function prepare(caller: CallerContext, p: Obj, signature: string):
    Promise<{ record: ApprovalRecord; replayed?: ApprovalView } | { fail: Failure }> {
    const loaded = await loadVisible(caller, p.requestId);
    if ("fail" in loaded) return loaded;
    const record = loaded.record;
    const seen = replay(record, caller, p.idempotencyKey as string, signature);
    if (seen === "same") return { record, replayed: view(record, caller) };
    if (seen === "conflict") return { fail: failure("IDEMPOTENCY_CONFLICT") };
    if (record.version !== p.expectedVersion) return { fail: failure("VERSION_CONFLICT") };
    if (isLapsed(record, now())) {
      await lapse(record, caller, "expired");
      return { fail: failure("APPROVAL_EXPIRED") };
    }
    return { record };
  }

  async function create(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["action", "target", "before", "after", "reason", "visibility", "risk", "idempotencyKey"],
      ["evidence", "costEstimate", "links", "event"]);
    if (!validCaller(caller) || !p || !isAction(p.action) || !isObj(p.target) || !str(p.target.projectId) ||
        (p.target.issueKey !== undefined && !str(p.target.issueKey)) ||
        Object.keys(p.target).some(k => k !== "projectId" && k !== "issueKey") ||
        !isObj(p.before) || !isObj(p.after) || !str(p.reason, MAX_TEXT) || !str(p.idempotencyKey) ||
        !["private", "team", "project"].includes(p.visibility as string) ||
        !["low", "medium", "high"].includes(p.risk as string) ||
        (p.evidence !== undefined && !(Array.isArray(p.evidence) &&
          p.evidence.every(e => isObj(e) && str(e.sourceId) && str(e.revision)))) ||
        (p.costEstimate !== undefined && p.costEstimate !== null &&
          !(typeof p.costEstimate === "number" && Number.isFinite(p.costEstimate) && p.costEstimate >= 0)) ||
        (p.links !== undefined && !(isObj(p.links) &&
          Object.entries(p.links).every(([k, v]) => ["taskId", "conversationId"].includes(k) && str(v)))) ||
        (p.event !== undefined && !str(p.event))) {
      return failure("INVALID_INPUT");
    }
    const action = p.action as ActionKind;
    const target = plainTarget(p.target as { projectId: string; issueKey?: string });
    const { idempotencyKey, ...content } = p;
    const createKey = `${caller.accountId}|${idempotencyKey as string}`;
    const createSignature = hashOf({ agentId: caller.agentId ?? null, content });

    const existing = (await ports.store.list(caller.installationId)).find(r => r.createKey === createKey);
    if (existing) {
      if (existing.createSignature !== createSignature) return failure("IDEMPOTENCY_CONFLICT");
      return (await canView(caller.accountId, existing)) ? ok(view(existing, caller)) : failure("NOT_AVAILABLE");
    }
    if ((await ports.permissions.canViewTarget(caller.accountId, target)) !== "granted") return failure("NOT_AVAILABLE");
    const sourceVersion = await ports.targets.currentVersion(target);
    if (sourceVersion === null) return failure("NOT_AVAILABLE");

    const executor: Executor = caller.agentId
      ? { kind: "ai", userId: caller.accountId, agentId: caller.agentId }
      : { kind: "user", userId: caller.accountId };
    const initiatedBy = isAi(caller) ? "ai" : "user";
    const at = now();
    const decision = await evaluate(ports, { installationId: caller.installationId, executor, initiatedBy, action,
      target, now: at, ...(p.event !== undefined ? { event: p.event as string } : {}) });
    if (decision.outcome === "deny") return failure(decision.code ?? "POLICY_DENIED");
    if (decision.outcome === "allow") return failure("APPROVAL_NOT_REQUIRED");

    const ttlMs = decision.approvalTtlMs ?? 24 * HOUR;
    const before = p.before as Obj, after = p.after as Obj;
    const links = (p.links ?? {}) as { taskId?: string; conversationId?: string };
    const draft: Omit<ApprovalRecord, "version"> = {
      installationId: caller.installationId, id: ports.ids.next(), revision: 1, status: "pending",
      requesterId: caller.accountId, executor, initiatedBy, action,
      target: { ...target, sourceVersion }, reason: (p.reason as string).trim(),
      evidence: ((p.evidence ?? []) as { sourceId: string; revision: string }[]).map(e => ({ sourceId: e.sourceId, revision: e.revision })),
      visibility: p.visibility as Visibility, before, after,
      changeHash: computeChangeHash({ action, target, sourceVersion, before, after }),
      risk: p.risk as Risk, costEstimate: (p.costEstimate ?? null) as number | null,
      requirements: decision.requirements.map(r => ({ id: r.id, mode: r.mode, approvers: [...r.approvers] })),
      approvals: [], policyVersion: decision.policyVersion, ttlMs, createdAt: at, expiresAt: at + ttlMs,
      links: { taskId: links.taskId ?? null, conversationId: links.conversationId ?? null },
      createKey, createSignature, claim: null,
      history: [entry(caller, "created", 1, at)]
    };
    const record = { ...draft, version: 1 } as ApprovalRecord;
    if (!(await ports.store.write(record, 0))) return failure("VERSION_CONFLICT");
    return ok(view(record, caller));
  }

  async function list(caller: CallerContext, payload: unknown = {}): Promise<HandlerResult<{ items: ApprovalView[]; total: number }>> {
    const p = shape(payload ?? {}, [], ["filter", "taskId", "conversationId"]);
    if (!validCaller(caller) || !p || (p.filter !== undefined && !["awaiting_me", "requested_by_me", "all"].includes(p.filter as string)) ||
        (p.taskId !== undefined && !str(p.taskId)) || (p.conversationId !== undefined && !str(p.conversationId))) {
      return failure("INVALID_INPUT");
    }
    const at = now();
    const items: ApprovalView[] = [];
    // One version read per target per listing, however many approvals point at it.
    const versions = new Map<string, Promise<string | null>>();
    const targetVersion = (t: ApprovalRecord["target"]) => {
      const plain = plainTarget(t);
      const key = JSON.stringify([plain.projectId, plain.issueKey ?? null]);
      if (!versions.has(key)) versions.set(key, ports.targets.currentVersion(plain));
      return versions.get(key)!;
    };
    for (const r of await ports.store.list(caller.installationId)) {
      if (p.taskId !== undefined && r.links.taskId !== p.taskId) continue;
      if (p.conversationId !== undefined && r.links.conversationId !== p.conversationId) continue;
      if (p.filter === "requested_by_me" && r.requesterId !== caller.accountId) continue;
      if (p.filter === "awaiting_me" && !(effectiveStatus(r, at) === "pending" &&
          r.requirements.some(req => awaiting(r, req).includes(caller.accountId)))) continue;
      // Access is re-checked per item before counting.
      if (!(await canView(caller.accountId, r))) continue;
      // A target confirmed to have changed after the request can no longer be approved (decide()
      // lapses it as superseded), so it is not awaiting anyone's decision. An unknown version (null)
      // is left to the access check above, never read as "changed". Reading never writes the lapse.
      if (p.filter === "awaiting_me") {
        try {
          const current = await targetVersion(r.target);
          if (current !== null && current !== r.target.sourceVersion) continue;
        } catch (error) {
          if (error instanceof Error && error.message === "NOT_AVAILABLE") continue;
          throw error;
        }
      }
      items.push(toView(r, caller.accountId, at));
    }
    items.sort((a, b) => a.expiresAt - b.expiresAt || (a.id < b.id ? -1 : 1));
    return ok({ items, total: items.length });
  }

  async function get(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["requestId"]);
    if (!validCaller(caller) || !p) return failure("INVALID_INPUT");
    const loaded = await loadVisible(caller, p.requestId);
    return "fail" in loaded ? loaded.fail : ok(view(loaded.record, caller));
  }

  async function decide(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["requestId", "decision", "expectedVersion", "idempotencyKey"], ["comment"]);
    if (!validCaller(caller) || !p || !["approve", "reject", "request_changes"].includes(p.decision as string) ||
        !posInt(p.expectedVersion) || !str(p.idempotencyKey) || (p.comment !== undefined && !str(p.comment, MAX_TEXT))) {
      return failure("INVALID_INPUT");
    }
    if (isAi(caller)) return failure("AI_CANNOT_APPROVE");
    const decision = p.decision as "approve" | "reject" | "request_changes";
    const signature = hashOf({ op: "decide", decision, expectedVersion: p.expectedVersion, comment: p.comment ?? null });
    const prepared = await prepare(caller, p, signature);
    if ("fail" in prepared) return prepared.fail;
    if (prepared.replayed) return ok(prepared.replayed);
    const record = prepared.record;
    if (record.status !== "pending") return failure("INVALID_STATE");

    const me = caller.accountId;
    const mine = record.requirements.filter(req => req.approvers.includes(me));
    if (mine.length === 0) return failure("NOT_AUTHORIZED");
    const turn = mine.filter(req => awaiting(record, req).includes(me));
    if (decision === "approve" && turn.length === 0) {
      const blocked = mine.some(req => req.mode === "sequential" && !isSatisfied(record, req) && !approvedBy(record, req).includes(me));
      return failure(blocked ? "NOT_YOUR_TURN" : "ALREADY_DECIDED");
    }
    if (!(await ports.permissions.isEligibleApprover(me, record))) return failure("APPROVER_NOT_ELIGIBLE");

    const at = now();
    const current = await ports.targets.currentVersion(plainTarget(record.target));
    if (current === null) return failure("NOT_AVAILABLE");
    if (current !== record.target.sourceVersion) {
      await lapse(record, caller, "superseded");
      return failure("TARGET_CHANGED");
    }
    if (decision === "approve") {
      if (recordHash(record) !== record.changeHash) return failure("INTEGRITY_ERROR");
      const denied = await recheck(ports, record, at);
      if (denied) return denied;
    }

    const kind: HistoryKind = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "changes_requested";
    const approvals = decision === "approve"
      ? [...record.approvals, ...turn.map(req => ({ requirementId: req.id, approverId: me, revision: record.revision, at }))]
      : record.approvals;
    const next = { ...record, approvals };
    const status = decision === "approve" ? (allSatisfied(next) ? "approved" : "pending")
      : decision === "reject" ? "rejected" : "changes_requested";
    const saved = await commit(record, {
      ...next, status,
      history: [...record.history, entry(caller, kind, record.revision, at, {
        idempotencyKey: p.idempotencyKey as string, signature,
        ...(p.comment !== undefined ? { note: (p.comment as string).trim() } : {})
      })]
    });
    return saved ? ok(view(saved, caller)) : failure("VERSION_CONFLICT");
  }

  const OPEN = ["pending", "changes_requested", "approved"];

  async function cancel(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["requestId", "expectedVersion", "idempotencyKey"], ["reason"]);
    if (!validCaller(caller) || !p || !posInt(p.expectedVersion) || !str(p.idempotencyKey) ||
        (p.reason !== undefined && !str(p.reason, MAX_TEXT))) return failure("INVALID_INPUT");
    const signature = hashOf({ op: "cancel", expectedVersion: p.expectedVersion, reason: p.reason ?? null });
    const prepared = await prepare(caller, p, signature);
    if ("fail" in prepared) return prepared.fail;
    if (prepared.replayed) return ok(prepared.replayed);
    const record = prepared.record;
    if (record.requesterId !== caller.accountId) return failure("NOT_AUTHORIZED");
    if (!OPEN.includes(record.status) || record.claim !== null) return failure("INVALID_STATE");
    const saved = await commit(record, { ...record, status: "cancelled",
      history: [...record.history, entry(caller, "cancelled", record.revision, now(), {
        idempotencyKey: p.idempotencyKey as string, signature,
        ...(p.reason !== undefined ? { note: (p.reason as string).trim() } : {})
      })] });
    return saved ? ok(view(saved, caller)) : failure("VERSION_CONFLICT");
  }

  async function revise(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["requestId", "expectedVersion", "idempotencyKey", "after"], ["reason"]);
    if (!validCaller(caller) || !p || !posInt(p.expectedVersion) || !str(p.idempotencyKey) || !isObj(p.after) ||
        (p.reason !== undefined && !str(p.reason, MAX_TEXT))) return failure("INVALID_INPUT");
    const signature = hashOf({ op: "revise", expectedVersion: p.expectedVersion, after: p.after, reason: p.reason ?? null });
    const prepared = await prepare(caller, p, signature);
    if ("fail" in prepared) return prepared.fail;
    if (prepared.replayed) return ok(prepared.replayed);
    const record = prepared.record;
    if (record.requesterId !== caller.accountId) return failure("NOT_AUTHORIZED");
    if (!OPEN.includes(record.status) || record.claim !== null) return failure("INVALID_STATE");
    const current = await ports.targets.currentVersion(plainTarget(record.target));
    if (current !== record.target.sourceVersion) {
      await lapse(record, caller, "superseded");
      return failure("TARGET_CHANGED");
    }
    const at = now();
    const denied = await recheck(ports, record, at);
    if (denied) return denied;
    const after = p.after as Obj;
    const revision = record.revision + 1;
    const saved = await commit(record, {
      ...record, after, revision, status: "pending", approvals: [],
      reason: p.reason !== undefined ? (p.reason as string).trim() : record.reason,
      changeHash: computeChangeHash({ action: record.action, target: record.target,
        sourceVersion: record.target.sourceVersion, before: record.before, after }),
      expiresAt: at + record.ttlMs,
      history: [...record.history, entry(caller, "revised", revision, at, {
        idempotencyKey: p.idempotencyKey as string, signature, note: `previous hash ${record.changeHash}` })]
    });
    return saved ? ok(view(saved, caller)) : failure("VERSION_CONFLICT");
  }

  async function replaceApprover(caller: CallerContext, payload: unknown): Promise<HandlerResult<ApprovalView>> {
    const p = shape(payload, ["requestId", "requirementId", "from", "to", "expectedVersion", "idempotencyKey"]);
    if (!validCaller(caller) || !p || !str(p.requirementId) || !str(p.from) || !str(p.to) || p.from === p.to ||
        !posInt(p.expectedVersion) || !str(p.idempotencyKey)) return failure("INVALID_INPUT");
    if (isAi(caller)) return failure("NOT_AUTHORIZED");
    const signature = hashOf({ op: "replace", requirementId: p.requirementId, from: p.from, to: p.to, expectedVersion: p.expectedVersion });
    const prepared = await prepare(caller, p, signature);
    if ("fail" in prepared) return prepared.fail;
    if (prepared.replayed) return ok(prepared.replayed);
    const record = prepared.record;
    if (record.requesterId !== caller.accountId) return failure("NOT_AUTHORIZED");
    const req = record.requirements.find(r => r.id === p.requirementId);
    // The real user's own confirmation cannot be handed to someone else.
    if (!req || req.id === "default" || !req.approvers.includes(p.from as string) || req.approvers.includes(p.to as string)) {
      return failure("INVALID_INPUT");
    }
    if (!OPEN.includes(record.status) || record.claim !== null) return failure("INVALID_STATE");
    const requirements = record.requirements.map(r => r.id !== req.id ? r
      : { ...r, approvers: r.approvers.map(a => (a === p.from ? p.to as string : a)) });
    const candidate = { ...record, requirements };
    if (!(await ports.permissions.isEligibleApprover(p.to as string, candidate))) return failure("APPROVER_NOT_ELIGIBLE");
    const saved = await commit(record, {
      ...candidate, approvals: [], status: record.status === "approved" ? "pending" : record.status,
      history: [...record.history, entry(caller, "approver_replaced", record.revision, now(), {
        idempotencyKey: p.idempotencyKey as string, signature, note: `${req.id}: ${p.from as string} -> ${p.to as string}` })]
    });
    return saved ? ok(view(saved, caller)) : failure("VERSION_CONFLICT");
  }

  type BulkItem = { requestId: string; ok: true; status: string; version: number } | { requestId: string; ok: false; code: string };

  async function bulkApprove(caller: CallerContext, payload: unknown): Promise<HandlerResult<{ results: BulkItem[] }>> {
    const p = shape(payload, ["items", "idempotencyKey"]);
    const items = p?.items;
    if (!validCaller(caller) || !p || !str(p.idempotencyKey) || !Array.isArray(items) || items.length === 0 ||
        items.length > MAX_BULK || !items.every(i => shape(i, ["requestId", "expectedVersion"]) && str(i.requestId) && posInt(i.expectedVersion)) ||
        new Set(items.map(i => i.requestId)).size !== items.length) return failure("INVALID_INPUT");
    if (isAi(caller)) return failure("AI_CANNOT_APPROVE");
    const records: ApprovalRecord[] = [];
    for (const i of items as { requestId: string }[]) {
      const loaded = await loadVisible(caller, i.requestId);
      if ("fail" in loaded) return loaded.fail;
      records.push(loaded.record);
    }
    const project = records[0]?.target.projectId;
    if (!records.every(r => r.action === "change_label" && r.risk === "low" && r.target.projectId === project)) {
      return failure("BULK_NOT_ALLOWED");
    }
    const results: BulkItem[] = [];
    for (const i of items as { requestId: string; expectedVersion: number }[]) {
      // Each item goes through the full single-decision path, including every re-check.
      const r = await decide(caller, { requestId: i.requestId, decision: "approve", expectedVersion: i.expectedVersion,
        idempotencyKey: `${p.idempotencyKey as string}:${i.requestId}` });
      results.push(r.ok ? { requestId: i.requestId, ok: true, status: r.value.status, version: r.value.version }
        : { requestId: i.requestId, ok: false, code: r.code });
    }
    return ok({ results });
  }

  /** Scheduled sweep: persist expiry for open, unclaimed requests past expiresAt. */
  async function expireDue(installationId: string): Promise<number> {
    const at = now();
    let count = 0;
    const system: CallerContext = { installationId, accountId: "system" };
    for (const r of await ports.store.list(installationId)) {
      if (!isLapsed(r, at)) continue;
      if (await commit(r, { ...r, status: "expired", history: [...r.history, entry(system, "expired", r.revision, at)] })) count++;
    }
    return count;
  }

  return { create, list, get, decide, cancel, revise, replaceApprover, bulkApprove, expireDue };
}

export type ApprovalHandlers = ReturnType<typeof approvalHandlers>;

/** Step-shaped convenience: decideApproval(ports, caller, requestId, decision, expectedVersion, idempotencyKey). */
export function decideApproval(ports: ApprovalPorts, caller: CallerContext, requestId: string,
  decision: "approve" | "reject" | "request_changes", expectedVersion: number, idempotencyKey: string, comment?: string) {
  return approvalHandlers(ports).decide(caller, {
    requestId, decision, expectedVersion, idempotencyKey, ...(comment !== undefined ? { comment } : {})
  });
}
