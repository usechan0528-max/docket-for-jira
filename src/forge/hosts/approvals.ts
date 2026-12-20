import type { ApprovalReportEvent, ReportSubmission } from "../studio-report-contract.js";
import {stopCheck} from "../../domain/safety-center/controls.js";
import type {Ledger} from "../../domain/runs.js";
import { z } from "zod";
import { approvalHandlers, type ApprovalPorts, type ApprovalView, type HandlerResult } from "../../domain/approvals/index.js";
import { ACTION_BINDING_FIELD } from "../../domain/integration/index.js";
import { ApprovalStore, type ApprovalAccess } from "../approval-store.js";
import type { RevisionStore } from "../storage.js";
import { command, fail, guarded, ids, ok, type Caller, type HostCode, type HostResult } from "./common.js";

/**
 * Approval Inbox host (P04, P05, P16). List and detail with a before/after diff; approve,
 * reject, request changes, revise, cancel and bulk approve. Every decision goes through the
 * approval domain, which re-checks caller access, expiry, turn, approver eligibility, the
 * live Jira target version, the change hash, the executor's Jira permission and the current
 * policy at decision time. Records live in Track A's ApprovalStore, one CAS row per scope.
 */
export type ApprovalScopeRef = { kind: "project"; projectId: string } | { kind: "personal" };
type StoreScope = { installationId: string } & ({ area: "project"; projectId: string } | { area: "personal"; ownerId: string });

export type ApprovalReportSink = {
  submit(event: ApprovalReportEvent): Promise<ReportSubmission>;
};

export interface ApprovalsHostDeps {
  reportSink?:ApprovalReportSink;
  revisions: RevisionStore;
  teamMessage?(roomId:string,messageId:string):Promise<{text:string;evidence:{sourceId:string;revision:string}}|null>;
  captureConversation?(projectId:string,roomId:string,messageId:string):Promise<{sourceId:string;revision:string}|null>;
  /** Approval ports without the store: clock, ids, live Jira permissions, target versions and policy. */
  ports: Omit<ApprovalPorts, "store">;
  /** Server-side grant callback for this caller and scope (Track A ApprovalAccess). Never from the client. */
  access: (caller: Caller, scope: StoreScope) => ApprovalAccess;
}

export function storeScope(caller: Caller, ref: ApprovalScopeRef): StoreScope {
  return ref.kind === "personal"
    ? { installationId: caller.installationId, area: "personal", ownerId: caller.accountId }
    : { installationId: caller.installationId, area: "project", projectId: ref.projectId };
}

/** Approval ports bound to one scope's ApprovalStore for this caller. */
export function approvalPortsFor(deps: ApprovalsHostDeps, caller: Caller, ref: ApprovalScopeRef): ApprovalPorts {
  const scope = storeScope(caller, ref);
  const store=new ApprovalStore(deps.revisions,scope,deps.access(caller,scope));
  const sink=deps.reportSink;
  if(!sink || scope.area!=="project") return {...deps.ports,store};
  const {installationId,projectId}=scope;
  const {accountId}=caller;
  return {...deps.ports,store:{
    read:store.read.bind(store),list:store.list.bind(store),
    async write(record,expectedVersion){
      if(!await store.write(record,expectedVersion)) return false;
      // A delivery failure must not turn an already committed approval into a failed decision.
      try {
        const kind=record.history.at(-1)?.kind;
        const needed=record.status==="pending" && (kind==="created" || kind==="revised");
        if(!needed && !(kind==="cancelled" && record.status==="cancelled")) return true;
        const row=await store.read(installationId,record.id);
        if(!row || row.version!==record.version || row.requesterId!==accountId ||
          row.initiatedBy!=="user" || row.executor.kind!=="user" || row.executor.userId!==accountId ||
          row.visibility!=="project" || row.links.taskId || row.links.conversationId || row.evidence.length ||
          row.target.projectId!==projectId || !row.target.issueKey || row.claim ||
          (needed && row.expiresAt<=deps.ports.clock.now())) return true;
        if(await deps.ports.permissions.canViewTarget(accountId,row.target)!=="granted" ||
          await deps.ports.targets.currentVersion(row.target)!==row.target.sourceVersion) return true;
        const ledger=(await deps.revisions.read<Ledger>({area:"execution",installationId},"ledger"))?.value;
        const stopped=ledger?.controls && stopCheck(ledger.controls);
        if(ledger?.safety.stopped || stopped?.({kind:"project",installationId,projectId}) ||
          stopped?.({kind:"personal",installationId,ownerAccountId:accountId})) return true;
        await sink.submit({installationId,owner:{installationId,accountId},
          type:needed?"approval_needed":"approval_withdrawn",approvalId:row.id,version:row.version,
          issueKeys:[row.target.issueKey],stopEpoch:ledger?.safety.stopEpoch??0,
          summary:needed?"An approval request was submitted. Check the inbox for its current status.":
            "An approval request was withdrawn."});
      } catch { /* Optional reporting is separate from the approval commit. */ }
      return true;
    }
  }};
}

const CODES: Readonly<Record<string, HostCode>> = {
  INVALID_INPUT: "INVALID_INPUT",
  NOT_AVAILABLE: "NOT_AVAILABLE",
  VERSION_CONFLICT: "VERSION_CONFLICT",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  // The Jira target changed: the request is superseded and must be drafted again.
  TARGET_CHANGED: "STALE_DRAFT",
  INTEGRITY_ERROR: "STALE_DRAFT",
  // State moved on (expired, already decided, not this approver's turn): refresh.
  APPROVAL_EXPIRED: "VERSION_CONFLICT",
  INVALID_STATE: "VERSION_CONFLICT",
  ALREADY_DECIDED: "VERSION_CONFLICT",
  NOT_YOUR_TURN: "VERSION_CONFLICT",
  BULK_NOT_ALLOWED: "INVALID_INPUT",
  APPROVAL_NOT_REQUIRED: "INVALID_INPUT",
  // Not an approver, not eligible any more, AI caller or policy denial: indistinguishable from missing.
  NOT_AUTHORIZED: "NOT_AVAILABLE",
  APPROVER_NOT_ELIGIBLE: "NOT_AVAILABLE",
  AI_CANNOT_APPROVE: "NOT_AVAILABLE"
};

/** Domain approval failure codes to host codes. Policy denials and unknown codes become DISABLED / NOT_AVAILABLE. */
export function approvalCode(code: string): HostCode {
  return CODES[code] ?? (/^(ACTION_FORBIDDEN|USER_ONLY|JIRA_PERMISSION_DENIED|LIMIT_EXCEEDED|LEADER_SCOPE|POLICY_DENIED)$/.test(code)
    ? "DISABLED" : "NOT_AVAILABLE");
}

/** Display form: the action binding is an internal hash input, not a user-facing field. */
export function displayView(view: ApprovalView): ApprovalView {
  const binding=view.visibility==="private" && view.action!=="save_memory" ?
    view.diff.find(d=>d.field===ACTION_BINDING_FIELD)?.after : undefined;
  return { ...view,...(binding?{privateDraft:binding}:{}), diff: view.diff.filter(d => d.field !== ACTION_BINDING_FIELD) };
}

function fromApproval<T>(result: HandlerResult<T>, map: (value: T) => unknown = v => v): HostResult<unknown> {
  return result.ok ? ok(map(result.value)) : fail(approvalCode(result.code));
}

const scopeRef = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("project"), projectId: z.string().regex(/^[1-9]\d{0,254}$/) }),
  z.strictObject({ kind: z.literal("personal") })
]);
const positive = z.number().int().positive();
const text = z.string().trim().min(1).max(2000);

export const teamMemoryRequest=z.strictObject({
  action:z.literal("requestTeamMemory"),roomId:ids.id,messageId:ids.id,idempotencyKey:ids.key,confirmed:z.literal(true)
});
export type TeamMemoryRequest=z.infer<typeof teamMemoryRequest>;

const schema = z.discriminatedUnion("action", [
  teamMemoryRequest,
  z.strictObject({
    action: z.literal("list"), offset:z.number().int().nonnegative().optional(), limit:positive.max(100).optional(), scopes: z.array(scopeRef).max(50).optional(),
    filter: z.enum(["awaiting_me", "requested_by_me", "all"]).optional(), taskId: ids.id.optional(), conversationId: ids.id.optional()
  }),
  z.strictObject({ action: z.literal("get"), scope: scopeRef.optional(), requestId: ids.id }),
  z.strictObject({
    action: z.literal("decide"), scope: scopeRef.optional(), requestId: ids.id,
    decision: z.enum(["approve", "reject", "request_changes"]), expectedVersion: positive, idempotencyKey: ids.key,
    comment: text.optional()
  }),
  z.strictObject({
    action: z.literal("revise"), scope: scopeRef.optional(), requestId: ids.id, expectedVersion: positive,
    idempotencyKey: ids.key, after: z.record(z.string(), z.unknown()), reason: text.optional()
  }),
  z.strictObject({
    action: z.literal("cancel"), scope: scopeRef.optional(), requestId: ids.id, expectedVersion: positive,
    idempotencyKey: ids.key, reason: text.optional()
  }),
  z.strictObject({
    action: z.literal("bulkApprove"), scope: scopeRef.optional(), idempotencyKey: ids.key,
    items: z.array(z.strictObject({ requestId: ids.id, expectedVersion: positive })).min(1).max(20)
  })
]);

/** The module's project when present; otherwise the scope the client names (access is re-checked by the store). */
function resolveScope(caller: Caller, ref: ApprovalScopeRef | undefined): ApprovalScopeRef | null {
  if (caller.projectId) {
    if (ref && (ref.kind !== "project" || ref.projectId !== caller.projectId)) return null;
    return { kind: "project", projectId: caller.projectId };
  }
  return ref ?? null;
}

export async function approvalsHost(deps: ApprovalsHostDeps, caller: Caller | null, payload: unknown): Promise<HostResult<unknown>> {
  return guarded(async () => {
    if (!caller) return fail("NOT_AVAILABLE");
    const c = command(schema, payload);
    if (!c) return fail("INVALID_INPUT");
    // Only the real user decides. The domain caller never carries an agent identity from here.
    const who = { installationId: caller.installationId, accountId: caller.accountId };

    if(c.action==="requestTeamMemory"){
      const {projectId}=caller;
      if(!projectId || caller.moduleKey!=="docket-project") return fail();
      const source=await deps.teamMessage?.(c.roomId,c.messageId);
      if(!source || source.evidence.sourceId!=="message:"+c.messageId || !source.text.trim() ||
        source.text.length>2000) return fail();
      const api=approvalHandlers(approvalPortsFor(deps,caller,{kind:"project",projectId}));
      return fromApproval(await api.create(who,{
        action:"save_memory",visibility:"team",risk:"medium",target:{projectId},
        before:{},after:{memory:source.text},reason:"Review this shared message for team memory.",
        evidence:[source.evidence],links:{conversationId:c.roomId},idempotencyKey:c.idempotencyKey
      }),displayView);
    }
    if (c.action === "list") {
      const scopes: ApprovalScopeRef[] = caller.projectId
        ? [{ kind: "project", projectId: caller.projectId }]
        : c.scopes?.length ? c.scopes : [{ kind: "personal" }];
      const seen = new Set<string>();
      const items: ApprovalView[] = [];
      for (const ref of scopes) {
        const tag = ref.kind === "project" ? `p:${ref.projectId}` : "personal";
        if (seen.has(tag)) continue;
        seen.add(tag);
        const api = approvalHandlers(approvalPortsFor(deps, caller, ref));
        const listed = await api.list(who, {
          ...(c.filter ? { filter: c.filter } : {}), ...(c.taskId ? { taskId: c.taskId } : {}),
          ...(c.conversationId ? { conversationId: c.conversationId } : {})
        });
        if (!listed.ok) return fail(approvalCode(listed.code));
        items.push(...listed.value.items.map(displayView));
      }
      items.sort((a, b) => a.expiresAt - b.expiresAt || (a.id < b.id ? -1 : 1));
      // The total is recomputed from the items the caller can see right now.
      const offset=c.offset??0;
      return ok({ items:items.slice(offset,c.limit===undefined?undefined:offset+c.limit), total: items.length });
    }

    const ref = resolveScope(caller, c.scope);
    if (!ref) return fail(c.scope ? "NOT_AVAILABLE" : "INVALID_INPUT");
    const api = approvalHandlers(approvalPortsFor(deps, caller, ref));
    switch (c.action) {
      case "get": {
        const result = await api.get(who, { requestId: c.requestId });
        if (!result.ok) return fail(approvalCode(result.code));
        const view = displayView(result.value);
        const { projectId, issueKey, sourceVersion } = view.target;
        const current = await deps.ports.targets.currentVersion({ projectId, ...(issueKey ? { issueKey } : {}) });
        if (current === null) return fail("NOT_AVAILABLE");
        const targetChanged = current !== sourceVersion;
        return ok({ ...view, targetChanged, canDecide: !targetChanged && view.canDecide,
          canCancel: view.requesterId===caller.accountId && !view.claimed &&
            ["pending","changes_requested","approved"].includes(view.status) });
      }
      case "decide":
        return fromApproval(await api.decide(who, {
          requestId: c.requestId, decision: c.decision, expectedVersion: c.expectedVersion, idempotencyKey: c.idempotencyKey,
          ...(c.comment ? { comment: c.comment } : {})
        }), displayView);
      case "revise": {
        // A request bound to a Jira action draft shows content built on the server from that draft.
        // Revising it here could show approvers text that differs from what would be sent, so
        // the requester edits the draft instead (new draft version, new approval request).
        if (Object.hasOwn(c.after, ACTION_BINDING_FIELD)) return fail("INVALID_INPUT");
        const current = await api.get(who, { requestId: c.requestId });
        if (!current.ok) return fail(approvalCode(current.code));
        if (current.value.diff.some(d => d.field === ACTION_BINDING_FIELD)) return fail("INVALID_INPUT");
        return fromApproval(await api.revise(who, {
          requestId: c.requestId, expectedVersion: c.expectedVersion, idempotencyKey: c.idempotencyKey, after: c.after,
          ...(c.reason ? { reason: c.reason } : {})
        }), displayView);
      }
      case "cancel":
        return fromApproval(await api.cancel(who, {
          requestId: c.requestId, expectedVersion: c.expectedVersion, idempotencyKey: c.idempotencyKey,
          ...(c.reason ? { reason: c.reason } : {})
        }), displayView);
      case "bulkApprove":
        return fromApproval(await api.bulkApprove(who, { items: c.items, idempotencyKey: c.idempotencyKey }));
    }
  });
}
