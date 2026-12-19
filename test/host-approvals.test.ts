import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { approvalHandlers } from "../src/domain/approvals";
import { approvalCode, approvalPortsFor, approvalsHost, type ApprovalsHostDeps } from "../src/forge/hosts/approvals";
import type { Caller } from "../src/forge/hosts/common";
import { RevisionStore, schema } from "../src/forge/storage";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { layer, LIMITS } from "./fixtures/policy-scenario.mjs";

const INSTALL = "inst-1";
const USER = "acct-user";
const LEAD = "acct-lead";
const OTHER = "acct-other";
const PROJECT = "10001";
const scope = { kind: "project", projectId: PROJECT } as const;
const who = (accountId = USER, extra: Partial<Caller> = {}): Caller =>
  ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "docket-approvals", ...extra });

let seq = 0;
const key = () => `idem-key-${++seq}`;

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let ids = 0;
  let targetVersion = "1";
  const revoked = new Set<string>();
  const layers = [layer("pay", "project", {}, { approvals: {
    post_comment: { id: "lead", mode: "single", approvers: [LEAD] },
    change_label: { id: "lead", mode: "single", approvers: [LEAD] }
  } })];
  const deps: ApprovalsHostDeps = {
    revisions,
    access: caller => ({ accountId: caller.accountId, current: () => !revoked.has(caller.accountId) }),
    ports: {
      clock: { now: () => Date.UTC(2026, 11, 17) }, ids: { next: () => `apr-${++ids}` },
      targets: { currentVersion: async () => targetVersion },
      permissions: { canViewTarget: async () => "granted", jiraPermission: async () => "granted", isEligibleApprover: async () => true },
      policy: { load: async () => ({ policy: { layers, rules: [], limits: LIMITS },
        usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} } }) }
    } as ApprovalsHostDeps["ports"]
  };
  const create = async (action = "post_comment", risk = "medium") => {
    const api = approvalHandlers(approvalPortsFor(deps, who(), scope));
    const created = await api.create({ installationId: INSTALL, accountId: USER }, {
      action, target: { projectId: PROJECT, issueKey: "PAY-1" }, before: { comment: null }, after: { comment: "Please confirm." },
      reason: "Clarify", visibility: "project", risk, idempotencyKey: key()
    });
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    return (created as { value: { id: string; version: number } }).value;
  };
  return {
    deps, create, host: (payload: unknown, caller = who()) => approvalsHost(deps, caller, payload),
    touch: () => { targetVersion = String(Number(targetVersion) + 1); }, revoke: (id: string) => revoked.add(id)
  };
}

test("the inbox lists and counts only what each caller can see now, with a readable diff", async () => {
  const env = setup();
  await env.create();
  const lead = await env.host({ action: "list", scopes: [scope], filter: "awaiting_me" }, who(LEAD));
  expect(lead).toMatchObject({ ok: true, data: { total: 1 } });
  expect((lead as { data: { items: { diff: unknown }[] } }).data.items[0]!.diff)
    .toEqual([{ field: "comment", before: null, after: "Please confirm." }]);
  expect(await env.host({ action: "list", scopes: [scope] }, who(OTHER))).toMatchObject({ ok: true, data: { total: 0 } });
  env.revoke(LEAD);
  expect(await env.host({ action: "list", scopes: [scope] }, who(LEAD))).toMatchObject({ ok: true, data: { total: 0, items: [] } });
});

test("detail is unavailable to non-participants and outside the module project", async () => {
  const env = setup();
  const a = await env.create();
  expect(await env.host({ action: "get", scope, requestId: a.id }, who(OTHER))).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.host({ action: "get", scope, requestId: a.id }, who(LEAD, { projectId: "10002" })))
    .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.host({ action: "get", requestId: a.id }, who(LEAD, { projectId: PROJECT }))).toMatchObject({ ok: true });
  expect(await env.host({ action: "get", requestId: a.id }, who(LEAD))).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  expect(await approvalsHost(env.deps, null, { action: "get", scope, requestId: a.id })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
});

test("approve, reject, request changes, revise and cancel re-check version and target at decision time", async () => {
  const env = setup();
  const a = await env.create();
  expect(await env.host({ action: "decide", scope, requestId: a.id, decision: "approve", expectedVersion: a.version + 1,
    idempotencyKey: key() }, who(LEAD))).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  expect(await env.host({ action: "decide", scope, requestId: a.id, decision: "approve", expectedVersion: a.version,
    idempotencyKey: key(), approverId: OTHER }, who(LEAD))).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  const changes = await env.host({ action: "decide", scope, requestId: a.id, decision: "request_changes",
    expectedVersion: a.version, idempotencyKey: key(), comment: "Shorter please" }, who(LEAD));
  expect(changes).toMatchObject({ ok: true, data: { status: "changes_requested" } });
  const revised = await env.host({ action: "revise", scope, requestId: a.id, expectedVersion: a.version + 1,
    idempotencyKey: key(), after: { comment: "Confirm?" } });
  expect(revised).toMatchObject({ ok: true, data: { status: "pending", revision: 2 } });
  const cancelled = await env.host({ action: "cancel", scope, requestId: a.id, expectedVersion: a.version + 2, idempotencyKey: key() });
  expect(cancelled).toMatchObject({ ok: true, data: { status: "cancelled" } });

  const b = await env.create();
  expect(await env.host({ action: "decide", scope, requestId: b.id, decision: "reject", expectedVersion: b.version,
    idempotencyKey: key() }, who(LEAD))).toMatchObject({ ok: true, data: { status: "rejected" } });

  const c = await env.create();
  env.touch();
  expect(await env.host({ action: "decide", scope, requestId: c.id, decision: "approve", expectedVersion: c.version,
    idempotencyKey: key() }, who(LEAD))).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(await env.host({ action: "get", scope, requestId: c.id }, who(LEAD))).toMatchObject({ ok: true, data: { status: "superseded" } });
});

test("bulk approve is limited to same-project low-risk label changes and re-checks each item", async () => {
  const env = setup();
  const a = await env.create();
  expect(await env.host({ action: "bulkApprove", scope, idempotencyKey: key(), items: [{ requestId: a.id, expectedVersion: a.version }] },
    who(LEAD))).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  const l1 = await env.create("change_label", "low");
  const l2 = await env.create("change_label", "low");
  const bulk = await env.host({ action: "bulkApprove", scope, idempotencyKey: key(), items: [
    { requestId: l1.id, expectedVersion: l1.version }, { requestId: l2.id, expectedVersion: l2.version + 5 }
  ] }, who(LEAD));
  expect(bulk).toMatchObject({ ok: true, data: { results: [
    { requestId: l1.id, ok: true }, { requestId: l2.id, ok: false, code: "VERSION_CONFLICT" }
  ] } });
});

test("domain codes map to safe host codes", () => {
  expect(approvalCode("AI_CANNOT_APPROVE")).toBe("NOT_AVAILABLE");
  expect(approvalCode("TARGET_CHANGED")).toBe("STALE_DRAFT");
  expect(approvalCode("JIRA_PERMISSION_DENIED")).toBe("DISABLED");
  expect(approvalCode("SOMETHING_NEW")).toBe("NOT_AVAILABLE");
});

test("detail flags a changed Jira version without mutating the approval and fails closed on lost access",async()=>{
  const env=setup();
  const a=await env.create();
  const read=()=>env.host({action:"get",requestId:a.id,scope},who(LEAD));
  expect(await read()).toMatchObject({ok:true,data:{targetChanged:false}});
  env.touch();
  expect(await read()).toMatchObject({ok:true,data:{targetChanged:true,canDecide:false,status:"pending",version:a.version}});
  env.deps.ports.targets.currentVersion=async()=>null;
  expect(await read()).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
});

test("authorized inbox pagination counts only readable approvals and persists expiry",async()=>{
  const w=setup();
  await w.create();
  await w.create();
  const query={action:"list",scopes:[scope],offset:1,limit:1};
  expect(await w.host(query)).toMatchObject({ok:true,data:{total:2,items:[{id:"apr-2"}]}});
  expect(await w.host(query,who(OTHER))).toMatchObject({ok:true,data:{total:0,items:[]}});
  const ports=approvalPortsFor(w.deps,who(),scope);
  const later=approvalHandlers({...ports,clock:{now:()=>Date.UTC(2028,0,1)}});
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(Date.UTC(2028,0,1));
  try { expect(await later.expireDue(INSTALL)).toBe(2); }
  finally { vi.useRealTimers(); }
  expect(await later.expireDue(INSTALL)).toBe(0);
  expect((await ports.store.list(INSTALL)).map(r=>r.status)).toEqual(["expired","expired"]);
});

test("a changed target cannot be rejected as if it were still current",async()=>{
  const w=setup();
  const r=await w.create();
  w.touch();
  const ports=approvalPortsFor(w.deps,who(LEAD),scope);
  const result=await approvalHandlers(ports).decide({installationId:INSTALL,accountId:LEAD},{
    requestId:r.id,expectedVersion:r.version,decision:"reject",idempotencyKey:key()
  });
  expect(result).toMatchObject({ok:false,code:"TARGET_CHANGED"});
  expect((await ports.store.read(INSTALL,r.id))?.status).toBe("superseded");
});
