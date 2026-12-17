// Track B integration: the real actions executor wired to policy, approvals, safety-center and the
// personal workspace through src/domain/integration. Fake Jira, in-memory stores, no model, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAction, contentHash } from '../dist/domain/actions/index.js';
import { approvalHandlers, InMemoryApprovalStore, ManualClock } from '../dist/domain/approvals/index.js';
import { handleSafetyControl, InMemoryControlStore } from '../dist/domain/safety-center/index.js';
import { previewConversion, confirmConversion } from '../dist/domain/conversion/index.js';
import {
  createWorkspace, InMemoryRecordStore, InMemoryDerivedLedger, ManualClock as WorkspaceClock
} from '../dist/domain/workspace/index.js';
import {
  createPolicyDecider, createApprovalVerifier, createSafetyGate, createPrivateTaskReader, createPrivateTaskLinker,
  actionApprovalAfter, policyActionKind, ACTION_BINDING_FIELD
} from '../dist/domain/integration/index.js';
import { fakeJira, memoryStore, fakeClock, caller, USER, OTHER } from './fixtures/fake-jira.mjs';
import { layer, LIMITS } from './fixtures/policy-scenario.mjs';
import { controlDeps, fakeExecution } from './fixtures/safety-center-scenario.mjs';
import { fakeDirectory, fakeRunControl } from './fixtures/workspace-scenario.mjs';

const INSTALL = 'install-1';
const LEAD = 'acct-lead';
const T0 = Date.UTC(2026, 11, 17, 0, 0, 0);
const HOUR = 60 * 60 * 1000;
const ADMIN = { installationId: INSTALL, accountId: 'acct-admin', jiraAdmin: true, projectAdminOf: [] };
const PAY_ADMIN = { installationId: INSTALL, accountId: 'acct-pay-admin', jiraAdmin: false, projectAdminOf: ['PAY'] };

const LEAD_APPROVAL = { id: 'lead', mode: 'single', approvers: [LEAD] };
const NEEDS_LEAD = [layer('pay', 'project', {}, { approvals: { post_comment: LEAD_APPROVAL } })];
const DISABLED = [layer('pay', 'project', { post_comment: 'disabled' })];

let seq = 0;
const nextKey = () => `key-${++seq}`;

function setup({ layers = [] } = {}) {
  const jira = fakeJira();
  jira.addProject('PAY');
  jira.addIssue('PAY-1', { key: 'PAY-1', projectId: 'PAY', version: 1 });
  const policyState = { layers };
  const approvalClock = new ManualClock(T0);
  const approvalStore = new InMemoryApprovalStore();
  let ids = 0;
  const approvalPorts = {
    store: approvalStore,
    clock: approvalClock,
    ids: { next: () => `apr-${++ids}` },
    targets: {
      async currentVersion(target) {
        if (target.issueKey) {
          const issue = [...jira.issues.values()].find(i => i.key === target.issueKey);
          return issue ? String(issue.version) : null;
        }
        return jira.projects.has(target.projectId) ? 'project' : null;
      }
    },
    permissions: {
      canViewTarget: async () => 'granted',
      jiraPermission: async () => 'granted',
      isEligibleApprover: async () => true
    },
    policy: {
      load: async () => ({
        policy: { layers: policyState.layers, rules: [], limits: LIMITS },
        usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} }
      })
    }
  };
  const resolver = {
    async resolve(installationId, target) {
      if (installationId !== INSTALL) return null;
      if (target.type === 'project') return jira.projects.has(target.projectId) ? { projectId: target.projectId } : null;
      const issue = jira.issues.get(target.issueId);
      return issue ? { projectId: issue.projectId, issueKey: issue.key } : null;
    }
  };
  const controls = new InMemoryControlStore();
  const policyCalls = [];
  const decider = createPolicyDecider({ ...approvalPorts, resolver });
  const deps = {
    jira: jira.gateway,
    store: memoryStore(),
    policy: { async decide(input) { policyCalls.push(input); return decider.decide(input); } },
    approvals: createApprovalVerifier({ ...approvalPorts, resolver }),
    safety: createSafetyGate({ controls, resolver }),
    clock: fakeClock(new Date(T0 + HOUR).toISOString())
  };
  return { jira, deps, approvalPorts, approvalStore, controls, policyState, policyCalls, api: approvalHandlers(approvalPorts) };
}

function commentDraft({ actionId = 'act-1', draftVersion = 1, body = 'Please attach the rollback plan.', sourceVersion = '1' } = {}) {
  const payload = { kind: 'comment', issueId: 'PAY-1', body };
  return {
    actionId, installationId: INSTALL, ownerAccountId: USER, draftVersion, payload,
    payloadHash: contentHash(payload), sourceVersion, proposedBy: 'agent'
  };
}

function dispatch(env, draft, who = caller()) {
  return executeAction({
    caller: who, draft,
    confirmation: { confirmed: true, payloadHash: draft.payloadHash, draftVersion: draft.draftVersion, idempotencyKey: nextKey() }
  }, env.deps);
}

/** Creates the approval request for a draft through the real inbox and has every approver approve it. */
async function approveDraft(env, draft) {
  const requester = { installationId: INSTALL, accountId: USER };
  const created = await env.api.create(requester, {
    action: 'post_comment', target: { projectId: 'PAY', issueKey: 'PAY-1' },
    before: { comment: null }, after: actionApprovalAfter(draft, { comment: draft.payload.body }),
    reason: 'Ask for the rollback plan.', visibility: 'project', risk: 'medium', idempotencyKey: nextKey()
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  let view = created.value;
  for (const approver of [USER, LEAD]) {
    const decided = await env.api.decide({ installationId: INSTALL, accountId: approver },
      { requestId: view.id, decision: 'approve', expectedVersion: view.version, idempotencyKey: nextKey() });
    assert.equal(decided.ok, true, JSON.stringify(decided));
    view = decided.value;
  }
  assert.equal(view.status, 'approved');
  return view;
}

const failed = (result, code) => {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code);
};

// ---- policy ----

test('policy kinds map one to one, and conversion uses the user-only conversion action', () => {
  assert.equal(policyActionKind('comment', 'act-1'), 'post_comment');
  assert.equal(policyActionKind('assignee', 'act-1'), 'change_assignee');
  assert.equal(policyActionKind('priority', 'act-1'), 'change_priority');
  assert.equal(policyActionKind('due_date', 'act-1'), 'change_due');
  assert.equal(policyActionKind('transition', 'act-1'), 'transition');
  assert.equal(policyActionKind('create_issue', 'act-1'), 'create_issue');
  assert.equal(policyActionKind('create_issue', 'convert:task-1'), 'convert_private_task');
});

test('a disabled policy writes nothing and never consults approvals', async () => {
  const env = setup({ layers: DISABLED });
  const result = await dispatch(env, commentDraft());
  failed(result, 'NOT_PERMITTED');
  assert.equal(env.jira.writes.length, 0);
  assert.equal((await env.approvalStore.list(INSTALL)).length, 0);
});

test('an unresolvable target is disabled, not guessed', async () => {
  const env = setup();
  const decider = createPolicyDecider({ ...env.approvalPorts, resolver: { resolve: async () => null } });
  assert.equal(await decider.decide({ installationId: INSTALL, accountId: USER, kind: 'comment',
    target: { type: 'issue', issueId: 'PAY-1' }, actionId: 'act-1' }), 'disabled');
});

test('the user\'s own confirmation satisfies a self-only approval requirement', async () => {
  const env = setup();
  const result = await dispatch(env, commentDraft());
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(env.jira.writes.length, 1);
  assert.equal((await env.approvalStore.list(INSTALL)).length, 0);
});

// ---- approvals ----

test('an approved action dispatches exactly once and claims the approval', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const draft = commentDraft();
  failed(await dispatch(env, draft), 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);

  const approval = await approveDraft(env, draft);
  const first = await dispatch(env, draft);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.replayed, false);
  assert.equal(env.jira.writes.length, 1);
  assert.equal(env.jira.writes[0].accountId, USER);
  assert.equal(env.jira.issues.get('PAY-1').comments.length, 1);
  const stored = await env.approvalStore.read(INSTALL, approval.id);
  assert.notEqual(stored.claim, null);
  assert.deepEqual(stored.after[ACTION_BINDING_FIELD],
    { actionId: 'act-1', draftVersion: 1, payloadHash: draft.payloadHash });

  // A second dispatch with the same approval reports the first write instead of writing again.
  const second = await dispatch(env, draft);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.data.replayed, true);
  assert.equal(second.data.resultId, first.data.resultId);
  assert.equal(env.jira.writes.length, 1);
});

test('an approval does not authorise another action', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  await approveDraft(env, commentDraft());
  failed(await dispatch(env, commentDraft({ actionId: 'act-2' })), 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);
});

test('an approval for a different payload or draft version is refused with no write', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  await approveDraft(env, commentDraft({ body: 'Approved text.' }));
  failed(await dispatch(env, commentDraft({ body: 'Edited after approval.' })), 'APPROVAL_REQUIRED');
  failed(await dispatch(env, commentDraft({ draftVersion: 2, body: 'Edited after approval.' })), 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);

  const verifier = createApprovalVerifier({ ...env.approvalPorts, resolver: { resolve: async () => ({ projectId: 'PAY', issueKey: 'PAY-1' }) } });
  const check = await verifier.verify({ installationId: INSTALL, accountId: USER, actionId: 'act-1', kind: 'comment',
    target: { type: 'issue', issueId: 'PAY-1' }, draftVersion: 1, payloadHash: contentHash({ kind: 'comment', issueId: 'PAY-1', body: 'x' }),
    at: new Date(T0 + HOUR).toISOString() });
  assert.deepEqual(check, { valid: false, reason: 'hash_mismatch' });
});

test('an approval for a stale target version is refused with no write', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const draft = commentDraft();
  await approveDraft(env, draft);
  env.jira.touch('PAY-1');
  failed(await dispatch(env, draft), 'APPROVAL_REQUIRED');
  // A fresh draft against the new version still needs a fresh approval.
  failed(await dispatch(env, commentDraft({ draftVersion: 2, sourceVersion: '2' })), 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);
});

test('an approval is bound to its executor and expires', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const draft = commentDraft();
  await approveDraft(env, draft);
  const verifier = env.deps.approvals;
  const input = { installationId: INSTALL, accountId: OTHER, actionId: 'act-1', kind: 'comment',
    target: { type: 'issue', issueId: 'PAY-1' }, draftVersion: 1, payloadHash: draft.payloadHash,
    at: new Date(T0 + HOUR).toISOString() };
  assert.deepEqual(await verifier.verify(input), { valid: false, reason: 'not_eligible' });
  assert.deepEqual(await verifier.verify({ ...input, accountId: USER, at: new Date(T0 + 25 * HOUR).toISOString() }),
    { valid: false, reason: 'expired' });
  assert.deepEqual(await verifier.verify({ ...input, accountId: USER, installationId: 'install-2' }),
    { valid: false, reason: 'missing' });
});

test('a rejected approval reports rejected and writes nothing', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const draft = commentDraft();
  const created = await env.api.create({ installationId: INSTALL, accountId: USER }, {
    action: 'post_comment', target: { projectId: 'PAY', issueKey: 'PAY-1' }, before: { comment: null },
    after: actionApprovalAfter(draft, { comment: draft.payload.body }), reason: 'r', visibility: 'project',
    risk: 'medium', idempotencyKey: nextKey()
  });
  const rejected = await env.api.decide({ installationId: INSTALL, accountId: LEAD },
    { requestId: created.value.id, decision: 'reject', expectedVersion: created.value.version, idempotencyKey: nextKey() });
  assert.equal(rejected.ok, true, JSON.stringify(rejected));
  assert.deepEqual(await env.deps.approvals.verify({ installationId: INSTALL, accountId: USER, actionId: 'act-1',
    kind: 'comment', target: { type: 'issue', issueId: 'PAY-1' }, draftVersion: 1, payloadHash: draft.payloadHash,
    at: new Date(T0 + HOUR).toISOString() }), { valid: false, reason: 'rejected' });
  failed(await dispatch(env, draft), 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);
});

// ---- safety ----

test('Emergency Stop blocks dispatch; after resume the same approval dispatches once', async () => {
  const env = setup({ layers: NEEDS_LEAD });
  const draft = commentDraft();
  await approveDraft(env, draft);
  const control = controlDeps(env.controls, { execution: fakeExecution({ work: [] }), clock: { now: () => T0 } });
  const stop = await handleSafetyControl(ADMIN, { requestId: 'r1', idempotencyKey: nextKey(),
    targetRef: { kind: 'installation' }, input: { command: 'emergency_stop' } }, control);
  assert.equal(stop.ok, true, JSON.stringify(stop));

  failed(await dispatch(env, draft), 'STOPPED');
  assert.equal(env.jira.writes.length, 0);

  const resume = await handleSafetyControl(ADMIN, { requestId: 'r2', idempotencyKey: nextKey(),
    targetRef: { kind: 'installation' }, input: { command: 'emergency_resume' }, expectedVersion: stop.data.version }, control);
  assert.equal(resume.ok, true, JSON.stringify(resume));
  const sent = await dispatch(env, draft);
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(env.jira.writes.length, 1);
});

test('pausing the project area blocks dispatch to its issues', async () => {
  const env = setup();
  const control = controlDeps(env.controls, { execution: fakeExecution({ work: [] }), clock: { now: () => T0 } });
  const paused = await handleSafetyControl(PAY_ADMIN, { requestId: 'r1', idempotencyKey: nextKey(),
    targetRef: { kind: 'area', area: { kind: 'project', projectId: 'PAY' } }, input: { command: 'pause' } }, control);
  assert.equal(paused.ok, true, JSON.stringify(paused));
  failed(await dispatch(env, commentDraft()), 'STOPPED');
  assert.equal(env.jira.writes.length, 0);
});

// ---- conversion over the personal workspace ----

const NOTE = 'PRIVATE NOTE: vendor pricing';
const META = [
  { id: 'summary', name: 'Summary', required: true, type: 'string' },
  { id: 'description', name: 'Description', required: false, type: 'text' }
];

async function conversionSetup() {
  const env = setup();
  const ws = createWorkspace({
    store: new InMemoryRecordStore(), clock: new WorkspaceClock('2026-12-17T00:00:00.000Z'),
    directory: fakeDirectory([]), runs: fakeRunControl(), ledger: new InMemoryDerivedLedger(),
    jira: { async workItems() { return { items: [], complete: true }; }, async canRead() { return true; } },
    requests: { async requestsFor() { return []; } }
  });
  const owner = { installationId: INSTALL, accountId: USER };
  const created = await ws.createTask(owner, { requestId: 'c1', idempotencyKey: nextKey(), input: {
    title: 'Prepare rollback checklist', description: 'Steps for PAY rollback', notes: NOTE,
    attachments: [{ id: 'att-1', name: 'contract.pdf', objectKey: 'obj-1' }]
  } });
  assert.equal(created.ok, true, JSON.stringify(created));
  const deps = {
    ...env.deps,
    tasks: createPrivateTaskReader(ws),
    linker: createPrivateTaskLinker(ws),
    createMeta: { async fields(_who, projectId, issueTypeId) { return projectId === 'PAY' && issueTypeId === '10001' ? META : null; } }
  };
  return { env, ws, owner, deps, taskId: created.data.id };
}

const MAPPING = { summary: { from: 'title' }, description: { from: 'description' } };

test('the private task reader returns only the owner\'s task and never maps notes or attachments', async () => {
  const { ws, deps, taskId } = await conversionSetup();
  assert.equal(await deps.tasks.read(INSTALL, OTHER, taskId), null);
  assert.equal(await deps.tasks.read('install-2', USER, taskId), null);
  const task = await deps.tasks.read(INSTALL, USER, taskId);
  assert.equal(task.ownerAccountId, USER);
  assert.deepEqual(task.notes, [NOTE]);
  assert.deepEqual(task.attachments, [{ id: 'att-1', name: 'contract.pdf' }]);
  assert.equal(task.jiraLink, null);

  failed(await previewConversion({ caller: caller(OTHER), taskId, projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING }, deps), 'NOT_AVAILABLE');
  const preview = await previewConversion({ caller: caller(), taskId, projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING }, deps);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.data.fields, { summary: 'Prepare rollback checklist', description: 'Steps for PAY rollback' });
  assert.deepEqual(preview.data.notIncluded, { notes: 1, attachments: 1, chats: 0, memory: 0 });
  assert.doesNotMatch(JSON.stringify(preview.data.fields), /PRIVATE NOTE|contract\.pdf/);

  // Another account cannot link the owner's task.
  assert.equal(await deps.linker.link(INSTALL, OTHER, taskId, task.version, { issueId: 'X', issueKey: 'PAY-9', conversionId: 'd' }), false);
  assert.equal((await ws.getTask({ installationId: INSTALL, accountId: USER }, { requestId: 'g', taskId })).data.jiraIssueId, null);
});

test('conversion creates the issue once as the owner and links the private task back exactly once', async () => {
  const { env, ws, owner, deps, taskId } = await conversionSetup();
  const preview = await previewConversion({ caller: caller(), taskId, projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING }, deps);
  const confirm = () => confirmConversion({
    caller: caller(), taskId, projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING,
    expectedVersion: preview.data.taskVersion, previewHash: preview.data.previewHash, confirmed: true, idempotencyKey: 'convert-1'
  }, deps);

  const first = await confirm();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.linked, true);
  assert.equal(env.jira.writes.length, 1);
  assert.equal(env.jira.writes[0].accountId, USER);
  assert.equal(env.jira.writes[0].payload.kind, 'create_issue');
  assert.doesNotMatch(JSON.stringify(env.jira.writes[0].payload), /PRIVATE NOTE|contract\.pdf/);
  assert.equal(env.policyCalls.at(-1).actionId, `convert:${taskId}`);

  const view = (await ws.getTask(owner, { requestId: 'g1', taskId })).data;
  assert.equal(view.jiraIssueId, first.data.issueId);
  assert.equal(view.jiraIssueKey, first.data.issueKey);
  assert.equal(view.notes, NOTE);

  const again = await confirm();
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.data.replayed, true);
  assert.equal(again.data.issueKey, first.data.issueKey);
  assert.equal(env.jira.writes.length, 1);

  const linked = await deps.tasks.read(INSTALL, USER, taskId);
  assert.deepEqual(linked.jiraLink, { issueId: first.data.issueId, issueKey: first.data.issueKey,
    conversionId: linked.jiraLink.conversionId });
  assert.match(linked.jiraLink.conversionId, /^dsp-/);
  assert.equal(linked.version, view.version);
});
