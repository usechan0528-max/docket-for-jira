import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalHandlers, verifyApprovedAction, claimApprovedAction, computeChangeHash
} from '../dist/domain/approvals/index.js';
import { HOUR, DAY, T0, MINA, JIN, ALEX, SORA, AGENT, PAY, OPS, layer } from './fixtures/policy-scenario.mjs';
import {
  INSTALL, minaUser, minaAgent, jinUser, alexUser, soraUser, harness, key, draft
} from './fixtures/approval-scenario.mjs';

const ok = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
const fail = (result, code) => {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code);
  assert.equal(typeof result.retryable, 'boolean');
  assert.equal(typeof result.safeMessage, 'string');
  return result;
};

function setup(options) {
  const h = harness(options);
  return { ...h, api: approvalHandlers(h.ports) };
}

async function approve(api, caller, view, extra = {}) {
  return api.decide(caller, { requestId: view.id, decision: 'approve', expectedVersion: view.version, idempotencyKey: key(), ...extra });
}

const withApprovers = (requirement, action = 'post_comment') =>
  ({ layers: [layer('proj', 'project', {}, { approvals: { [action]: requirement } })] });

// ---- one shared request ----

test('inbox, task detail and chat open the same request with diff, hash and expiry', async () => {
  const { api } = setup();
  const created = ok(await api.create(minaAgent, draft()));
  assert.match(created.id, /^apr-/);
  assert.equal(created.status, 'pending');
  assert.equal(created.executor.kind, 'ai');
  assert.equal(created.executor.agentId, AGENT);
  assert.equal(created.requesterId, MINA);
  assert.deepEqual(created.diff, [{ field: 'comment', before: null, after: 'Jin, please confirm the release approval.' }]);
  assert.match(created.changeHash, /^[0-9a-f]{64}$/);
  assert.equal(created.expiresAt, T0 + 24 * HOUR);
  assert.equal(created.target.sourceVersion, 'v1');
  assert.deepEqual(created.requirements.map(r => [r.id, r.mode, r.approvers]), [['default', 'single', [MINA]]]);

  const inbox = ok(await api.list(minaUser, { filter: 'awaiting_me' }));
  const task = ok(await api.list(minaUser, { taskId: 'task-7' }));
  const chat = ok(await api.list(minaUser, { conversationId: 'conv-3' }));
  const detail = ok(await api.get(minaUser, { requestId: created.id }));
  for (const view of [inbox.items[0], task.items[0], chat.items[0], detail]) {
    assert.equal(view.id, created.id);
    assert.equal(view.changeHash, created.changeHash);
  }
  assert.equal(inbox.total, 1);
});

test('change hash covers action, target, source version and the before/after content', () => {
  const base = { action: 'post_comment', target: { projectId: PAY, issueKey: 'PAY-142' }, sourceVersion: 'v1',
    before: { comment: null }, after: { comment: 'a' } };
  const h = computeChangeHash(base);
  assert.equal(h, computeChangeHash({ ...base, after: { comment: 'a' } }));
  assert.notEqual(h, computeChangeHash({ ...base, after: { comment: 'b' } }));
  assert.notEqual(h, computeChangeHash({ ...base, sourceVersion: 'v2' }));
  assert.notEqual(h, computeChangeHash({ ...base, action: 'create_issue' }));
});

test('creation follows the policy: locked, automatic and disabled actions do not create requests', async () => {
  const { api, store } = setup({ layers: [layer('team', 'team', { transition: 'disabled' })] });
  fail(await api.create(minaAgent, draft({ action: 'delete_issue' })), 'ACTION_FORBIDDEN');
  fail(await api.create(minaAgent, draft({ action: 'analyze' })), 'APPROVAL_NOT_REQUIRED');
  fail(await api.create(minaAgent, draft({ action: 'transition' })), 'DISABLED');
  fail(await api.create(minaAgent, draft({ unexpected: true })), 'INVALID_INPUT');
  assert.equal((await store.list(INSTALL)).length, 0);
});

test('creation is idempotent per requester key', async () => {
  const { api, store } = setup();
  const d = draft();
  const a = ok(await api.create(minaAgent, d));
  const b = ok(await api.create(minaAgent, d));
  assert.equal(a.id, b.id);
  fail(await api.create(minaAgent, { ...d, reason: 'Different' }), 'IDEMPOTENCY_CONFLICT');
  assert.equal((await store.list(INSTALL)).length, 1);
});

test('creation hides targets the caller cannot read', async () => {
  const { api, noView } = setup();
  noView.add(`${MINA}|PAY-142`);
  fail(await api.create(minaAgent, draft()), 'NOT_AVAILABLE');
});

// ---- expiry boundaries ----

for (const [action, ttl, label] of [
  ['post_comment', 24 * HOUR, '24h'], ['change_assignee', 12 * HOUR, '12h'],
  ['transition', 4 * HOUR, '4h'], ['save_memory', 7 * DAY, '7d']
]) {
  test(`${action} approval expires exactly at ${label}`, async () => {
    const { api, clock } = setup();
    const early = ok(await api.create(minaAgent, draft({ action })));
    const late = ok(await api.create(minaAgent, draft({ action })));
    assert.equal(early.expiresAt, T0 + ttl);
    clock.set(T0 + ttl - 1);
    assert.equal(ok(await approve(api, minaUser, early)).status, 'approved');
    clock.set(T0 + ttl);
    fail(await approve(api, minaUser, late), 'APPROVAL_EXPIRED');
    const after = ok(await api.get(minaUser, { requestId: late.id }));
    assert.equal(after.status, 'expired');
  });
}

test('expireDue sweeps open requests past expiry and the view reports expiry without writes', async () => {
  const { api, clock, store } = setup();
  const a = ok(await api.create(minaAgent, draft({ action: 'transition' })));
  ok(await api.create(minaAgent, draft({ action: 'post_comment' })));
  clock.set(T0 + 4 * HOUR);
  assert.equal(ok(await api.get(minaUser, { requestId: a.id })).status, 'expired');
  assert.equal((await store.read(INSTALL, a.id)).status, 'pending');
  assert.equal(await api.expireDue(INSTALL), 1);
  assert.equal((await store.read(INSTALL, a.id)).status, 'expired');
});

// ---- approval modes ----

test('single approval completes with the one approver', async () => {
  const { api } = setup();
  const v = ok(await api.create(minaAgent, draft()));
  const done = ok(await approve(api, minaUser, v));
  assert.equal(done.status, 'approved');
  assert.deepEqual(done.requirements[0].approvedBy, [MINA]);
});

test('all approvers must approve', async () => {
  const { api } = setup(withApprovers({ id: 'qa', mode: 'all', approvers: [JIN, ALEX] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, jinUser, v));
  assert.equal(v.status, 'pending');
  assert.deepEqual(v.requirements.find(r => r.id === 'qa').awaiting, [ALEX]);
  v = ok(await approve(api, alexUser, v));
  assert.equal(v.status, 'approved');
});

test('any one approver is enough', async () => {
  const { api } = setup(withApprovers({ id: 'lead', mode: 'any', approvers: [JIN, ALEX] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, alexUser, v));
  assert.equal(v.status, 'approved');
  fail(await approve(api, jinUser, v), 'INVALID_STATE');
});

test('sequential approval asks the next person only after the previous step', async () => {
  const { api } = setup(withApprovers({ id: 'chain', mode: 'sequential', approvers: [JIN, ALEX] }));
  let v = ok(await api.create(minaAgent, draft()));
  assert.deepEqual(v.requirements.find(r => r.id === 'chain').awaiting, [JIN]);
  assert.equal(ok(await api.list(alexUser, { filter: 'awaiting_me' })).total, 0);
  fail(await approve(api, alexUser, v), 'NOT_YOUR_TURN');
  v = ok(await approve(api, jinUser, v));
  assert.deepEqual(v.requirements.find(r => r.id === 'chain').awaiting, [ALEX]);
  assert.equal(ok(await api.list(alexUser, { filter: 'awaiting_me' })).total, 1);
  v = ok(await approve(api, alexUser, v));
  assert.equal(v.status, 'pending');
  v = ok(await approve(api, minaUser, v));
  assert.equal(v.status, 'approved');
});

test('B-006: a group vote never substitutes for the requester confirmation', async () => {
  for (const mode of ['all', 'any', 'sequential']) {
    const { api, ports } = setup(withApprovers({ id: 'group', mode, approvers: [MINA, ALEX] }));
    let v = ok(await api.create(minaAgent, draft()));
    const group = () => v.requirements.find(r => r.id === 'group');
    const requester = () => v.requirements.find(r => r.id === 'default');
    const verify = () => verifyApprovedAction(ports, { installationId: INSTALL, approvalId: v.id,
      actionHash: v.changeHash, actorId: MINA, targetVersion: 'v1', now: T0 });

    const first = await approve(api, alexUser, v);
    if (mode === 'sequential') {
      fail(first, 'NOT_YOUR_TURN');
      v = ok(await api.get(minaUser, { requestId: v.id }));
      assert.deepEqual(group().approvedBy, []);
    } else {
      v = ok(first);
      assert.deepEqual(group().approvedBy, [ALEX]);
    }
    assert.equal(group().satisfied, mode === 'any');
    assert.deepEqual(group().awaiting, mode === 'any' ? [] : [MINA]);
    assert.equal(requester().satisfied, false);
    assert.deepEqual(requester().awaiting, [MINA]);
    assert.equal(v.status, 'pending');
    fail(await verify(), 'NOT_APPROVED');

    v = ok(await approve(api, minaUser, v));
    assert.equal(requester().satisfied, true);
    if (mode === 'sequential') {
      assert.equal(v.status, 'pending');
      assert.deepEqual(group().awaiting, [ALEX]);
      fail(await verify(), 'NOT_APPROVED');
      v = ok(await approve(api, alexUser, v));
    }
    assert.equal(group().satisfied, true);
    assert.deepEqual(group().approvedBy, mode === 'any' ? [ALEX] : mode === 'all' ? [ALEX, MINA] : [MINA, ALEX]);
    assert.equal(v.status, 'approved');
    ok(await verify());
  }
});

test('an approver cannot approve twice', async () => {
  const { api } = setup(withApprovers({ id: 'qa', mode: 'all', approvers: [JIN, ALEX] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, jinUser, v));
  fail(await approve(api, jinUser, v), 'ALREADY_DECIDED');
});

// ---- reject, request changes, cancel ----

test('reject closes the request', async () => {
  const { api } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  const v = ok(await api.create(minaAgent, draft()));
  const r = ok(await api.decide(jinUser, { requestId: v.id, decision: 'reject', expectedVersion: v.version, idempotencyKey: key(), comment: 'Wrong issue' }));
  assert.equal(r.status, 'rejected');
  fail(await approve(api, minaUser, r), 'INVALID_STATE');
});

test('request changes then revision creates a new hash and invalidates earlier approvals', async () => {
  const { api, ports } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, minaUser, v));
  const oldHash = v.changeHash;
  v = ok(await api.decide(jinUser, { requestId: v.id, decision: 'request_changes', expectedVersion: v.version, idempotencyKey: key(), comment: 'Mention QA' }));
  assert.equal(v.status, 'changes_requested');
  fail(await approve(api, jinUser, v), 'INVALID_STATE');
  v = ok(await api.revise(minaAgent, { requestId: v.id, expectedVersion: v.version, idempotencyKey: key(),
    after: { comment: 'Jin, please confirm the release approval after QA.' } }));
  assert.equal(v.status, 'pending');
  assert.equal(v.revision, 2);
  assert.notEqual(v.changeHash, oldHash);
  assert.deepEqual(v.requirements.find(r => r.id === 'default').approvedBy, []);
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, jinUser, v));
  assert.equal(v.status, 'approved');
  const stale = await verifyApprovedAction(ports, { installationId: INSTALL, approvalId: v.id, actionHash: oldHash,
    actorId: MINA, targetVersion: 'v1', now: T0 });
  assert.equal(stale.code, 'HASH_MISMATCH');
});

test('only the requester cancels', async () => {
  const { api } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  const v = ok(await api.create(minaAgent, draft()));
  fail(await api.cancel(jinUser, { requestId: v.id, expectedVersion: v.version, idempotencyKey: key() }), 'NOT_AUTHORIZED');
  const c = ok(await api.cancel(minaUser, { requestId: v.id, expectedVersion: v.version, idempotencyKey: key(), reason: 'No longer needed' }));
  assert.equal(c.status, 'cancelled');
  fail(await approve(api, jinUser, c), 'INVALID_STATE');
});

// ---- invalidation ----

test('replacing an approver invalidates every earlier approval', async () => {
  const { api, ports } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, jinUser, v));
  assert.equal(v.status, 'approved');
  fail(await api.replaceApprover(jinUser, { requestId: v.id, requirementId: 'lead', from: JIN, to: SORA,
    expectedVersion: v.version, idempotencyKey: key() }), 'NOT_AUTHORIZED');
  fail(await api.replaceApprover(minaUser, { requestId: v.id, requirementId: 'default', from: MINA, to: SORA,
    expectedVersion: v.version, idempotencyKey: key() }), 'INVALID_INPUT');
  v = ok(await api.replaceApprover(minaUser, { requestId: v.id, requirementId: 'lead', from: JIN, to: SORA,
    expectedVersion: v.version, idempotencyKey: key() }));
  assert.equal(v.status, 'pending');
  assert.ok(v.requirements.every(r => r.approvedBy.length === 0));
  const verify = await verifyApprovedAction(ports, { installationId: INSTALL, approvalId: v.id, actionHash: v.changeHash,
    actorId: MINA, targetVersion: 'v1', now: T0 });
  assert.equal(verify.code, 'NOT_APPROVED');
  fail(await approve(api, jinUser, v), 'NOT_AVAILABLE');
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, soraUser, v));
  assert.equal(v.status, 'approved');
});

test('a changed Jira target supersedes the request at decision time', async () => {
  const { api, versions } = setup();
  const v = ok(await api.create(minaAgent, draft()));
  versions.set('PAY-142', 'v2');
  fail(await approve(api, minaUser, v), 'TARGET_CHANGED');
  assert.equal(ok(await api.get(minaUser, { requestId: v.id })).status, 'superseded');
});

test('decision re-checks approver eligibility, executor permission and current policy', async () => {
  const { api, ineligible, noJira, policyState } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  const v = ok(await api.create(minaAgent, draft()));
  ineligible.add(JIN);
  fail(await approve(api, jinUser, v), 'APPROVER_NOT_ELIGIBLE');
  ineligible.delete(JIN);
  noJira.add(`${MINA}|post_comment`);
  fail(await approve(api, jinUser, v), 'JIRA_PERMISSION_DENIED');
  noJira.clear();
  policyState.layers = [layer('team', 'team', { post_comment: 'disabled' })];
  fail(await approve(api, jinUser, v), 'DISABLED');
  const still = ok(await api.get(minaUser, { requestId: v.id }));
  assert.equal(still.status, 'pending');
  assert.equal(still.version, v.version);
});

// ---- no approval on behalf ----

test('AI and payload-supplied identities cannot approve', async () => {
  const { api } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  const v = ok(await api.create(minaAgent, draft()));
  fail(await approve(api, minaAgent, v), 'AI_CANNOT_APPROVE');
  fail(await approve(api, jinUser, v, { approverId: MINA }), 'INVALID_INPUT');
  fail(await approve(api, alexUser, v), 'NOT_AVAILABLE');
  fail(await api.decide(jinUser, { requestId: v.id, decision: 'approve', expectedVersion: v.version }), 'INVALID_INPUT');
});

// ---- concurrency and idempotency ----

test('decisions are idempotent and version-checked', async () => {
  const { api } = setup(withApprovers({ id: 'qa', mode: 'all', approvers: [JIN, ALEX] }));
  const v = ok(await api.create(minaAgent, draft()));
  const payload = { requestId: v.id, decision: 'approve', expectedVersion: v.version, idempotencyKey: key() };
  const first = ok(await api.decide(jinUser, payload));
  const replay = ok(await api.decide(jinUser, payload));
  assert.equal(replay.version, first.version);
  assert.equal(replay.history.filter(h => h.kind === 'approved').length, 1);
  fail(await api.decide(jinUser, { ...payload, decision: 'reject' }), 'IDEMPOTENCY_CONFLICT');
  const stale = fail(await approve(api, alexUser, v), 'VERSION_CONFLICT');
  assert.equal(stale.retryable, true);
});

test('concurrent decisions on the same version commit only once', async () => {
  const { api } = setup(withApprovers({ id: 'qa', mode: 'all', approvers: [JIN, ALEX] }));
  const v = ok(await api.create(minaAgent, draft()));
  const results = await Promise.all([approve(api, jinUser, v), approve(api, alexUser, v)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT');
});

// ---- bulk ----

const labelDraft = (issueKey, projectId = PAY, extra = {}) => draft({
  action: 'change_label', target: { projectId, issueKey }, risk: 'low',
  before: { labels: ['release'] }, after: { labels: ['release', 'qa-ready'] }, ...extra
});

test('bulk approval is limited to low-risk label changes in one project and re-checks each item', async () => {
  const { api, versions } = setup();
  const a = ok(await api.create(minaAgent, labelDraft('PAY-142')));
  const b = ok(await api.create(minaAgent, labelDraft('PAY-150')));
  const c = ok(await api.create(minaAgent, labelDraft('PAY-151')));
  versions.set('PAY-150', 'v9');
  const out = ok(await api.bulkApprove(minaUser, { idempotencyKey: key(),
    items: [a, b, c].map(v => ({ requestId: v.id, expectedVersion: v.version })) }));
  assert.deepEqual(out.results.map(r => [r.requestId, r.ok, r.ok ? r.status : r.code]),
    [[a.id, true, 'approved'], [b.id, false, 'TARGET_CHANGED'], [c.id, true, 'approved']]);
});

test('bulk approval rejects mixed projects, other actions and higher risk without changes', async () => {
  const { api, store } = setup();
  const a = ok(await api.create(minaAgent, labelDraft('PAY-142')));
  const other = ok(await api.create(minaAgent, labelDraft('OPS-1', OPS)));
  const comment = ok(await api.create(minaAgent, draft()));
  const risky = ok(await api.create(minaAgent, labelDraft('PAY-151', PAY, { risk: 'high' })));
  for (const pair of [[a, other], [a, comment], [a, risky]]) {
    fail(await api.bulkApprove(minaUser, { idempotencyKey: key(),
      items: pair.map(v => ({ requestId: v.id, expectedVersion: v.version })) }), 'BULK_NOT_ALLOWED');
  }
  assert.ok((await store.list(INSTALL)).every(r => r.status === 'pending'));
  const many = Array.from({ length: 21 }, (_, i) => ({ requestId: `apr-${i}`, expectedVersion: 1 }));
  fail(await api.bulkApprove(minaUser, { idempotencyKey: key(), items: many }), 'INVALID_INPUT');
  fail(await api.bulkApprove(minaAgent, { idempotencyKey: key(), items: [{ requestId: a.id, expectedVersion: a.version }] }), 'AI_CANNOT_APPROVE');
});

// ---- access filtering ----

test('lists and counts drop requests whose issue the caller can no longer read', async () => {
  const { api, noView } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  const v = ok(await api.create(minaAgent, draft()));
  assert.equal(ok(await api.list(jinUser, { filter: 'awaiting_me' })).total, 1);
  noView.add(`${JIN}|PAY-142`);
  const list = ok(await api.list(jinUser, { filter: 'all' }));
  assert.deepEqual([list.total, list.items.length], [0, 0]);
  fail(await api.get(jinUser, { requestId: v.id }), 'NOT_AVAILABLE');
  fail(await approve(api, jinUser, v), 'NOT_AVAILABLE');
  fail(await api.get(alexUser, { requestId: v.id }), 'NOT_AVAILABLE');
});

test('history lists every decision newest first', async () => {
  const { api } = setup(withApprovers({ id: 'lead', mode: 'single', approvers: [JIN] }));
  let v = ok(await api.create(minaAgent, draft()));
  v = ok(await approve(api, minaUser, v));
  v = ok(await approve(api, jinUser, v));
  assert.deepEqual(v.history.map(h => [h.kind, h.actorId]), [['approved', JIN], ['approved', MINA], ['created', MINA]]);
  assert.ok(v.history.every(h => typeof h.at === 'number' && h.revision === 1));
});

// ---- verifier for the Jira action lane ----

async function approved(h) {
  let v = ok(await h.api.create(minaAgent, draft()));
  v = ok(await approve(h.api, minaUser, v));
  return v;
}

test('verifyApprovedAction accepts only the approved hash, executor, target version and validity', async () => {
  const h = setup();
  const v = await approved(h);
  const input = { installationId: INSTALL, approvalId: v.id, actionHash: v.changeHash, actorId: MINA, targetVersion: 'v1', now: T0 + HOUR };
  const good = await verifyApprovedAction(h.ports, input);
  assert.equal(good.ok, true);
  assert.equal(good.value.approvalId, v.id);
  assert.equal(good.value.action, 'post_comment');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, actionHash: 'x' })).code, 'HASH_MISMATCH');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, actorId: JIN })).code, 'ACTOR_MISMATCH');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, targetVersion: 'v2' })).code, 'TARGET_CHANGED');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, now: T0 + 24 * HOUR })).code, 'APPROVAL_EXPIRED');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, approvalId: 'nope' })).code, 'NOT_AVAILABLE');
  assert.equal((await verifyApprovedAction(h.ports, { ...input, installationId: 'other' })).code, 'NOT_AVAILABLE');
  const pending = ok(await h.api.create(minaAgent, draft()));
  assert.equal((await verifyApprovedAction(h.ports, { ...input, approvalId: pending.id, actionHash: pending.changeHash })).code, 'NOT_APPROVED');
});

test('claimApprovedAction lets exactly one worker claim and re-checks permission and policy', async () => {
  const h = setup();
  const v = await approved(h);
  const input = { installationId: INSTALL, approvalId: v.id, actionHash: v.changeHash, actorId: MINA, targetVersion: 'v1', now: T0 + HOUR };
  h.noJira.add(`${MINA}|post_comment`);
  assert.equal((await claimApprovedAction(h.ports, { ...input, claimKey: 'w1' })).code, 'JIRA_PERMISSION_DENIED');
  h.noJira.clear();
  h.versions.set('PAY-142', 'v2');
  assert.equal((await claimApprovedAction(h.ports, { ...input, claimKey: 'w1' })).code, 'TARGET_CHANGED');
  h.versions.set('PAY-142', 'v1');
  const [x, y] = await Promise.all([
    claimApprovedAction(h.ports, { ...input, claimKey: 'w1' }),
    claimApprovedAction(h.ports, { ...input, claimKey: 'w2' })
  ]);
  assert.equal([x, y].filter(r => r.ok).length, 1);
  const winner = x.ok ? 'w1' : 'w2';
  assert.equal((await claimApprovedAction(h.ports, { ...input, claimKey: winner })).ok, true);
  assert.equal((await claimApprovedAction(h.ports, { ...input, claimKey: 'w3' })).code, 'ALREADY_CLAIMED');
  assert.equal((await verifyApprovedAction(h.ports, input)).code, 'ALREADY_CLAIMED');
  assert.equal((await claimApprovedAction(h.ports, { ...input, claimKey: winner, now: T0 + 24 * HOUR })).code, 'APPROVAL_EXPIRED');
  const after = ok(await h.api.get(minaUser, { requestId: v.id }));
  assert.equal(after.claimed, true);
  fail(await h.api.cancel(minaUser, { requestId: v.id, expectedVersion: after.version, idempotencyKey: key() }), 'INVALID_STATE');
});
