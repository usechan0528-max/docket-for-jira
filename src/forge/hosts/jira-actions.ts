import {scopeKey,stopCheck} from "../../domain/safety-center/controls.js";
import { createHash } from "node:crypto";
import {trackPending,type PendingAction} from "../pending-actions.js";
import { z } from "zod";
import {
  checkPayload, contentHash, dispatchKey, executeAction, reconcileAction, targetOf,
  type ActionDeps, type ActionDraft, type ActionPayload, type CallerContext, type DispatchRecord, type DispatchStore,
  type ErrorCode as ActionErrorCode, type IdempotencyRecord, type JiraUserGateway, type TargetRef
} from "../../domain/actions/index.js";
import {
  confirmConversion, conversionActionId, parseMapping, previewConversion, reconcileConversion,
  type ConversionDeps, type CreateMetaReader
} from "../../domain/conversion/index.js";
import {
  actionApprovalAfter, createApprovalVerifier, createPolicyDecider, createPrivateTaskLinker, createPrivateTaskReader,
  createSafetyGate, JIRA_WRITE_WINDOW_MS, policyActionKind, type ActionTargetResolver, type WriteVolumeGate,
  type WriteVolumeLedger
} from "../../domain/integration/index.js";

export { JIRA_WRITE_WINDOW_MS };
import { approvalHandlers } from "../../domain/approvals/index.js";
import type { ControlStore } from "../../domain/safety-center/index.js";
import type { Workspace } from "../../domain/workspace/index.js";
import type { RevisionStore, Scope } from "../storage.js";
import { approvalCode, approvalPortsFor, displayView, type ApprovalsHostDeps } from "./approvals.js";
import { command, fail, guarded, ids, ok, type Caller, type HostCode, type HostResult, type ReleaseGates } from "./common.js";

/**
 * Jira actions host (P05, P13, P16, P17): draft → preview → confirm → execute for comments,
 * issue creation, assignee, priority, due date and transitions, plus private task → Jira
 * conversion. Writes run only through the domain executor (executeAction) as the confirming
 * user, which re-checks — right before the write — the confirmation, draft version and payload
 * hash, the single-flight claim, the approval, the latest Jira version, the user's live
 * permission and the Safety Center stop state. A lost response is reconciled by the dispatch
 * marker and never resent. While `gates.jiraWrites` is false every write is refused with
 * DISABLED before any Jira call. Models never reach this host; drafts are confirmed by users.
 */

/** Current field values for the before/after preview. Read as the user; null hides the preview values. */
export interface CurrentFieldReader {
  current(caller: Caller, issueId: string): Promise<{
    assignee: string | null; priority: string | null; dueDate: string | null; status: string | null;
  } | null>;
}

export interface JiraActionsHostDeps {
  followUp?: {requestId:string;resultVersion:number;projectId:string;current():Promise<boolean>};
  commentPilot?:Omit<import("../../domain/actions/types.js").CommentPilot,"currentProject">;
  gates: Readonly<ReleaseGates>;
  revisions: RevisionStore;
  /** asUser-only Jira client (jira-write-forge.ts in production, a fake in tests). */
  jira: JiraUserGateway;
  /** Issue/project → {projectId, issueKey}, resolved on the server. */
  resolver: ActionTargetResolver;
  controls: Pick<ControlStore, "get">;
  approvals: ApprovalsHostDeps;
  createMeta: CreateMetaReader;
  /** Owner-scoped personal workspace (workspaceFor in workspace.ts). */
  tasks: (caller: Caller) => Pick<Workspace, "getTask" | "system">;
  fields?: CurrentFieldReader;
  /** Defaults to RevisionDispatchStore over `revisions`. */
  dispatches?: (installationId: string) => DispatchStore;
  /** Per-project Jira change window (P16.3). Defaults to RevisionWriteVolume over `revisions`. */
  volume?: WriteVolumeLedger;
}

// ---- per-project Jira change window over Track A RevisionStore ----

interface VolumeRow { entries: { id: string; at: number }[] }

/**
 * WriteVolumeLedger on the project scope. One row per project keeps the dispatch IDs sent in
 * the current window; reserve() prunes, checks and appends in a single RevisionStore transition,
 * so concurrent confirmations cannot pass the limit together.
 */
export class RevisionWriteVolume implements WriteVolumeLedger {
  constructor(private readonly revisions: RevisionStore) {}

  private scope(installationId: string, projectId: string): Scope {
    if (!installationId.trim() || !projectId.trim()) throw Error("NOT_AVAILABLE");
    return { installationId, area: "project", projectId };
  }

  async reserve(input: Parameters<WriteVolumeLedger["reserve"]>[0]): Promise<boolean> {
    const scope = this.scope(input.installationId, input.projectId);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.revisions.transition<VolumeRow, boolean>(scope, "jira-write-volume", { entries: [] }, row => {
          const live = row.entries.filter(e => e.at > input.at - input.windowMs);
          // Prune against the oldest clock in play, so one skewed-ahead caller cannot erase live entries.
          const newest = row.entries.reduce((m, e) => Math.max(m, e.at), -Infinity);
          const cutoff = Math.min(input.at, newest) - input.windowMs;
          const kept = row.entries.filter(e => e.at > cutoff);
          if (live.some(e => e.id === input.dispatchId)) return { state: { entries: kept }, result: true };
          if (live.length >= input.max) return { state: { entries: kept }, result: false };
          return { state: { entries: [...kept, { id: input.dispatchId, at: input.at }] }, result: true };
        });
      } catch (error) {
        // Two first reservations raced on the insert; the transition re-reads on the next try.
        if (attempt < 3 && duplicateInsert(error)) continue;
        throw error;
      }
    }
  }

  async count(installationId: string, projectId: string, at: number, windowMs: number): Promise<number> {
    const row = await this.revisions.read<VolumeRow | null>(this.scope(installationId, projectId), "jira-write-volume");
    return (row?.value?.entries ?? []).filter(e => e.at > at - windowMs).length;
  }
}

// ---- dispatch ledger over Track A RevisionStore ----

const REJECTED = Symbol("cas-rejected");
const duplicateInsert = (error: unknown) => error instanceof Error &&
  (error.message === "UNIQUE constraint failed: docket_state.record_key" ||
    ("code" in error && (error as { code?: unknown }).code === "ER_DUP_ENTRY"));

interface Row<T> { version: number; record: T }

/**
 * DispatchStore on the installation's execution scope. Rows keep no journal (transition), so a
 * reviewed comment body is never copied into an activity history. write() is a true CAS on the
 * row's own version; byDispatchId uses a separate index row written after each record.
 */
export class RevisionDispatchStore implements DispatchStore {
  private readonly scope: Scope;
  constructor(private readonly revisions: RevisionStore, installationId: string) {
    if (!installationId.trim()) throw Error("NOT_AVAILABLE");
    this.scope = { installationId, area: "execution" };
  }

  async read(key: string) {
    const row = await this.revisions.read<Row<DispatchRecord | IdempotencyRecord> | null>(this.scope, "jira-dispatch:" + key);
    return row?.value ? structuredClone(row.value) : null;
  }

  async write(key: string, expectedVersion: number, record: DispatchRecord | IdempotencyRecord): Promise<boolean> {
    try {
      await this.revisions.transition<Row<DispatchRecord | IdempotencyRecord> | null, true>(
        this.scope, "jira-dispatch:" + key, null, current => {
          if ((current?.version ?? 0) !== expectedVersion) throw REJECTED;
          return { state: { version: expectedVersion + 1, record: structuredClone(record) }, result: true };
        });
    } catch (error) {
      if (error === REJECTED || duplicateInsert(error) || (error instanceof Error && error.message === "VERSION_CONFLICT")) return false;
      throw error;
    }
    if ("dispatchId" in record) {
      await this.revisions.transition<{ key: string } | null, void>(this.scope, "jira-dispatch-id:" + record.dispatchId, null,
        () => ({ state: { key }, result: undefined })).catch(error => { if (!duplicateInsert(error)) throw error; });
    }
    return true;
  }

  async byDispatchId(dispatchId: string): Promise<DispatchRecord | null> {
    const index = await this.revisions.read<{ key: string } | null>(this.scope, "jira-dispatch-id:" + dispatchId);
    if (!index?.value) return null;
    const row = await this.read(index.value.key);
    return row && "dispatchId" in row.record && row.record.dispatchId === dispatchId ? row.record : null;
  }
}

const pendingKey="jira-actions:pending";
function remember(deps:JiraActionsHostDeps,caller:Caller,d:StoredDraft,remove=false){
  return deps.revisions.transition<PendingAction[],void>(personal(caller),pendingKey,[],items=>({
    state:trackPending(items,d,remove),result:undefined
  }));
}

// A reloaded page starts a new draft for the same change. Hold it while an earlier identical send is unverified.
async function unverifiedTwin(deps:JiraActionsHostDeps,caller:Caller,d:StoredDraft){
  const items=(await deps.revisions.read<PendingAction[]>(personal(caller),pendingKey))?.value ?? [];
  for(const item of items){
    if(item.actionId===d.actionId || item.payloadHash!==d.payloadHash) continue;
    const sent=await dispatchOf(deps,caller,item.actionId,item.draftVersion);
    if(sent && ["unknown","sending"].includes(sent.status)) return true;
  }
  return false;
}

async function canRecover(deps:JiraActionsHostDeps,caller:Caller,d:StoredDraft){
  const client=deps.jira.asUser({installationId:caller.installationId,accountId:caller.accountId});
  const target=targetOf(d.payload);
  if (!client || !await client.readTarget(target)) return false;
  const granted = await client.hasPermission(d.payload.kind,target);
  if (granted === null) throw Error("RESULT_UNKNOWN");
  return granted;
}

// ---- owner-private draft store ----

/** A reviewed Jira change waiting for its owner's confirmation. Owner-only, personal scope. */
export interface StoredDraft {
  followUpKey?: string;
  rev: number;
  actionId: string;
  installationId: string;
  ownerAccountId: string;
  draftVersion: number;
  payload: ActionPayload;
  payloadHash: string;
  sourceVersion: string | null;
  createHash: string;
  privateReview?: true;
  /** Draft version a confirmation started for; edits are refused while it may have reached Jira. */
  inFlight: number | null;
  /** When the confirmation lock was taken; a lock with no dispatch record expires after LOCK_LEASE_MS. */
  lockedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** A confirmation that never reached the single dispatch claim cannot hold the draft longer than this. */
export const LOCK_LEASE_MS = 5 * 60_000;

const personal = (caller: Caller): Scope => ({ installationId: caller.installationId, area: "personal", ownerId: caller.accountId });
const draftResource = (actionId: string) => "jira-action:" + actionId;

export async function readDraft(revisions: RevisionStore, caller: Caller, actionId: string): Promise<StoredDraft | null> {
  const row = await revisions.read<StoredDraft | null>(personal(caller), draftResource(actionId));
  const draft = row?.value;
  return draft && draft.ownerAccountId === caller.accountId && draft.installationId === caller.installationId &&
    draft.actionId === actionId ? draft : null;
}

/** CAS on `rev`; false when another writer moved the draft first. */
async function writeDraft(revisions: RevisionStore, caller: Caller, expectedRev: number, next: StoredDraft): Promise<boolean> {
  try {
    await revisions.transition<StoredDraft | null, true>(personal(caller), draftResource(next.actionId), null, current => {
      if ((current?.rev ?? 0) !== expectedRev) throw REJECTED;
      return { state: { ...structuredClone(next), rev: expectedRev + 1 }, result: true };
    });
    return true;
  } catch (error) {
    if (error === REJECTED || duplicateInsert(error) || (error instanceof Error && error.message === "VERSION_CONFLICT")) return false;
    throw error;
  }
}

// ---- mapping ----

const ACTION_CODES: Readonly<Record<ActionErrorCode, HostCode>> = {
  INVALID_INPUT: "INVALID_INPUT",
  NOT_AVAILABLE: "NOT_AVAILABLE",
  // Missing Jira permission or a disabled policy: indistinguishable from missing.
  NOT_PERMITTED: "NOT_AVAILABLE",
  // The latest Jira source, draft version or hash no longer matches what the user reviewed.
  VERSION_CONFLICT: "STALE_DRAFT",
  CONFIRMATION_REQUIRED: "CONFIRMATION_REQUIRED",
  APPROVAL_REQUIRED: "APPROVAL_REQUIRED",
  COPY_ONLY: "DISABLED",
  STOPPED: "STOPPED",
  LIMIT_REACHED: "BUDGET_HELD",
  IN_PROGRESS: "DUPLICATE",
  WRITE_UNKNOWN: "RESULT_UNKNOWN",
  // Jira refused the write and nothing was applied; the draft is kept for a new confirmation.
  WRITE_FAILED: "WRITE_FAILED",
  USER_CONTEXT_REQUIRED: "NOT_AVAILABLE",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT"
};
export const actionCode = (code: ActionErrorCode): HostCode => ACTION_CODES[code] ?? "NOT_AVAILABLE";

const userContext = (caller: Caller): CallerContext =>
  ({ installationId: caller.installationId, accountId: caller.accountId, actor: "user" });

function sameTarget(a: TargetRef, b: TargetRef) {
  return a.type === "issue" && b.type === "issue" ? a.issueId === b.issueId
    : a.type === "project" && b.type === "project" ? a.projectId === b.projectId : false;
}

/** Before/after content shown in the preview and bound into an approval request. */
export async function changeOf(payload: ActionPayload, caller: Caller, fields?: CurrentFieldReader) {
  const now = payload.kind === "comment" || payload.kind === "create_issue" ? null
    : await fields?.current(caller, payload.issueId).catch(() => null) ?? null;
  switch (payload.kind) {
    case "comment": return { before: { comment: null }, after: { comment: payload.body } };
    case "create_issue": return { before: {}, after: { issueTypeId: payload.issueTypeId, ...payload.fields } };
    case "assignee": return { before: { assignee: now?.assignee ?? null }, after: { assignee: payload.accountId } };
    case "priority": return { before: { priority: now?.priority ?? null }, after: { priority: payload.priorityId } };
    case "due_date": return { before: { dueDate: now?.dueDate ?? null }, after: { dueDate: payload.dueDate } };
    case "transition": return { before: { status: now?.status ?? null }, after: { transition: payload.transitionId } };
  }
}

/** The user's current maxJiraWritesPerWindow for a project, from the same policy loader as decisions. */
function writeLimit(deps: JiraActionsHostDeps): WriteVolumeGate["limit"] {
  return async (installationId, projectId, accountId) => {
    const loaded = await deps.approvals.ports.policy.load(installationId, { projectId }, { kind: "user", userId: accountId });
    const max = loaded?.policy?.limits?.maxJiraWritesPerWindow;
    return typeof max === "number" && Number.isFinite(max) ? max : null;
  };
}

const volumeOf = (deps: JiraActionsHostDeps) => deps.volume ?? new RevisionWriteVolume(deps.revisions);

/** Executor ports for one target: policy, approval and safety adapters bound to the target's project scope. */
async function actionDeps(deps: JiraActionsHostDeps, caller: Caller, target: TargetRef, privateReview=false): Promise<ActionDeps | null> {
  const resolved = await deps.resolver.resolve(caller.installationId, target);
  if (!resolved) return null;
  const ports = approvalPortsFor(deps.approvals, caller, privateReview ? {kind:"personal"} : { kind: "project", projectId: resolved.projectId });
  const resolver = deps.resolver;
  const policy=createPolicyDecider({...ports,resolver});
  let pilotEpoch:string|undefined;
  return {
    ...(deps.commentPilot===undefined ? {} : {commentPilot:{
      ...deps.commentPilot,
      async currentProject(issueId:string){
        const live=await resolver.resolve(caller.installationId,{type:"issue",issueId});
        if(!live || live.projectId!==resolved.projectId) return null;
        const controls=await deps.controls.get(caller.installationId);
        const {installationId,accountId}=caller;
        const versions = [
          scopeKey({kind:"installation"}),
          scopeKey({kind:"area",area:{kind:"project",installationId,projectId:live.projectId}}),
          scopeKey({kind:"area",area:{kind:"personal",installationId,ownerAccountId:accountId}})
        ].map(key => controls.scopes[key]?.version ?? 0);
        const epoch = JSON.stringify(versions);
        if (!versions.every(Number.isSafeInteger) || controls.installationId !== installationId ||
            (pilotEpoch !== undefined && pilotEpoch !== epoch)) return null;
        pilotEpoch = epoch;
        const stopped=stopCheck(controls);
        if(stopped({kind:"project",installationId,projectId:live.projectId}) ||
          stopped({kind:"personal",installationId,ownerAccountId:accountId})) return null;
        return live.projectId;
      }
    }}),
    jira: deps.jira,
    store: deps.dispatches?.(caller.installationId) ?? new RevisionDispatchStore(deps.revisions, caller.installationId),
    policy: privateReview ? {async decide(input){
      // The personal inbox can only add a decision. It cannot satisfy a project approver.
      return await policy.decide(input)==="automatic" ? "require_approval" : "disabled";
    }} : policy,
    approvals: createApprovalVerifier({ ...ports, resolver }),
    safety: createSafetyGate({
      controls: deps.controls, resolver, volume: { ledger: volumeOf(deps), limit: writeLimit(deps), windowMs: JIRA_WRITE_WINDOW_MS }
    }),
    clock: { now: () => new Date(ports.clock.now()).toISOString() }
  };
}

/**
 * A policy that counts the window denies a full window before the volume gate reserves. Report that
 * denial as a held change, so the user knows nothing was sent and can try again after the window.
 */
async function deniedCode(deps: JiraActionsHostDeps, caller: Caller, target: TargetRef, code: ActionErrorCode): Promise<HostCode> {
  if (code === "NOT_PERMITTED" && await limitReached(deps, caller, target).catch(() => false)) return "BUDGET_HELD";
  return actionCode(code);
}

/** Whether the project's change window is already full for this user (preview only; the gate reserves). */
async function limitReached(deps: JiraActionsHostDeps, caller: Caller, target: TargetRef): Promise<boolean> {
  const resolved = await deps.resolver.resolve(caller.installationId, target);
  if (!resolved) return true;
  const max = await writeLimit(deps)(caller.installationId, resolved.projectId, caller.accountId).catch(() => null);
  if (max === null || max < 1) return true;
  const used = await volumeOf(deps).count(caller.installationId, resolved.projectId,
    deps.approvals.ports.clock.now(), JIRA_WRITE_WINDOW_MS);
  return used >= max;
}

function toActionDraft(d: StoredDraft): ActionDraft {
  return {
    actionId: d.actionId, installationId: d.installationId, ownerAccountId: d.ownerAccountId, draftVersion: d.draftVersion,
    payload: d.payload, payloadHash: d.payloadHash, sourceVersion: d.sourceVersion, proposedBy: "user"
  };
}

async function dispatchOf(deps: JiraActionsHostDeps, caller: Caller, actionId: string, draftVersion: number) {
  const store = deps.dispatches?.(caller.installationId) ?? new RevisionDispatchStore(deps.revisions, caller.installationId);
  const row = await store.read(dispatchKey(caller.installationId, actionId, draftVersion));
  return row && "dispatchId" in row.record ? row.record : null;
}

async function draftView(deps: JiraActionsHostDeps, caller: Caller, d: StoredDraft) {
  const dispatch = await dispatchOf(deps, caller, d.actionId, d.draftVersion);
  return {
    actionId: d.actionId, draftVersion: d.draftVersion, payload: d.payload, payloadHash: d.payloadHash,
    sourceVersion: d.sourceVersion, updatedAt: d.updatedAt,
    dispatch: dispatch ? {
      status: dispatch.status, ...(dispatch.resultId ? { resultId: dispatch.resultId } : {}),
      ...(dispatch.resultKey ? { resultKey: dispatch.resultKey } : {})
    } : null
  };
}

// ---- commands ----

const positive = z.number().int().positive();
const mapping = z.record(z.string(), z.unknown());
const projectId = z.string().trim().min(1).max(255);

const schema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("draft"), idempotencyKey: ids.key, actionId: ids.id.optional(), expectedVersion: positive.optional(),
    privateReview:z.literal(true).optional(),
    payload: z.record(z.string(), z.unknown())
  }),
  z.strictObject({ action: z.literal("pending") }),
  z.strictObject({ action: z.literal("get"), actionId: ids.id }),
  z.strictObject({ action: z.literal("preview"), actionId: ids.id }),
  z.strictObject({
    action: z.literal("confirm"), actionId: ids.id, draftVersion: positive, payloadHash: z.string().min(1).max(128),
    confirmed: z.boolean(), idempotencyKey: ids.key
  }),
  z.strictObject({ action: z.literal("reconcile"), actionId: ids.id, draftVersion: positive }),
  z.strictObject({
    action: z.literal("requestApproval"), actionId: ids.id, draftVersion: positive, payloadHash: z.string().min(1).max(128),
    reason: z.string().trim().min(1).max(2000), risk: z.enum(["low", "medium", "high"]).optional(), idempotencyKey: ids.key,
    taskId: ids.id.optional(),conversation:z.strictObject({roomId:ids.id,messageId:ids.id}).optional()
  }),
  z.strictObject({
    action: z.literal("convertPreview"), taskId: ids.id, projectId, issueTypeId: projectId, mapping
  }),
  z.strictObject({
    action: z.literal("convertConfirm"), taskId: ids.id, projectId, issueTypeId: projectId, mapping,
    expectedVersion: ids.version, previewHash: z.string().min(1).max(128), confirmed: z.boolean(), idempotencyKey: ids.key
  }),
  z.strictObject({
    action: z.literal("convertRequestApproval"), taskId: ids.id, projectId, issueTypeId: projectId, mapping,
    expectedVersion: ids.version, previewHash: z.string().min(1).max(128), confirmed: z.boolean(), idempotencyKey: ids.key,
    reason: z.string().trim().min(1).max(2000)
  }),
  z.strictObject({ action: z.literal("convertReconcile"), taskId: ids.id, draftVersion: ids.version })
]);
export type JiraActionCommand = z.infer<typeof schema>;

const originKey = (deps:JiraActionsHostDeps) => deps.followUp ?
  contentHash([deps.followUp.projectId,deps.followUp.requestId,deps.followUp.resultVersion]) : undefined;

export const actionIdFor = (caller: Caller, key: string) =>
  "act-" + createHash("sha256").update(JSON.stringify([caller.installationId, caller.accountId, key])).digest("hex").slice(0, 32);

export async function jiraActionsHost(deps: JiraActionsHostDeps, caller: Caller | null, payload: unknown): Promise<HostResult<unknown>> {
  return guarded(async () => {
    if (!caller) return fail("NOT_AVAILABLE");
    const c = command(schema, payload);
    if (!c) return fail("INVALID_INPUT");
    const ctx = userContext(caller);

    switch (c.action) {
      case "draft": return saveDraft(deps, caller, c);
      case "pending": {
        const items=(await deps.revisions.read<PendingAction[]>(personal(caller),pendingKey))?.value ?? [];
        const result=[];
        for(const item of items){
          const d=await readDraft(deps.revisions,caller,item.actionId);
          if(!d || d.draftVersion!==item.draftVersion || d.payloadHash!==item.payloadHash) continue;
          const sent=await dispatchOf(deps,caller,d.actionId,d.draftVersion);
          if(!sent || sent.accountId!==caller.accountId || !["unknown","sending","succeeded"].includes(sent.status)) continue;
          if(await canRecover(deps,caller,d))
            result.push({actionId:d.actionId,draftVersion:d.draftVersion,kind:d.payload.kind,updatedAt:d.updatedAt});
        }
        return ok(result);
      }
      case "get": {
        const d = await readDraft(deps.revisions, caller, c.actionId);
        if (!d) return fail("NOT_AVAILABLE");
        const client = deps.jira.asUser({installationId: caller.installationId, accountId: caller.accountId});
        if (!client || !await client.readTarget(targetOf(d.payload))) return fail("NOT_AVAILABLE");
        return ok(await draftView(deps, caller, d));
      }
      case "preview": return preview(deps, caller, c.actionId);
      case "confirm": {
        // Release gate first: nothing, not even a Jira read, happens while writes are off.
        if (deps.gates.jiraWrites !== true) return fail("DISABLED");
        const d = await readDraft(deps.revisions, caller, c.actionId);
        if (!d) return fail("NOT_AVAILABLE");
        if (c.draftVersion !== d.draftVersion || c.payloadHash !== d.payloadHash) return fail("STALE_DRAFT");
        if (c.confirmed !== true) return fail("CONFIRMATION_REQUIRED");
        if (d.followUpKey !== originKey(deps) || (deps.followUp && !await deps.followUp.current())) return fail("STALE_DRAFT");
        if (await unverifiedTwin(deps, caller, d)) return fail("DUPLICATE");
        // Lock the draft version before dispatch so an edit cannot start a second write for the same change.
        const lockedAt = new Date(deps.approvals.ports.clock.now()).toISOString();
        if ((d.inFlight !== d.draftVersion || !lockHeld(deps,d)) &&
            !await writeDraft(deps.revisions, caller, d.rev, { ...d, inFlight: d.draftVersion, lockedAt })) {
          const raced = await readDraft(deps.revisions, caller, c.actionId);
          // A concurrent confirmation of the same draft locked it first; the executor's claim decides.
          if (raced?.draftVersion !== d.draftVersion || raced.payloadHash !== d.payloadHash || raced.inFlight !== d.draftVersion) {
            return fail("STALE_DRAFT");
          }
        }
        const ports = await actionDeps(deps, caller, targetOf(d.payload),d.privateReview);
        if (!ports) return fail("NOT_AVAILABLE");
        try {
          await remember(deps,caller,d);
        } catch(error) {
          await releaseLock(deps,caller,d);
          throw error;
        }
        const result = await executeAction({
          caller: ctx, draft: toActionDraft(d),
          confirmation: { confirmed: true, payloadHash: c.payloadHash, draftVersion: c.draftVersion, idempotencyKey: c.idempotencyKey }
        }, { ...ports, async draftCurrent() {
          const latest = await readDraft(deps.revisions, caller, d.actionId);
          if (deps.followUp && !await deps.followUp.current()) return false;
          return latest?.draftVersion === d.draftVersion && latest.inFlight === d.draftVersion &&
            latest.payloadHash === d.payloadHash && lockHeld(deps,latest) &&
            latest.lockedAt === (d.inFlight === d.draftVersion && lockHeld(deps,d) ? d.lockedAt : lockedAt);
        } });
        if (!result.ok) await releaseLock(deps, caller, d);
        const sent=await dispatchOf(deps,caller,d.actionId,d.draftVersion);
        if(!sent || !["unknown","sending"].includes(sent.status)) await remember(deps,caller,d,true);
        return result.ok ? ok(result.data) : fail(await deniedCode(deps, caller, targetOf(d.payload), result.code));
      }
      case "reconcile": {
        const d = await readDraft(deps.revisions, caller, c.actionId);
        if (!d) return fail("NOT_AVAILABLE");
        if (c.draftVersion !== d.draftVersion) return fail("STALE_DRAFT");
        const ports = await actionDeps(deps, caller, targetOf(d.payload),d.privateReview);
        if (!ports) return fail("NOT_AVAILABLE");
        const dispatch = await dispatchOf(deps,caller,d.actionId,d.draftVersion);
        if (!dispatch || dispatch.accountId !== caller.accountId || !await canRecover(deps,caller,d)) return fail("NOT_AVAILABLE");
        const result = await reconcileAction({ caller: ctx, actionId: c.actionId, draftVersion: c.draftVersion }, ports);
        if(result.ok) await remember(deps,caller,d,true);
        return result.ok ? ok(result.data) : fail(actionCode(result.code));
      }
      case "requestApproval": {
        const d = await readDraft(deps.revisions, caller, c.actionId);
        if (!d) return fail("NOT_AVAILABLE");
        if (c.draftVersion !== d.draftVersion || c.payloadHash !== d.payloadHash) return fail("STALE_DRAFT");
        const resolved = await deps.resolver.resolve(caller.installationId, targetOf(d.payload));
        if (!resolved) return fail("NOT_AVAILABLE");
        const evidence:{sourceId:string;revision:string}[]=[];
        if(c.conversation){
          const ref=await deps.approvals.captureConversation?.(resolved.projectId,c.conversation.roomId,c.conversation.messageId);
          if(!ref) return fail("NOT_AVAILABLE");
          evidence.push(ref);
        }
        if (c.taskId) {
          const task = await deps.tasks(caller).getTask({ installationId: caller.installationId, accountId: caller.accountId },
            { requestId: "jira-action-approval-link", taskId: c.taskId });
          if (!task.ok || task.data.ownerId !== caller.accountId) return fail("NOT_AVAILABLE");
          evidence.push({sourceId:"task:"+c.taskId,revision:String(task.data.version)});
        }
        const { before, after } = await changeOf(d.payload, caller, deps.fields);
        if(d.privateReview && (c.taskId || c.conversation || !resolved.issueKey)) return fail("INVALID_INPUT");
        const ports = approvalPortsFor(deps.approvals, caller, d.privateReview ? {kind:"personal"} : { kind: "project", projectId: resolved.projectId });
        if(d.privateReview && await createPolicyDecider({...ports,resolver:deps.resolver}).decide({
          installationId:caller.installationId,accountId:caller.accountId,kind:d.payload.kind,
          target:targetOf(d.payload),actionId:d.actionId
        })!=="automatic") return fail("NOT_AVAILABLE");
        // Never attach today's issue version to yesterday's reviewed text.
        let stale = false;
        const api = approvalHandlers({ ...ports, targets: {
          async currentVersion(target) {
            const version = await ports.targets.currentVersion(target);
            stale = version !== null && d.sourceVersion !== null && version !== d.sourceVersion;
            return stale ? null : version;
          }
        }});
        const created = await api.create({ installationId: caller.installationId, accountId: caller.accountId }, {
          action: policyActionKind(d.payload.kind, d.actionId),
          target: resolved.issueKey ? { projectId: resolved.projectId, issueKey: resolved.issueKey } : { projectId: resolved.projectId },
          before, after: actionApprovalAfter(d, after), reason: c.reason, visibility: d.privateReview?"private":"project", risk: c.risk ?? "medium",
          idempotencyKey: d.privateReview ? "review-"+d.actionId+"-"+d.draftVersion : c.idempotencyKey, ...(evidence.length ? {
            evidence,links:{...(c.taskId?{taskId:c.taskId}:{}),
              ...(c.conversation?{conversationId:c.conversation.roomId}:{})}
          } : {})
        });
        if (stale) return fail("STALE_DRAFT");
        if (created.ok) return ok({ required: true, approval: displayView(created.value) });
        // The policy needs no one but the user: confirming the latest draft is enough.
        if (created.code === "APPROVAL_NOT_REQUIRED") return ok({ required: false, approval: null });
        return fail(approvalCode(created.code));
      }
      case "convertPreview":
      case "convertConfirm":
      case "convertRequestApproval":
      case "convertReconcile":
        return conversion(deps, caller, c);
    }
  });
}

function lockHeld(deps: JiraActionsHostDeps, d: StoredDraft): boolean {
  const at = d.lockedAt ? Date.parse(d.lockedAt) : NaN;
  // Locks from before lockedAt existed have no lease and stay held (fail closed).
  return !Number.isFinite(at) || deps.approvals.ports.clock.now() - at < LOCK_LEASE_MS;
}

/** After a confirmation failed before the dispatch claim, let the owner edit again. */
async function releaseLock(deps: JiraActionsHostDeps, caller: Caller, d: StoredDraft): Promise<void> {
  if (await dispatchOf(deps, caller, d.actionId, d.draftVersion)) return;
  const latest = await readDraft(deps.revisions, caller, d.actionId);
  if (!latest || latest.inFlight !== d.draftVersion || latest.draftVersion !== d.draftVersion) return;
  const { lockedAt: _lockedAt, ...rest } = latest;
  await writeDraft(deps.revisions, caller, latest.rev, { ...rest, inFlight: null });
}

async function saveDraft(deps: JiraActionsHostDeps, caller: Caller,
  c: Extract<JiraActionCommand, { action: "draft" }>): Promise<HostResult<unknown>> {
  const checked = checkPayload(c.payload);
  if (!checked.ok) return fail(checked.code === "NOT_PERMITTED" ? "DISABLED" : "INVALID_INPUT");
  const payload = checked.payload;
  if(c.privateReview && (deps.followUp || deps.commentPilot || payload.kind==="create_issue" || c.actionId)) return fail("INVALID_INPUT");
  const target = targetOf(payload);
  const payloadHash = contentHash(payload);

  const existing = c.actionId ? await readDraft(deps.revisions, caller, c.actionId) : null;
  const actionId = c.actionId ?? actionIdFor(caller, c.idempotencyKey);
  if (c.actionId) {
    if (!existing || existing.followUpKey !== originKey(deps)) return fail("NOT_AVAILABLE");
    if (c.expectedVersion !== existing.draftVersion) return fail("VERSION_CONFLICT");
    // An action belongs to one target and kind; another change is another action.
    if (existing.payload.kind !== payload.kind || !sameTarget(targetOf(existing.payload), target)) return fail("INVALID_INPUT");
    if (existing.inFlight !== null) {
      const sent = await dispatchOf(deps, caller, existing.actionId, existing.inFlight);
      if (sent?.status === "succeeded") return fail("DUPLICATE");
      if (sent && sent.status !== "failed" && sent.status !== "blocked") return fail("RESULT_UNKNOWN");
      // A confirmation is between its lock and the dispatch claim: the executor still holds the
      // locked version, so an edit now could send the old text and later the new one.
      if (!sent && lockHeld(deps, existing)) return fail("VERSION_CONFLICT");
    }
  } else {
    if (c.expectedVersion !== undefined) return fail("INVALID_INPUT");
    const replay = await readDraft(deps.revisions, caller, actionId);
    // Template changes can alter a server-generated follow-up for the same result.
    // Reuse the action and its version checks, never create a second dispatch path.
    if (replay && deps.followUp && replay.followUpKey === originKey(deps)) {
      if (replay.payloadHash === payloadHash) return ok(await draftView(deps, caller, replay));
      if (replay.inFlight !== null || await dispatchOf(deps, caller, actionId, replay.draftVersion))
        return fail("IDEMPOTENCY_CONFLICT");
      return saveDraft(deps, caller, {...c, actionId, expectedVersion: replay.draftVersion});
    }
    if (replay) return replay.privateReview===c.privateReview && replay.followUpKey === originKey(deps) && replay.createHash === payloadHash ? ok(await draftView(deps, caller, replay)) : fail("IDEMPOTENCY_CONFLICT");
  }

  // The draft is written against the latest Jira source the user can see right now.
  const client = deps.jira.asUser({ installationId: caller.installationId, accountId: caller.accountId });
  if (!client) return fail("NOT_AVAILABLE");
  const latest = await client.readTarget(target);
  if (!latest) return fail("NOT_AVAILABLE");
  if (payload.kind === "create_issue") {
    if (!latest.issueTypes?.includes(payload.issueTypeId)) return fail("INVALID_INPUT");
    // Only fields Jira offers this user on the create screen for this project and type.
    const meta = await deps.createMeta.fields(userContext(caller), payload.projectId, payload.issueTypeId);
    const offered = new Set((meta ?? []).map(f => f.id));
    if (!meta || Object.keys(payload.fields).some(id => !offered.has(id))) return fail("INVALID_INPUT");
  }
  if (payload.kind === "transition" && !latest.transitions?.includes(payload.transitionId)) return fail("INVALID_INPUT");
  const sourceVersion = payload.kind === "create_issue" ? null : latest.version;
  const now = new Date(deps.approvals.ports.clock.now()).toISOString();

  if (existing) {
    if (existing.payloadHash === payloadHash && existing.sourceVersion === sourceVersion) {
      return ok(await draftView(deps, caller, existing));
    }
    const next: StoredDraft = {
      ...existing, draftVersion: existing.draftVersion + 1, payload, payloadHash, sourceVersion, inFlight: null, updatedAt: now
    };
    if (!await writeDraft(deps.revisions, caller, existing.rev, next)) return fail("VERSION_CONFLICT");
    return ok(await draftView(deps, caller, { ...next, rev: existing.rev + 1 }));
  }
  const created: StoredDraft = {
    ...(c.privateReview?{privateReview:true}:{}),
    ...(deps.followUp ? {followUpKey:originKey(deps)!} : {}),
    rev: 0, actionId, installationId: caller.installationId, ownerAccountId: caller.accountId, draftVersion: 1, payload,
    payloadHash, sourceVersion, createHash: payloadHash, inFlight: null, createdAt: now, updatedAt: now
  };
  if (!await writeDraft(deps.revisions, caller, 0, created)) {
    const raced = await readDraft(deps.revisions, caller, actionId);
    return raced?.createHash === payloadHash && raced.privateReview===c.privateReview ? ok(await draftView(deps, caller, raced)) : fail("IDEMPOTENCY_CONFLICT");
  }
  return ok(await draftView(deps, caller, { ...created, rev: 1 }));
}

async function preview(deps: JiraActionsHostDeps, caller: Caller, actionId: string): Promise<HostResult<unknown>> {
  const d = await readDraft(deps.revisions, caller, actionId);
  if (!d) return fail("NOT_AVAILABLE");
  const target = targetOf(d.payload);
  const client = deps.jira.asUser({ installationId: caller.installationId, accountId: caller.accountId });
  if (!client) return fail("NOT_AVAILABLE");
  const latest = await client.readTarget(target);
  if (!latest) return fail("NOT_AVAILABLE");
  const p = d.payload;
  const stale = p.kind === "create_issue" ? !latest.issueTypes?.includes(p.issueTypeId)
    : latest.version !== d.sourceVersion || (p.kind === "transition" && !latest.transitions?.includes(p.transitionId));
  const permitted = await client.hasPermission(p.kind, target) === true;
  const ports = await actionDeps(deps, caller, target,d.privateReview);
  if (!ports) return fail("NOT_AVAILABLE");
  const mode = await ports.policy.decide({
    installationId: caller.installationId, accountId: caller.accountId, kind: p.kind, target, actionId
  });
  const { before, after } = await changeOf(p, caller, deps.fields);
  const writesEnabled = deps.gates.jiraWrites === true;
  const full = await limitReached(deps, caller, target);
  return ok({
    draft: await draftView(deps, caller, d), before, after, stale, permitted, mode, writesEnabled,
    approvalRequired: mode === "require_approval", limitReached: full,
    canConfirm: writesEnabled && !stale && permitted && !full && (mode === "automatic" || mode === "require_approval")
  });
}

async function conversion(deps: JiraActionsHostDeps, caller: Caller,
  c: Extract<JiraActionCommand, { action: "convertPreview" | "convertConfirm" | "convertRequestApproval" | "convertReconcile" }>): Promise<HostResult<unknown>> {
  const ctx = userContext(caller);
  const ws = deps.tasks(caller);
  const base = async (projectId: string): Promise<ConversionDeps | null> => {
    const ports = await actionDeps(deps, caller, { type: "project", projectId });
    return ports && { ...ports, tasks: createPrivateTaskReader(ws), linker: createPrivateTaskLinker(ws), createMeta: deps.createMeta };
  };

  if (c.action === "convertReconcile") {
    const task = await createPrivateTaskReader(ws).read(caller.installationId, caller.accountId, c.taskId);
    if (!task) return fail("NOT_AVAILABLE");
    // The project of an earlier attempt is in its dispatch record; without one nothing was sent.
    const sent = await dispatchOf(deps, caller, conversionActionId(c.taskId), c.draftVersion);
    if (!task.jiraLink && !sent) return fail("NOT_AVAILABLE");
    const projectId = sent?.target.type === "project" ? sent.target.projectId : null;
    const cdeps = projectId ? await base(projectId) : null;
    if (!cdeps && !task.jiraLink) return fail("NOT_AVAILABLE");
    const result = await reconcileConversion({ caller: ctx, taskId: c.taskId, draftVersion: c.draftVersion },
      cdeps ?? { tasks: createPrivateTaskReader(ws) } as ConversionDeps);
    return result.ok ? ok(result.data) : fail(actionCode(result.code));
  }

  const parsed = parseMapping(c.mapping);
  if (!parsed) return fail("INVALID_INPUT");
  const request = { caller: ctx, taskId: c.taskId, projectId: c.projectId, issueTypeId: c.issueTypeId, mapping: parsed };
  if (c.action === "convertPreview") {
    const cdeps = await base(c.projectId);
    if (!cdeps) return fail("NOT_AVAILABLE");
    const result = await previewConversion(request, cdeps);
    return result.ok ? ok({ ...result.data, writesEnabled: deps.gates.jiraWrites === true }) : fail(actionCode(result.code));
  }
  if (deps.gates.jiraWrites !== true) return fail("DISABLED");
  const cdeps = await base(c.projectId);
  if (!cdeps) return fail("NOT_AVAILABLE");
  if (c.action === "convertRequestApproval") {
    if (!c.confirmed) return fail("CONFIRMATION_REQUIRED");
    const checked = await previewConversion(request, cdeps);
    if (!checked.ok) return fail(actionCode(checked.code));
    const preview = checked.data;
    if (preview.taskVersion !== c.expectedVersion || preview.previewHash !== c.previewHash) return fail("STALE_DRAFT");
    if (!preview.ready) return fail("INVALID_INPUT");
    const payload = { kind: "create_issue" as const, projectId: c.projectId, issueTypeId: c.issueTypeId, fields: preview.fields };
    const binding = { actionId: conversionActionId(c.taskId), draftVersion: preview.taskVersion, payloadHash: contentHash(payload) };
    const ports = approvalPortsFor(deps.approvals, caller, { kind: "project", projectId: c.projectId });
    const created = await approvalHandlers(ports).create({ installationId: caller.installationId, accountId: caller.accountId }, {
      action: "convert_private_task", target: { projectId: c.projectId }, before: {},
      after: actionApprovalAfter(binding, { ...preview.fields, issueTypeId: c.issueTypeId }),
      visibility: "project", risk: "medium", reason: c.reason, idempotencyKey: c.idempotencyKey
    });
    if (created.ok) return ok({ required: true, approval: displayView(created.value) });
    if (created.code === "APPROVAL_NOT_REQUIRED") return ok({ required: false, approval: null });
    return fail(approvalCode(created.code));
  }
  const result = await confirmConversion({
    ...request, expectedVersion: c.expectedVersion, previewHash: c.previewHash, confirmed: c.confirmed, idempotencyKey: c.idempotencyKey
  }, cdeps);
  return result.ok ? ok(result.data)
    : fail(await deniedCode(deps, caller, { type: "project", projectId: c.projectId }, result.code));
}
