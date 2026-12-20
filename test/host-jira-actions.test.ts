import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { scopeKey } from "../src/domain/safety-center";
import { approvalsHost, type ApprovalsHostDeps } from "../src/forge/hosts/approvals";
import { FIRST_INTEGRATION_GATES, type Caller } from "../src/forge/hosts/common";
import {
  JIRA_WRITE_WINDOW_MS, jiraActionsHost, RevisionDispatchStore, RevisionWriteVolume, type JiraActionsHostDeps
} from "../src/forge/hosts/jira-actions";
import { workspaceFor, workspaceHost, type WorkspaceHostDeps } from "../src/forge/hosts/workspace";
import { RevisionStore, schema } from "../src/forge/storage";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { fakeJira } from "./fixtures/fake-jira.mjs";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { layer, LIMITS } from "./fixtures/policy-scenario.mjs";
// @ts-expect-error untyped JS fixture (no network, no real Jira)
import { fakeDirectory, fakeRunControl } from "./fixtures/workspace-scenario.mjs";

const INSTALL = "inst-1";
const USER = "acct-user";
const OTHER = "acct-other";
const LEAD = "acct-lead";
const PROJECT = "10001";
const ISSUE = "20001";
const T0 = Date.UTC(2026, 11, 17, 1, 0, 0);
const NEEDS_LEAD = [layer("pay", "project", {}, { approvals: { post_comment: { id: "lead", mode: "single", approvers: [LEAD] } } })];

const who = (accountId = USER, extra: Partial<Caller> = {}): Caller =>
  ({ installationId: INSTALL, accountId, cloudId: "cloud-1", moduleKey: "docket-issue", ...extra });

let seq = 0;
const key = () => `idem-key-${++seq}`;

function setup({ writes = true, layers = [] as unknown[] } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeJira();
  jira.addProject(PROJECT, { issueTypes: ["10100"] });
  jira.addIssue(ISSUE, { key: "PAY-1", projectId: PROJECT, version: 1 });
  // `used` mirrors the live policy loader, which reports the project's writes in the current window.
  const policy = { layers, limits: { ...LIMITS }, used: 0 };
  let ids = 0;
  let allowed = true;
  let now = T0;
  const approvals: ApprovalsHostDeps = {
    revisions,
    access: caller => ({ accountId: caller.accountId, current: () => allowed }),
    ports: {
      clock: { now: () => now },
      ids: { next: () => `apr-${++ids}` },
      targets: {
        async currentVersion(target) {
          if (!target.issueKey) return jira.projects.has(target.projectId) ? "project" : null;
          const issue = [...jira.issues.values()].find((i: { key: string }) => i.key === target.issueKey);
          return issue ? String(issue.version) : null;
        }
      },
      permissions: { canViewTarget: async () => "granted", jiraPermission: async () => "granted", isEligibleApprover: async () => true },
      policy: {
        load: async () => ({
          policy: { layers: policy.layers, rules: [], limits: policy.limits },
          usage: { jiraWritesInWindow: policy.used, notificationsInWindow: 0, ruleRuns: {} }
        })
      }
    } as ApprovalsHostDeps["ports"]
  };
  const resolver: JiraActionsHostDeps["resolver"] = {
    async resolve(installationId, target) {
      if (installationId !== INSTALL) return null;
      if (target.type === "project") return jira.projects.has(target.projectId) ? { projectId: target.projectId } : null;
      const issue = jira.issues.get(target.issueId);
      return issue ? { projectId: issue.projectId, issueKey: issue.key } : null;
    }
  };
  let stopped = false;
  const controls = {
    async get(installationId: string) {
      return {
        installationId, revision: stopped ? 1 : 0, stopEpoch: stopped ? 1 : 0,
        scopes: stopped ? { [scopeKey({ kind: "installation" })]: { state: "paused" } } : {}
      } as never;
    }
  };
  const workspace: WorkspaceHostDeps = {
    revisions, clock: { now: () => "2026-12-17T00:00:00.000Z" }, directory: fakeDirectory([]), runs: fakeRunControl(),
    jira: () => ({ async workItems() { return { items: [], complete: true }; }, async canRead() { return true; } }),
    requests: { async requestsFor() { return []; } }
  };
  const deps: JiraActionsHostDeps = {
    gates: { ...FIRST_INTEGRATION_GATES, jiraWrites: writes }, revisions, jira: jira.gateway, resolver, controls, approvals,
    tasks: caller => workspaceFor(workspace, caller),
    createMeta: {
      async fields(_who, projectId, issueTypeId) {
        return projectId === PROJECT && issueTypeId === "10100" ? [
          { id: "summary", name: "Summary", required: true, type: "string" },
          { id: "description", name: "Description", required: false, type: "text" }
        ] : null;
      }
    }
  };
  const act = (payload: unknown, caller = who()) => jiraActionsHost(deps, caller, payload);
  return {
    db, revisions, jira, deps, act, workspace, policy,
    approve: (payload: unknown, caller = who()) => approvalsHost(approvals, caller, payload),
    stop: (value: boolean) => { stopped = value; }, revokeApprovalAccess: () => { allowed = false; },
    advance: (ms: number) => { now += ms; }
  };
}

type Env = ReturnType<typeof setup>;
const comment = (body = "Please attach the rollback plan.") => ({ kind: "comment", issueId: ISSUE, body });

async function draft(env: Env, payload: unknown = comment(), caller = who()) {
  const result = await env.act({ action: "draft", idempotencyKey: key(), payload }, caller);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  return (result as { data: { actionId: string; draftVersion: number; payloadHash: string } }).data;
}

const confirm = (env: Env, d: { actionId: string; draftVersion: number; payloadHash: string }, extra: object = {}, caller = who()) =>
  env.act({ action: "confirm", actionId: d.actionId, draftVersion: d.draftVersion, payloadHash: d.payloadHash,
    confirmed: true, idempotencyKey: key(), ...extra }, caller);

test("with the first-integration gate every write is DISABLED before any Jira call", async () => {
  const env = setup({ writes: false });
  const d = await draft(env);
  const preview = await env.act({ action: "preview", actionId: d.actionId });
  expect(preview).toMatchObject({ ok: true, data: { writesEnabled: false, canConfirm: false, stale: false } });
  const calls = env.jira.contextCalls.length;
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "DISABLED" });
  expect(env.jira.contextCalls.length).toBe(calls);
  expect(await env.act({ action: "convertConfirm", taskId: "pt-x", projectId: PROJECT, issueTypeId: "10100",
    mapping: { summary: { from: "title" } }, expectedVersion: 1, previewHash: "h", confirmed: true, idempotencyKey: key() }))
    .toMatchObject({ ok: false, code: "DISABLED" });
  expect(env.jira.writes).toHaveLength(0);
});

test("a confirmed latest draft writes exactly once as the user; a repeat reports the first write", async () => {
  const env = setup();
  const d = await draft(env);
  expect(await env.act({ action: "preview", actionId: d.actionId })).toMatchObject({
    ok: true, data: { canConfirm: true, mode: "automatic", before: { comment: null }, after: { comment: comment().body } }
  });
  const first = await confirm(env, d);
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, data: { status: "succeeded", replayed: false } });
  expect(env.jira.writes).toHaveLength(1);
  expect(env.jira.writes[0]).toMatchObject({ accountId: USER, payload: comment() });
  expect(await confirm(env, d)).toMatchObject({ ok: true, data: { replayed: true } });
  expect(env.jira.writes).toHaveLength(1);
  // The sent draft cannot be edited into a second comment.
  expect(await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1,
    payload: comment("Another body") })).toMatchObject({ ok: false, code: "DUPLICATE" });
  expect(await env.act({ action: "get", actionId: d.actionId })).toMatchObject({ ok: true, data: { dispatch: { status: "succeeded" } } });
});

test("a concurrent double submit sends one write", async () => {
  const env = setup();
  const d = await draft(env);
  const results = await Promise.all([confirm(env, d), confirm(env, d), confirm(env, d)]);
  expect(env.jira.writes).toHaveLength(1);
  expect(results.filter(r => r.ok && !(r.data as { replayed: boolean }).replayed)).toHaveLength(1);
  for (const r of results) if (!r.ok) expect(["DUPLICATE", "STALE_DRAFT"]).toContain(r.code);
});

test("a stale draft version, hash or Jira source is refused with zero writes", async () => {
  const env = setup();
  const d = await draft(env);
  expect(await confirm(env, d, { payloadHash: "0".repeat(64) })).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(await confirm(env, d, { draftVersion: 2 })).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(await confirm(env, d, { confirmed: false })).toMatchObject({ ok: false, code: "CONFIRMATION_REQUIRED" });
  env.jira.touch(ISSUE);
  expect(await env.act({ action: "preview", actionId: d.actionId })).toMatchObject({ ok: true, data: { stale: true, canConfirm: false } });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(env.jira.writes).toHaveLength(0);

  // Re-reviewing against the latest source makes a new draft version that can be sent once.
  const refreshed = await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1, payload: comment() });
  expect(refreshed).toMatchObject({ ok: true, data: { draftVersion: 2, sourceVersion: "2" } });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(await confirm(env, (refreshed as { data: typeof d }).data)).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(1);
});

test("an edit while a confirmation is between its lock and the claim is refused; the confirmed text is sent once", async () => {
  const env = setup();
  const d = await draft(env);
  const policy = env.deps.approvals.ports.policy;
  const load = policy.load.bind(policy);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  policy.load = async (...args: Parameters<typeof load>) => { await held; return load(...args); };
  const pending = confirm(env, d);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1,
    payload: comment("Edited while sending") })).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  release();
  expect(await pending).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(1);
  expect(env.jira.writes[0]).toMatchObject({ payload: comment() });
});

test("a confirmation that fails before the claim releases its lock so the owner can edit", async () => {
  const env = setup();
  const d = await draft(env);
  env.stop(true);
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "STOPPED" });
  env.stop(false);
  expect(await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1,
    payload: comment("Edited after a blocked confirmation") })).toMatchObject({ ok: true, data: { draftVersion: 2 } });
});

test("create drafts cannot redirect project, type or reporter, and only offered create fields are accepted", async () => {
  const env = setup();
  const create = (fields: Record<string, string>) => env.act({ action: "draft", idempotencyKey: key(),
    payload: { kind: "create_issue", projectId: PROJECT, issueTypeId: "10100", fields } });
  for (const reserved of ["project", "issuetype", "reporter", "security"]) {
    expect(await create({ summary: "x", [reserved]: "99999" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  }
  expect(await create({ summary: "x", customfield_10001: "secret" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  expect(await create({ summary: "x", description: "Details" })).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(0);
});

test("permission revoked or the issue hidden just before the write sends nothing", async () => {
  const env = setup();
  const d = await draft(env);
  env.jira.setPermission(USER, "comment", { type: "issue", issueId: ISSUE }, false);
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  env.jira.setPermission(USER, "comment", { type: "issue", issueId: ISSUE }, true);
  env.jira.hide(USER, { type: "issue", issueId: ISSUE });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(env.jira.writes).toHaveLength(0);
});

test("Emergency Stop blocks the write; after resume the same draft sends once", async () => {
  const env = setup();
  const d = await draft(env);
  env.stop(true);
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "STOPPED" });
  expect(env.jira.writes).toHaveLength(0);
  env.stop(false);
  expect(await confirm(env, d)).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(1);
});

test("another account cannot read, preview, confirm or reconcile the owner's draft", async () => {
  const env = setup();
  const d = await draft(env);
  const other = who(OTHER);
  expect(await env.act({ action: "get", actionId: d.actionId }, other)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.act({ action: "preview", actionId: d.actionId }, other)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await confirm(env, d, {}, other)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.act({ action: "reconcile", actionId: d.actionId, draftVersion: 1 }, other)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1, payload: comment("x") }, other))
    .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await jiraActionsHost(env.deps, null, { action: "get", actionId: d.actionId })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(env.jira.writes).toHaveLength(0);
});

test("forbidden kinds and smuggled identity fields are refused", async () => {
  const env = setup();
  expect(await env.act({ action: "draft", idempotencyKey: key(), payload: { kind: "delete_issue", issueId: ISSUE } }))
    .toMatchObject({ ok: false, code: "DISABLED" });
  expect(await env.act({ action: "draft", idempotencyKey: key(), payload: { ...comment(), accountId: OTHER } }))
    .toMatchObject({ ok: false, code: "INVALID_INPUT" });
  expect(await env.act({ action: "draft", idempotencyKey: key(), payload: comment(), accountId: OTHER }))
    .toMatchObject({ ok: false, code: "INVALID_INPUT" });
  expect(await env.act({ action: "draft", idempotencyKey: key(), payload: { kind: "transition", issueId: ISSUE, transitionId: "99" } }))
    .toMatchObject({ ok: false, code: "INVALID_INPUT" });
});

test("field changes and transitions go through the same confirmed path", async () => {
  const env = setup();
  for (const payload of [
    { kind: "assignee", issueId: ISSUE, accountId: OTHER },
    { kind: "priority", issueId: ISSUE, priorityId: "2" },
    { kind: "due_date", issueId: ISSUE, dueDate: "2026-12-31" },
    { kind: "transition", issueId: ISSUE, transitionId: "31" },
    { kind: "create_issue", projectId: PROJECT, issueTypeId: "10100", fields: { summary: "New work" } }
  ]) {
    const d = await draft(env, payload);
    expect(await confirm(env, d), payload.kind).toMatchObject({ ok: true });
  }
  expect(env.jira.writes.map((w: { payload: { kind: string } }) => w.payload.kind))
    .toEqual(["assignee", "priority", "due_date", "transition", "create_issue"]);
  const issue = env.jira.issues.get(ISSUE);
  expect(issue.fields).toMatchObject({ assignee: OTHER, priority: "2", dueDate: "2026-12-31", status: "31" });
});

test("a lost response is never resent; reconcile finds the dispatch marker", async () => {
  const env = setup();
  const d = await draft(env);
  env.jira.loseNextResponses(1);
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "RESULT_UNKNOWN" });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "RESULT_UNKNOWN" });
  expect(await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1, payload: comment("edit") }))
    .toMatchObject({ ok: false, code: "RESULT_UNKNOWN" });
  expect(env.jira.writes).toHaveLength(1);
  expect(await env.act({ action: "reconcile", actionId: d.actionId, draftVersion: 1 })).toMatchObject({ ok: true, data: { replayed: true } });
  expect(await confirm(env, d)).toMatchObject({ ok: true, data: { replayed: true } });
  expect(env.jira.writes).toHaveLength(1);
});

test("a new draft of the same change cannot be sent while an earlier send is unverified", async () => {
  // A refreshed page loses the unverified state and a new preview gets a new action id.
  const env = setup();
  const first = await draft(env, comment("Same text"));
  env.jira.loseNextResponses(1);
  expect(await confirm(env, first)).toMatchObject({ ok: false, code: "RESULT_UNKNOWN" });
  const again = await draft(env, comment("Same text"));
  expect(again.actionId).not.toBe(first.actionId);
  expect(await confirm(env, again)).toMatchObject({ ok: false, code: "DUPLICATE" });
  expect(env.jira.writes).toHaveLength(1);
  // A different change on the same issue is not held.
  expect(await confirm(env, await draft(env, comment("Other text")))).toMatchObject({ ok: true });
  // Once the earlier send is verified, the identical text may be posted again on purpose.
  expect(await env.act({ action: "reconcile", actionId: first.actionId, draftVersion: 1 })).toMatchObject({ ok: true });
  const third = await draft(env, comment("Same text"));
  expect(await confirm(env, third)).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(3);
});

test("an approval-required action waits for the approver, then writes once and claims the approval", async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const d = await draft(env);
  expect(await env.act({ action: "preview", actionId: d.actionId })).toMatchObject({ ok: true, data: { approvalRequired: true } });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
  expect(env.jira.writes).toHaveLength(0);
  // A private task the caller does not own cannot be linked to a project-visible approval.
  expect(await env.act({ action: "requestApproval", actionId: d.actionId, draftVersion: d.draftVersion,
    payloadHash: d.payloadHash, reason: "x", idempotencyKey: key(), taskId: "pt-someone-else" }))
    .toMatchObject({ ok: false, code: "NOT_AVAILABLE" });

  const requested = await env.act({ action: "requestApproval", actionId: d.actionId, draftVersion: d.draftVersion,
    payloadHash: d.payloadHash, reason: "Ask for the rollback plan.", idempotencyKey: key() });
  expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, data: { required: true } });
  const approval = (requested as { data: { approval: { id: string; version: number; diff: { field: string }[] } } }).data.approval;
  expect(approval.diff.map(x => x.field)).toEqual(["comment"]);

  const scope = { kind: "project", projectId: PROJECT };
  const inbox = await env.approve({ action: "list", scopes: [scope], filter: "awaiting_me" }, who(LEAD));
  expect(inbox).toMatchObject({ ok: true, data: { total: 1 } });
  expect(await env.approve({ action: "revise", scope, requestId: approval.id, expectedVersion: approval.version,
    idempotencyKey: key(), after: { comment: "Swapped text" } })).toMatchObject({ ok: false, code: "INVALID_INPUT" });

  let version = approval.version;
  for (const approver of [USER, LEAD]) {
    const decided = await env.approve({ action: "decide", scope, requestId: approval.id, decision: "approve",
      expectedVersion: version, idempotencyKey: key() }, who(approver));
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    version = (decided as { data: { version: number } }).data.version;
  }
  expect(await confirm(env, d)).toMatchObject({ ok: true, data: { replayed: false } });
  expect(await confirm(env, d)).toMatchObject({ ok: true, data: { replayed: true } });
  expect(env.jira.writes).toHaveLength(1);
  expect(await env.approve({ action: "get", scope, requestId: approval.id })).toMatchObject({ ok: true, data: { claimed: true } });
});

/** A draft whose approval the lead has granted; nothing is sent yet. */
async function approvedDraft(env: Env) {
  const d = await draft(env);
  const requested = await env.act({ action: "requestApproval", actionId: d.actionId, draftVersion: d.draftVersion,
    payloadHash: d.payloadHash, reason: "Ask for the rollback plan.", idempotencyKey: key() });
  const approval = (requested as { data: { approval: { id: string; version: number } } }).data.approval;
  const scope = { kind: "project", projectId: PROJECT };
  let version = approval.version;
  for (const approver of [USER, LEAD]) {
    const decided = await env.approve({ action: "decide", scope, requestId: approval.id, decision: "approve",
      expectedVersion: version, idempotencyKey: key() }, who(approver));
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    version = (decided as { data: { version: number } }).data.version;
  }
  return { d, approvalId: approval.id, scope };
}

test("an approval is re-checked at dispatch: expiry, a changed target, lost access and a stop send nothing", async () => {
  // Expired between the decision and the confirmation.
  let env = setup({ layers: NEEDS_LEAD });
  let a = await approvedDraft(env);
  env.advance(8 * 86_400_000);
  expect(await confirm(env, a.d)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
  expect(env.jira.writes).toHaveLength(0);
  expect(await env.approve({ action: "get", scope: a.scope, requestId: a.approvalId })).toMatchObject({ ok: true, data: { claimed: false } });

  // The issue changed after approval: the approved text no longer matches the latest source.
  env = setup({ layers: NEEDS_LEAD });
  a = await approvedDraft(env);
  env.jira.touch(ISSUE);
  expect(await env.act({ action: "preview", actionId: a.d.actionId })).toMatchObject({ ok: true, data: { stale: true, canConfirm: false } });
  // The approval for the old version no longer covers the draft and is refused before any write.
  expect(await confirm(env, a.d)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
  expect(env.jira.writes).toHaveLength(0);

  // The approval itself can no longer be read by the requester.
  env = setup({ layers: NEEDS_LEAD });
  a = await approvedDraft(env);
  env.revokeApprovalAccess();
  expect(await confirm(env, a.d)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
  expect(env.jira.writes).toHaveLength(0);

  // A stop after approval fences the write; resume sends the same approved draft once.
  env = setup({ layers: NEEDS_LEAD });
  a = await approvedDraft(env);
  env.stop(true);
  expect(await confirm(env, a.d)).toMatchObject({ ok: false, code: "STOPPED" });
  expect(env.jira.writes).toHaveLength(0);
  env.stop(false);
  expect(await confirm(env, a.d)).toMatchObject({ ok: true, data: { replayed: false } });
  expect(await confirm(env, a.d)).toMatchObject({ ok: true, data: { replayed: true } });
  expect(env.jira.writes).toHaveLength(1);
});

test("conversion refuses a task edited after preview, an unconfirmed request and a stopped area", async () => {
  const env = setup();
  const created = await workspaceHost(env.workspace, who(), {
    action: "create", idempotencyKey: key(), input: { title: "Prepare rollback checklist" }
  });
  const task = (created as { data: { id: string; version: number } }).data;
  const base = { taskId: task.id, projectId: PROJECT, issueTypeId: "10100", mapping: { summary: { from: "title" } } };
  const preview = (await env.act({ action: "convertPreview", ...base }) as { data: { taskVersion: number; previewHash: string } }).data;
  const confirmIt = (extra: object = {}) => env.act({ action: "convertConfirm", ...base, expectedVersion: preview.taskVersion,
    previewHash: preview.previewHash, confirmed: true, idempotencyKey: key(), ...extra });

  expect(await confirmIt({ confirmed: false })).toMatchObject({ ok: false, code: "CONFIRMATION_REQUIRED" });
  env.stop(true);
  expect(await confirmIt()).toMatchObject({ ok: false, code: "STOPPED" });
  env.stop(false);
  const edited = await workspaceHost(env.workspace, who(), { action: "command", idempotencyKey: key(), taskId: task.id,
    expectedVersion: task.version, command: { type: "update", patch: { title: "Changed after preview" } } });
  expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
  expect(await confirmIt()).toMatchObject({ ok: false, code: "STALE_DRAFT" });
  expect(env.jira.writes).toHaveLength(0);
});

test("a full change window reports BUDGET_HELD, not NOT_AVAILABLE, when the policy already counts it", async () => {
  // Live policy loaders count the window, so the policy decision denies before the volume gate reserves.
  const env = setup();
  env.policy.limits.maxJiraWritesPerWindow = 1;
  env.jira.addIssue("20003", { key: "PAY-3", projectId: PROJECT, version: 1 });
  expect(await confirm(env, await draft(env, { kind: "comment", issueId: "20003", body: "first" })))
    .toMatchObject({ ok: true });
  env.policy.used = 1;
  const d = await draft(env);
  expect(await env.act({ action: "preview", actionId: d.actionId }))
    .toMatchObject({ ok: true, data: { limitReached: true, canConfirm: false } });
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "BUDGET_HELD" });
  const created = await workspaceHost(env.workspace, who(), {
    action: "create", idempotencyKey: key(), input: { title: "Held conversion" }
  });
  const task = (created as { data: { id: string } }).data;
  const base = { taskId: task.id, projectId: PROJECT, issueTypeId: "10100", mapping: { summary: { from: "title" } } };
  const p = (await env.act({ action: "convertPreview", ...base }) as { data: { taskVersion: number; previewHash: string } }).data;
  expect(await env.act({ action: "convertConfirm", ...base, expectedVersion: p.taskVersion, previewHash: p.previewHash,
    confirmed: true, idempotencyKey: key() })).toMatchObject({ ok: false, code: "BUDGET_HELD" });
  expect(env.jira.writes).toHaveLength(1);
  // A permission denial with room left in the window is still reported as unavailable.
  env.advance(JIRA_WRITE_WINDOW_MS + 1);
  env.policy.used = 0;
  env.policy.layers = [layer("pay", "project", { post_comment: "disabled" })];
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
});

test("conversion creates the issue once and links both sides once; others cannot convert", async () => {
  const env = setup();
  const created = await workspaceHost(env.workspace, who(), {
    action: "create", idempotencyKey: key(), input: { title: "Prepare rollback checklist", notes: "PRIVATE NOTE" }
  });
  expect(created).toMatchObject({ ok: true });
  const task = (created as { data: { id: string } }).data;
  const mapping = { summary: { from: "title" } };
  const base = { taskId: task.id, projectId: PROJECT, issueTypeId: "10100", mapping };
  expect(await env.act({ action: "convertPreview", ...base }, who(OTHER))).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  const preview = await env.act({ action: "convertPreview", ...base });
  expect(preview, JSON.stringify(preview)).toMatchObject({ ok: true, data: { fields: { summary: "Prepare rollback checklist" } } });
  const p = (preview as { data: { taskVersion: number; previewHash: string } }).data;
  const confirmIt = () => env.act({ action: "convertConfirm", ...base, expectedVersion: p.taskVersion, previewHash: p.previewHash,
    confirmed: true, idempotencyKey: "convert-key-1" });
  const first = await confirmIt();
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, data: { linked: true } });
  expect(await confirmIt()).toMatchObject({ ok: true, data: { replayed: true } });
  expect(env.jira.writes).toHaveLength(1);
  expect(JSON.stringify(env.jira.writes[0].payload)).not.toContain("PRIVATE NOTE");
  const linked = await workspaceHost(env.workspace, who(), { action: "get", taskId: task.id });
  expect(linked).toMatchObject({ ok: true, data: { jiraIssueId: (first as { data: { issueId: string } }).data.issueId, notes: "PRIVATE NOTE" } });
});

test("the per-window Jira change limit is reserved atomically right before the write (P16.3)", async () => {
  const env = setup();
  env.policy.limits.maxJiraWritesPerWindow = 2;
  // Separate issues of one project, so one comment does not make the others stale.
  for (const id of ["20003", "20004"]) env.jira.addIssue(id, { key: `PAY-${id}`, projectId: PROJECT, version: 1 });
  const drafts = [await draft(env, comment("one")), await draft(env, { kind: "comment", issueId: "20003", body: "two" }),
    await draft(env, { kind: "comment", issueId: "20004", body: "three" })];
  const results = await Promise.all(drafts.map(d => confirm(env, d)));
  expect(env.jira.writes).toHaveLength(2);
  expect(results.filter(r => r.ok)).toHaveLength(2);
  const held = results.findIndex(r => !r.ok);
  expect(results[held]).toMatchObject({ ok: false, code: "BUDGET_HELD" });

  // A replay of a sent change reports it without using the limit again.
  const sent = drafts[results.findIndex(r => r.ok)];
  expect(await confirm(env, sent)).toMatchObject({ ok: true, data: { replayed: true } });
  expect(await env.act({ action: "preview", actionId: drafts[held].actionId }))
    .toMatchObject({ ok: true, data: { limitReached: true, canConfirm: false } });
  // The held draft keeps its text and stays editable; nothing was sent for it.
  expect(await env.act({ action: "get", actionId: drafts[held].actionId }))
    .toMatchObject({ ok: true, data: { dispatch: { status: "blocked" } } });

  // After the window passes the same reviewed draft is sent once.
  env.advance(JIRA_WRITE_WINDOW_MS + 1);
  expect(await env.act({ action: "preview", actionId: drafts[held].actionId }))
    .toMatchObject({ ok: true, data: { limitReached: false, canConfirm: true } });
  expect(await confirm(env, drafts[held])).toMatchObject({ ok: true, data: { replayed: false } });
  expect(env.jira.writes).toHaveLength(3);
});

test("the change limit counts per project and a stopped area reserves nothing", async () => {
  const env = setup();
  env.policy.limits.maxJiraWritesPerWindow = 1;
  env.jira.addProject("10002", { issueTypes: ["10100"] });
  env.jira.addIssue("20002", { key: "OPS-1", projectId: "10002", version: 1 });
  const d1 = await draft(env);
  env.stop(true);
  expect(await confirm(env, d1)).toMatchObject({ ok: false, code: "STOPPED" });
  env.stop(false);
  expect(await confirm(env, d1)).toMatchObject({ ok: true });
  const other = await draft(env, { kind: "comment", issueId: "20002", body: "Other project" });
  expect(await confirm(env, other)).toMatchObject({ ok: true });
  expect(await confirm(env, await draft(env, comment("again")))).toMatchObject({ ok: false, code: "BUDGET_HELD" });
  expect(env.jira.writes).toHaveLength(2);
});

test("a change-window ledger failure blocks the dispatch without locking the draft", async () => {
  const env = setup();
  env.deps.volume = {
    reserve: async () => { throw Error("db down"); },
    count: async () => 0
  };
  const d = await draft(env);
  expect(await confirm(env, d)).toMatchObject({ ok: false, code: "BUDGET_HELD" });
  expect(env.jira.writes).toHaveLength(0);
  expect(await env.act({ action: "get", actionId: d.actionId })).toMatchObject({ ok: true, data: { dispatch: { status: "blocked" } } });
  // The owner can still edit, and a working ledger sends the new version once.
  delete env.deps.volume;
  const edited = await env.act({ action: "draft", idempotencyKey: key(), actionId: d.actionId, expectedVersion: 1,
    payload: comment("Edited after a ledger failure") });
  expect(edited).toMatchObject({ ok: true, data: { draftVersion: 2 } });
  expect(await confirm(env, (edited as { data: typeof d }).data)).toMatchObject({ ok: true });
  expect(env.jira.writes).toHaveLength(1);
});

test("a reservation dated in the future does not erase live entries", async () => {
  const env = setup();
  const ledger = new RevisionWriteVolume(env.revisions);
  const base = { installationId: INSTALL, projectId: PROJECT, max: 5, windowMs: 1000 };
  expect(await ledger.reserve({ ...base, dispatchId: "a", at: T0 })).toBe(true);
  expect(await ledger.reserve({ ...base, dispatchId: "skewed", at: T0 + 10_000 })).toBe(true);
  expect(await ledger.count(INSTALL, PROJECT, T0 + 1, 1000)).toBe(2);
});

test("the write-volume ledger is a CAS window over Track A storage", async () => {
  const env = setup();
  const ledger = new RevisionWriteVolume(env.revisions);
  const at = T0;
  const reserve = (dispatchId: string, when = at) =>
    ledger.reserve({ installationId: INSTALL, projectId: PROJECT, dispatchId, at: when, max: 2, windowMs: 1000 });
  const raced = await Promise.all([reserve("a"), reserve("b"), reserve("c")]);
  expect(raced.filter(Boolean)).toHaveLength(2);
  expect(await reserve(raced[0] ? "a" : "b")).toBe(true);
  expect(await ledger.count(INSTALL, PROJECT, at, 1000)).toBe(2);
  expect(await ledger.count("inst-2", PROJECT, at, 1000)).toBe(0);
  expect(await reserve("d", at + 1001)).toBe(true);
  expect(await ledger.count(INSTALL, PROJECT, at + 1001, 1000)).toBe(1);
});

test("the dispatch ledger is a CAS over Track A storage and indexes dispatch IDs", async () => {
  const env = setup();
  const store = new RevisionDispatchStore(env.revisions, INSTALL);
  const record = { key: "k", installationId: INSTALL, accountId: USER, actionId: "a", draftVersion: 1, kind: "comment" as const,
    target: { type: "issue" as const, issueId: ISSUE }, payloadHash: "h", payload: comment() as never, attempt: 1,
    dispatchId: "dsp-1", idempotencyKey: "i", status: "sending" as const, updatedAt: "t" };
  const writes = await Promise.all([store.write("k", 0, record), store.write("k", 0, { ...record, attempt: 2 })]);
  expect(writes.filter(Boolean)).toHaveLength(1);
  expect(await store.write("k", 0, record)).toBe(false);
  expect(await store.read("k")).toMatchObject({ version: 1 });
  expect(await store.byDispatchId("dsp-1")).toMatchObject({ key: "k" });
  expect(await new RevisionDispatchStore(env.revisions, "inst-2").read("k")).toBeNull();
});

test("a linked draft captures the current project message revision on the server",async()=>{
  const env=setup({layers:NEEDS_LEAD});
  const d=await draft(env);
  const input={action:"requestApproval",actionId:d.actionId,draftVersion:d.draftVersion,payloadHash:d.payloadHash,
    reason:"Review the draft",idempotencyKey:key(),conversation:{roomId:"room",messageId:"msg"}};
  expect(await env.act(input)).toMatchObject({ok:false});
  env.deps.approvals.captureConversation=async(project,room,message)=>
    project===PROJECT && room==="room" && message==="msg"?{sourceId:"message:msg",revision:"verified"}:null;
  expect(await env.act({...input,conversation:{...input.conversation,revision:"forged"}})).toMatchObject({ok:false});
  expect(await env.act(input)).toMatchObject({ok:true,data:{approval:{links:{conversationId:"room"},
    evidence:[{sourceId:"message:msg",revision:"verified"}]}}});
});

test("a changed Jira source cannot be rebound to an old draft by requesting approval", async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const d = await draft(env);
  env.jira.touch(ISSUE);
  expect(await env.act({action:"requestApproval",actionId:d.actionId,draftVersion:d.draftVersion,
    payloadHash:d.payloadHash,reason:"Check draft",idempotencyKey:key()})).toMatchObject({ok:false,code:"STALE_DRAFT"});
  expect(env.jira.writes).toHaveLength(0);
});

test("a personal pause prevents a confirmed project change", async () => {
  const env=setup();
  const d=await draft(env);
  const target={kind:"area" as const,area:{kind:"personal" as const,installationId:INSTALL,ownerAccountId:USER}};
  env.deps.controls.get=async()=>({installationId:INSTALL,revision:1,stopEpoch:1,scopes:{
    [scopeKey(target)]:{target,state:"paused",version:1,changedAt:T0,stoppedAt:T0,changedBy:USER}
  }});
  expect(await confirm(env,d)).toMatchObject({ok:false,code:"STOPPED"});
  expect(env.jira.writes).toHaveLength(0);
});

test("a stalled confirmation cannot send beyond its lease",async()=>{
  const env=setup();
  const d=await draft(env);
  const resolve=env.deps.resolver.resolve.bind(env.deps.resolver);
  env.deps.resolver.resolve=async(...args)=>{env.advance(301000);return resolve(...args);};
  expect(await confirm(env,d)).toMatchObject({ok:false,code:"STALE_DRAFT"});
  expect(env.jira.writes).toHaveLength(0);
});

test("conversion approval binds only the confirmed public preview and requires a fresh confirmation",async()=>{
  const env=setup({layers:[layer("pay","project",{},{approvals:{convert_private_task:{id:"lead",mode:"single",approvers:[LEAD]}}})]});
  const created = await workspaceHost(env.workspace, who(), {
    action: "create", idempotencyKey: key(), input: { title: "Prepare rollback checklist", description:"Private context" }
  });
  const task = (created as { data: { id: string; version: number } }).data;
  const base = { taskId: task.id, projectId: PROJECT, issueTypeId: "10100", mapping: { summary: { from: "title" } } };
  const preview = (await env.act({ action: "convertPreview", ...base }) as { data: { taskVersion: number; previewHash: string } }).data;

  const command={...base,expectedVersion:preview.taskVersion,previewHash:preview.previewHash,confirmed:true,idempotencyKey:key()};
  expect(await env.act({...command,action:"convertConfirm"})).toMatchObject({ok:false,code:"APPROVAL_REQUIRED"});
  const ask={...command,action:"convertRequestApproval",reason:"Review the public summary",idempotencyKey:key()};
  expect(await env.act({...ask,previewHash:"old"})).toMatchObject({ok:false,code:"STALE_DRAFT"});
  const requested=await env.act(ask);
  expect(requested).toMatchObject({ok:true,data:{required:true}});
  expect(JSON.stringify(requested)).not.toContain("Private context");
  expect(env.jira.writes).toHaveLength(0);
  const approval=(requested as {data:{approval:{id:string;version:number}}}).data.approval;
  const scope={kind:"project",projectId:PROJECT};
  let version = approval.version;
  for (const approver of [USER, LEAD]) {
    const decided = await env.approve({ action: "decide", scope, requestId: approval.id, decision: "approve",
      expectedVersion: version, idempotencyKey: key() }, who(approver));
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    version = (decided as { data: { version: number } }).data.version;
  }

  expect(await env.act({...command,action:"convertConfirm"})).toMatchObject({ok:true});
  expect(env.jira.writes).toHaveLength(1);
});

test("a Jira read outage before dispatch releases the claim for explicit retry",async()=>{
  const env=setup();
  const d=await draft(env);
  const asUser=env.deps.jira.asUser.bind(env.deps.jira);
  env.deps.jira.asUser=user=>({...asUser(user)!,readTarget:async()=>{throw Error("RESULT_UNKNOWN");}});
  expect(await confirm(env,d)).toMatchObject({ok:false,code:"NOT_AVAILABLE"});
  expect(env.jira.writes).toHaveLength(0);
  env.deps.jira.asUser=asUser;
  expect(await env.act({action:"pending"})).toEqual({ok:true,data:[]});
  expect(await confirm(env,d)).toMatchObject({ok:true});
  expect(env.jira.writes).toHaveLength(1);
});

test("a lost target is omitted while an outage makes the approval count indeterminate",async()=>{
  const env=setup({layers:NEEDS_LEAD});
  const d=await draft(env);
  expect(await env.act({action:"requestApproval",actionId:d.actionId,draftVersion:d.draftVersion,
    payloadHash:d.payloadHash,reason:"Review",idempotencyKey:key()})).toMatchObject({ok:true});
  const list=()=>env.approve({action:"list",scopes:[{kind:"project",projectId:PROJECT}],filter:"awaiting_me"},who(LEAD));
  env.deps.approvals.ports.targets.currentVersion=async()=>{throw Error("NOT_AVAILABLE");};
  expect(await list()).toMatchObject({ok:true,data:{total:0}});
  env.deps.approvals.ports.targets.currentVersion=async()=>{throw Error("RESULT_UNKNOWN");};
  expect(await list()).toMatchObject({ok:false,code:"RESULT_UNKNOWN"});
});

test("a follow-up cannot be confirmed outside its origin or after source access is lost",async()=>{
  const env=setup();
  let current=true;
  const checked={...env.deps,followUp:{requestId:"31/r1",resultVersion:2,projectId:PROJECT,
    current:async()=>current}};
  const created=await jiraActionsHost(checked,who(),{action:"draft",idempotencyKey:key(),payload:comment()});
  const d=(created as {data:Awaited<ReturnType<typeof draft>>}).data;
  expect(await confirm(env,d)).toMatchObject({ok:false});
  current=false;
  const cmd={action:"confirm",actionId:d.actionId,draftVersion:d.draftVersion,payloadHash:d.payloadHash,
    idempotencyKey:key(),confirmed:true};
  expect(await jiraActionsHost(checked,who(),cmd)).toMatchObject({ok:false});
  expect(env.jira.writes).toHaveLength(0);
  current=true;
  expect(await jiraActionsHost(checked,who(),cmd)).toMatchObject({ok:true});
  expect(env.jira.writes).toHaveLength(1);
});
