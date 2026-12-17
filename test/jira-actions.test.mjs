import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeAction, reconcileAction, hashPayload, sha256Hex, targetOf, verifyAppAuthored,
  followUpEligibility, createFollowUpDraft, editFollowUpDraft, checkFollowUp, followUpView,
  handleConfirmAction, handleReconcileAction, handleFollowUpCopy, handleFollowUpPost
} from '../dist/domain/actions/index.js';
import { analyzeIssue } from '../dist/domain/requests/index.js';
import {
  fakeJira, memoryStore, fakeApprovals, fakePolicy, fakeSafety, fakeClock, caller, sourcesFromJira, USER, OTHER
} from './fixtures/fake-jira.mjs';
import {
  MINA, ALEX, JIN, at, comment, issue, C1, C2, C3, C5, SCRIPT, scriptedModel, fakeBudget, POLICY, deps as engineDeps
} from './fixtures/request-scenario.mjs';

function setup(options = {}) {
  const jira = fakeJira(options.jira);
  jira.addIssue('PAY-142', { key: 'PAY-142', version: 7 });
  jira.addProject('PAY');
  const store = memoryStore();
  const approvals = fakeApprovals();
  const policy = fakePolicy(options.modes ?? {}, options.fallback);
  const safety = fakeSafety(options.safety);
  const clock = fakeClock();
  const deps = { jira: jira.gateway, store, approvals, policy, safety, clock };
  return { jira, store, approvals, policy, safety, clock, deps };
}

function draftFor(payload, extra = {}) {
  return {
    actionId: extra.actionId ?? 'act-1',
    installationId: 'install-1',
    ownerAccountId: extra.owner ?? USER,
    draftVersion: extra.draftVersion ?? 1,
    payload,
    payloadHash: hashPayload(payload),
    sourceVersion: extra.sourceVersion === undefined ? '7' : extra.sourceVersion,
    proposedBy: extra.proposedBy ?? 'user'
  };
}

const commentPayload = (body = 'Jin, could you confirm the PAY-142 release approval?') =>
  ({ kind: 'comment', issueId: 'PAY-142', body });

function confirm(draft, key = 'idem-1', extra = {}) {
  return { confirmed: true, payloadHash: draft.payloadHash, draftVersion: draft.draftVersion, idempotencyKey: key, ...extra };
}

async function approvedComment(env, options = {}) {
  const draft = draftFor(commentPayload(options.body), options);
  env.approvals.grant(draft.actionId, draft.draftVersion, draft.payloadHash);
  return draft;
}

test('posts a confirmed and approved comment once, as the user, with a dispatch marker', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(result.ok, true);
  assert.equal(result.data.status, 'succeeded');
  assert.equal(env.jira.writes.length, 1);
  const [write] = env.jira.writes;
  assert.equal(write.accountId, USER);
  assert.equal(write.marker.dispatchId, result.data.dispatchId);
  assert.match(result.data.dispatchId, /^dsp-/);
  assert.equal(env.jira.issues.get('PAY-142').comments.length, 1);
  assert.equal(result.data.resultId, env.jira.issues.get('PAY-142').comments[0].id);
  // The approval was checked against the exact payload hash and draft version.
  assert.equal(env.approvals.calls[0].payloadHash, draft.payloadHash);
  assert.equal(env.approvals.calls[0].draftVersion, 1);
});

test('content hashes are canonical SHA-256', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  assert.notEqual(sha256Hex('배포'), sha256Hex('배포 '));
  assert.equal(hashPayload({ kind: 'comment', issueId: 'X', body: 'a' }),
    hashPayload({ body: 'a', issueId: 'X', kind: 'comment' }));
});

test('a worker that died mid-send leaves an unknown result that is reconciled, not resent', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  let release;
  const original = env.jira.gateway.asUser.bind(env.jira.gateway);
  env.jira.gateway.asUser = user => {
    const client = original(user);
    return client && { ...client, async write(payload, marker) {
      await new Promise(resolve => { release = resolve; });
      return client.write(payload, marker);
    } };
  };
  const pending = executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'k2') }, env.deps)).code,
    'IN_PROGRESS');
  env.clock.advance(3 * 60_000);
  assert.equal((await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'k3') }, env.deps)).code,
    'WRITE_UNKNOWN');
  release();
  await pending;
  assert.equal(env.jira.writes.length, 1);
});

test('a double click with the same idempotency key produces one write and replays the result', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  const input = { caller: caller(), draft, confirmation: confirm(draft) };
  const [a, b] = await Promise.all([executeAction(input, env.deps), executeAction(input, env.deps)]);
  assert.equal(env.jira.writes.length, 1);
  const codes = [a, b].map(r => r.ok ? 'ok' : r.code).sort();
  assert.ok(codes.includes('ok'));
  assert.ok(codes.every(code => code === 'ok' || code === 'IN_PROGRESS'), codes.join());
  const again = await executeAction(input, env.deps);
  assert.equal(again.ok, true);
  assert.equal(again.data.replayed, true);
  assert.equal(env.jira.writes.length, 1);
});

test('A10: two windows post concurrently, the response is lost, reconcile recovers without resending', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  env.jira.loseNextResponses(1);
  const [a, b] = await Promise.all([
    executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'window-a') }, env.deps),
    executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'window-b') }, env.deps)
  ]);
  assert.equal(env.jira.writes.length, 1);
  assert.equal(env.jira.issues.get('PAY-142').comments.length, 1);
  const codes = [a, b].map(r => r.code).sort();
  assert.deepEqual(codes, ['IN_PROGRESS', 'WRITE_UNKNOWN']);
  const unknown = [a, b].find(r => r.code === 'WRITE_UNKNOWN');
  assert.equal(unknown.retryable, false);

  // Neither window may resend while the result is unknown.
  const retry = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'window-c') }, env.deps);
  assert.equal(retry.code, 'WRITE_UNKNOWN');
  const sameKey = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'window-a') }, env.deps);
  assert.equal(sameKey.ok, false);
  assert.equal(env.jira.writes.length, 1);

  const reconciled = await reconcileAction({ caller: caller(), actionId: draft.actionId, target: targetOf(draft.payload),
    draftVersion: 1 }, env.deps);
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.data.status, 'succeeded');
  assert.equal(reconciled.data.resultId, env.jira.issues.get('PAY-142').comments[0].id);
  const after = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'window-d') }, env.deps);
  assert.equal(after.ok, true);
  assert.equal(after.data.replayed, true);
  assert.equal(env.jira.writes.length, 1);
});

test('reconcile that finds nothing keeps the result unknown and never resends', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  // A write that throws before Jira commits: the outcome is still unknown to us.
  env.jira.gateway.asUser = (original => user => {
    const client = original(user);
    return client && { ...client, async write() { env.jira.writes.push({ lost: true }); throw new Error('timeout'); } };
  })(env.jira.gateway.asUser.bind(env.jira.gateway));
  const first = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(first.code, 'WRITE_UNKNOWN');
  const reconciled = await reconcileAction({ caller: caller(), actionId: draft.actionId, target: targetOf(draft.payload),
    draftVersion: 1 }, env.deps);
  assert.equal(reconciled.code, 'WRITE_UNKNOWN');
  assert.match(reconciled.safeMessage, /copy/i);
  const retry = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'idem-2') }, env.deps);
  assert.equal(retry.code, 'WRITE_UNKNOWN');
  assert.equal(env.jira.writes.length, 1);
});

test('only an explicit failure allows a new confirmation', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  env.jira.failNext('rejected');
  const failed = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(failed.code, 'WRITE_FAILED');
  assert.equal(env.jira.issues.get('PAY-142').comments.length, 0);
  // Replaying the same key returns the recorded failure without another write.
  const replay = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(replay.code, 'WRITE_FAILED');
  assert.equal(env.jira.writes.length, 1);
  const retried = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'idem-2') }, env.deps);
  assert.equal(retried.ok, true);
  assert.equal(env.jira.writes.length, 2);
  assert.equal(env.jira.issues.get('PAY-142').comments.length, 1);
  assert.notEqual(env.jira.writes[0].marker.dispatchId, env.jira.writes[1].marker.dispatchId);
});

test('the same idempotency key with a different body is rejected', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  const other = draftFor(commentPayload('Different text'), { draftVersion: 2 });
  env.approvals.grant(other.actionId, 2, other.payloadHash);
  const result = await executeAction({ caller: caller(), draft: other, confirmation: confirm(other) }, env.deps);
  assert.equal(result.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(env.jira.writes.length, 1);
});

test('confirmation, draft version and content hash are checked before any write', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  const cases = [
    [{ ...confirm(draft), confirmed: false }, 'CONFIRMATION_REQUIRED'],
    [{ ...confirm(draft), payloadHash: hashPayload(commentPayload('edited')) }, 'VERSION_CONFLICT'],
    [{ ...confirm(draft), draftVersion: 0 }, 'VERSION_CONFLICT']
  ];
  for (const [confirmation, code] of cases) {
    const result = await executeAction({ caller: caller(), draft, confirmation }, env.deps);
    assert.equal(result.code, code);
  }
  // A draft whose stored hash no longer matches its payload is treated as tampered.
  const tampered = { ...draft, payload: commentPayload('tampered') };
  const result = await executeAction({ caller: caller(), draft: tampered, confirmation: confirm(draft) }, env.deps);
  assert.equal(result.code, 'VERSION_CONFLICT');
  assert.equal(env.jira.writes.length, 0);
});

test('missing, expired or mismatched approval blocks the write; automatic policy skips the verifier', async () => {
  const env = setup();
  const draft = draftFor(commentPayload());
  const missing = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(missing.code, 'APPROVAL_REQUIRED');
  env.approvals.grant(draft.actionId, 1, draft.payloadHash, '2026-12-17T00:30:00.000Z');
  const expired = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'k2') }, env.deps);
  assert.equal(expired.code, 'APPROVAL_REQUIRED');
  env.approvals.grant(draft.actionId, 1, 'other-hash');
  const mismatch = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, 'k3') }, env.deps);
  assert.equal(mismatch.code, 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);

  const auto = setup({ modes: { comment: 'automatic' } });
  const ok = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, auto.deps);
  assert.equal(ok.ok, true);
  assert.equal(auto.approvals.calls.length, 0);
});

test('A09-style change: a target edited after the draft blocks the write', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  env.jira.touch('PAY-142');
  const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(result.code, 'VERSION_CONFLICT');
  assert.equal(result.retryable, false);
  assert.equal(env.jira.writes.length, 0);
  // Nothing was sent, so a fresh draft may be confirmed later.
  const fresh = await approvedComment(env, { draftVersion: 2, sourceVersion: '8' });
  const ok = await executeAction({ caller: caller(), draft: fresh, confirmation: confirm(fresh, 'idem-2') }, env.deps);
  assert.equal(ok.ok, true);
});

test('revoked or unknown Jira permission and lost issue access block the write', async () => {
  for (const value of [false, null]) {
    const env = setup();
    const draft = await approvedComment(env);
    env.jira.setPermission(USER, 'comment', { type: 'issue', issueId: 'PAY-142' }, value);
    const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
    assert.equal(result.code, 'NOT_PERMITTED');
    assert.equal(env.jira.writes.length, 0);
  }
  const env = setup();
  const draft = await approvedComment(env);
  env.jira.hide(USER, { type: 'issue', issueId: 'PAY-142' });
  const hidden = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(hidden.code, 'NOT_AVAILABLE');
  assert.equal(env.jira.writes.length, 0);
});

test('without a user context the action is held and never falls back to the app identity', async () => {
  const env = setup({ jira: { noContext: [USER] } });
  const draft = await approvedComment(env);
  const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(result.code, 'USER_CONTEXT_REQUIRED');
  assert.equal(env.jira.writes.length, 0);
  assert.equal('asApp' in env.jira.gateway, false);
  const missing = await executeAction({ caller: { installationId: 'install-1', accountId: '', actor: 'user' }, draft,
    confirmation: confirm(draft) }, env.deps);
  assert.equal(missing.code, 'USER_CONTEXT_REQUIRED');
});

test('stop and change-volume limits hold writes', async () => {
  const stopped = setup({ safety: { stopped: true } });
  const draft = await approvedComment(stopped);
  const held = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, stopped.deps);
  assert.equal(held.code, 'STOPPED');
  assert.equal(held.retryable, true);
  assert.equal(stopped.jira.writes.length, 0);

  const limited = setup({ safety: { limit: 1 }, modes: { priority: 'automatic', due_date: 'automatic' } });
  const first = draftFor({ kind: 'priority', issueId: 'PAY-142', priorityId: 'High' }, { actionId: 'p1' });
  const second = draftFor({ kind: 'due_date', issueId: 'PAY-142', dueDate: '2026-12-20' },
    { actionId: 'd1', sourceVersion: '8' });
  assert.equal((await executeAction({ caller: caller(), draft: first, confirmation: confirm(first, 'k1') },
    limited.deps)).ok, true);
  const over = await executeAction({ caller: caller(), draft: second, confirmation: confirm(second, 'k2') }, limited.deps);
  assert.equal(over.code, 'LIMIT_REACHED');
  assert.equal(limited.jira.writes.length, 1);
  // After the stop is lifted the held action can run; nothing was sent while held.
  stopped.safety.state.stopped = false;
  const resumed = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, stopped.deps);
  assert.equal(resumed.ok, true);
});

test('AI cannot delete, change permissions or approve, and an agent caller cannot write', async () => {
  const env = setup({ fallback: 'automatic' });
  for (const payload of [
    { kind: 'delete_issue', issueId: 'PAY-142' },
    { kind: 'delete_comment', issueId: 'PAY-142', commentId: 'x' },
    { kind: 'set_permission', projectId: 'PAY' },
    { kind: 'approve', requestId: 'PAY-142/C1#2' }
  ]) {
    const draft = draftFor(payload);
    const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
    assert.equal(result.code, 'NOT_PERMITTED', payload.kind);
  }
  const draft = draftFor(commentPayload(), { proposedBy: 'agent' });
  const agent = await executeAction({ caller: caller(USER, { actor: 'agent' }), draft, confirmation: confirm(draft) },
    env.deps);
  assert.equal(agent.code, 'NOT_PERMITTED');
  assert.equal(env.jira.writes.length, 0);
  // An agent-proposed draft still needs the user's own confirmation and then runs as the user.
  const userRun = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(userRun.ok, true);
  assert.equal(env.jira.writes[0].accountId, USER);
});

test('a draft owned by another user or installation is not available', async () => {
  const env = setup();
  const draft = await approvedComment(env, { owner: OTHER });
  const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft) }, env.deps);
  assert.equal(result.code, 'NOT_AVAILABLE');
  const foreign = await executeAction({ caller: caller(USER, { installationId: 'install-2' }),
    draft: { ...draft, ownerAccountId: USER }, confirmation: confirm(draft) }, env.deps);
  assert.equal(foreign.code, 'NOT_AVAILABLE');
  assert.equal(env.jira.writes.length, 0);
});

test('assignee, priority, due date, transition and create adapters write once as the user', async () => {
  const env = setup({ fallback: 'automatic' });
  const payloads = [
    [{ kind: 'assignee', issueId: 'PAY-142', accountId: 'j' }, '7'],
    [{ kind: 'priority', issueId: 'PAY-142', priorityId: 'High' }, '8'],
    [{ kind: 'due_date', issueId: 'PAY-142', dueDate: '2026-12-24' }, '9'],
    [{ kind: 'transition', issueId: 'PAY-142', transitionId: '31' }, '10'],
    [{ kind: 'create_issue', projectId: 'PAY', issueTypeId: '10001', fields: { summary: 'Follow up' } }, null]
  ];
  let n = 0;
  for (const [payload, sourceVersion] of payloads) {
    n += 1;
    const draft = draftFor(payload, { actionId: `a${n}`, sourceVersion });
    const result = await executeAction({ caller: caller(), draft, confirmation: confirm(draft, `k${n}`) }, env.deps);
    assert.equal(result.ok, true, `${payload.kind}: ${result.code}`);
  }
  assert.equal(env.jira.writes.length, 5);
  assert.ok(env.jira.writes.every(w => w.accountId === USER && w.marker.dispatchId));
  const fields = env.jira.issues.get('PAY-142').fields;
  assert.deepEqual([fields.assignee, fields.priority, fields.dueDate, fields.status], ['j', 'High', '2026-12-24', '31']);
  assert.equal(env.jira.projects.get('PAY').created.length, 1);

  const unavailable = draftFor({ kind: 'transition', issueId: 'PAY-142', transitionId: '99' }, { actionId: 't9', sourceVersion: '11' });
  const blocked = await executeAction({ caller: caller(), draft: unavailable, confirmation: confirm(unavailable, 'k9') }, env.deps);
  assert.equal(blocked.code, 'VERSION_CONFLICT');
  const badType = draftFor({ kind: 'create_issue', projectId: 'PAY', issueTypeId: '999', fields: { summary: 'x' } },
    { actionId: 'c9', sourceVersion: null });
  assert.equal((await executeAction({ caller: caller(), draft: badType, confirmation: confirm(badType, 'k10') }, env.deps)).code,
    'VERSION_CONFLICT');
  const invalid = draftFor({ kind: 'due_date', issueId: 'PAY-142', dueDate: '24/12/2026' }, { actionId: 'd9' });
  assert.equal((await executeAction({ caller: caller(), draft: invalid, confirmation: confirm(invalid, 'k11') }, env.deps)).code,
    'INVALID_INPUT');
  assert.equal(env.jira.writes.length, 5);
});

// ---- Follow-up drafts (FUNCTIONAL_SPEC §4) on top of the request engine ----

const Q3 = 'PAY-142/C1#2';
const NAMES = { j: 'Jin', a: 'Alex', m: 'Mina' };

async function assess(sources, previous) {
  const facts = issue('PAY-142', 'done', sources);
  const result = await analyzeIssue(facts, POLICY, engineDeps(scriptedModel(SCRIPT), fakeBudget()), previous);
  return { facts, assessment: result.assessment };
}

function followUpEnv(options = {}) {
  const env = setup(options);
  const state = { snapshot: null, drafts: new Map() };
  env.deps.snapshots = {
    async latest(who, issueId) {
      if (!state.snapshot || issueId !== 'PAY-142') return null;
      if (state.snapshot.hiddenFrom?.includes(who.accountId)) return null;
      return { facts: state.snapshot.facts, assessment: state.snapshot.assessment,
        issueVersion: String(env.jira.issues.get('PAY-142').version) };
    }
  };
  env.deps.followUps = {
    async get(installationId, owner, draftId) {
      const draft = state.drafts.get(draftId);
      return draft && draft.installationId === installationId && draft.ownerAccountId === owner ? draft : null;
    }
  };
  return { ...env, state };
}

async function draftQ3(env, viewer = MINA) {
  const { facts, assessment } = await assess([C1, C2, C3]);
  env.state.snapshot = { facts, assessment };
  const request = assessment.requests.find(r => r.id === Q3);
  const draft = createFollowUpDraft({ request, assessment, facts, viewer, installationId: 'install-1',
    recipientName: NAMES[request.responderIds[0]], issueVersion: '7' });
  if (draft) env.state.drafts.set(draft.draftId, draft);
  return { draft, request, facts, assessment };
}

test('the follow-up draft names the issue, recipient and missing result only', async () => {
  const env = followUpEnv();
  const { draft } = await draftQ3(env);
  assert.equal(draft.body,
    'Jin, could you confirm whether you approve the PAY-142 release? If approval is pending, what still needs to happen?');
  assert.doesNotMatch(draft.body, /@|금요일|QA|Security/);
  assert.equal(draft.payloadHash, hashPayload({ kind: 'comment', issueId: 'PAY-142', body: draft.body }));
  const edited = editFollowUpDraft(draft, 'Jin, 배포 승인 여부를 알려 주세요.');
  assert.equal(edited.version, draft.version + 1);
  assert.equal(edited.edited, true);
  assert.equal(edited.body, 'Jin, 배포 승인 여부를 알려 주세요.');
  assert.notEqual(edited.payloadHash, draft.payloadHash);
});

test('follow-ups are offered only to the requester of a single waiting request', async () => {
  const { facts, assessment } = await assess([C1, C2, C3]);
  const q3 = assessment.requests.find(r => r.id === Q3);
  const q1 = assessment.requests.find(r => r.id === 'PAY-142/C1#0');
  assert.deepEqual(followUpEligibility(q3, MINA, facts), { eligible: true });
  assert.equal(followUpEligibility(q3, JIN, facts).reason, 'not_requester');
  assert.equal(followUpEligibility(q1, MINA, facts).reason, 'not_waiting');
  const self = { ...q3, requesterId: JIN };
  assert.equal(followUpEligibility(self, JIN, facts).reason, 'self_request');
  const anyOf = { ...q3, assignment: 'any', responderIds: [JIN, ALEX] };
  assert.equal(followUpEligibility(anyOf, MINA, facts).reason, 'uncertain_target');
});

test('A09: a draft written before C5 is withdrawn and never posted', async () => {
  const env = followUpEnv();
  const { draft } = await draftQ3(env);
  env.approvals.grant(draft.draftId, draft.version, draft.payloadHash);
  // C5 arrives while the user is still editing; the issue version moves and the request is fulfilled.
  env.jira.touch('PAY-142');
  const latest = await assess([C1, C2, C3, C5]);
  env.state.snapshot = latest;
  const check = checkFollowUp(draft, { ...latest, viewer: MINA, issueVersion: '8' });
  assert.deepEqual(check, { status: 'withdrawn', reason: 'fulfilled' });
  const result = await handleFollowUpPost({ accountId: MINA, installationId: 'install-1' },
    { requestId: 'r1', idempotencyKey: 'post-1', targetRef: draft.draftId, expectedVersion: draft.version,
      input: { payloadHash: draft.payloadHash, confirmed: true } }, env.deps);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'VERSION_CONFLICT');
  assert.equal(env.jira.writes.length, 0);
  assert.equal(followUpView(draft, check, 'require_approval').text, null);
});

test('A16: restricted evidence or a non-requester gets no draft, copy or post, even by direct call', async () => {
  const env = followUpEnv();
  const { draft } = await draftQ3(env);
  env.approvals.grant(draft.draftId, draft.version, draft.payloadHash);
  // C1 becomes a restricted comment.
  const restricted = { ...C1, visibility: 'restricted' };
  const latest = await assess([restricted, C2, C3]);
  env.state.snapshot = latest;
  const check = checkFollowUp(draft, { ...latest, viewer: MINA, issueVersion: '7' });
  assert.equal(check.status, 'hidden');
  const view = followUpView(editFollowUpDraft(draft, 'my edit'), check, 'require_approval');
  assert.deepEqual(view, { canCopy: false, canPost: false, text: null, status: 'hidden' });
  const call = { requestId: 'r', idempotencyKey: 'k', targetRef: draft.draftId, expectedVersion: draft.version,
    input: { payloadHash: draft.payloadHash, confirmed: true } };
  assert.equal((await handleFollowUpCopy({ accountId: MINA, installationId: 'install-1' }, call, env.deps)).code,
    'NOT_AVAILABLE');
  assert.equal((await handleFollowUpPost({ accountId: MINA, installationId: 'install-1' }, call, env.deps)).code,
    'NOT_AVAILABLE');
  // Another user calling the API directly with Mina's draft ID.
  const fresh = await assess([C1, C2, C3]);
  env.state.snapshot = fresh;
  assert.equal(createFollowUpDraft({ request: fresh.assessment.requests.find(r => r.id === Q3), ...fresh,
    viewer: ALEX, installationId: 'install-1', recipientName: 'Jin', issueVersion: '7' }), null);
  assert.equal((await handleFollowUpCopy({ accountId: ALEX, installationId: 'install-1' }, call, env.deps)).code,
    'NOT_AVAILABLE');
  assert.equal((await handleFollowUpPost({ accountId: ALEX, installationId: 'install-1' }, call, env.deps)).code,
    'NOT_AVAILABLE');
  assert.equal(env.jira.writes.length, 0);
});

test('A17: an app-posted follow-up for Q3 is recognised by its dispatch ID and creates no request', async () => {
  const env = followUpEnv();
  const { draft, assessment } = await draftQ3(env);
  env.approvals.grant(draft.draftId, draft.version, draft.payloadHash);
  const posted = await handleFollowUpPost({ accountId: MINA, installationId: 'install-1' },
    { requestId: 'r1', idempotencyKey: 'post-1', targetRef: draft.draftId, expectedVersion: draft.version,
      input: { payloadHash: draft.payloadHash, confirmed: true } }, env.deps);
  assert.equal(posted.ok, true, posted.code);
  assert.equal(env.jira.writes.length, 1);
  const body = env.jira.writes[0].payload.body;
  assert.doesNotMatch(body, /QA|security|Security|보안/);

  // Re-collect: the evidence adapter maps the comment property; the ledger confirms it.
  const appSources = sourcesFromJira(env.jira, 'PAY-142', at('10:20')).map(s => ({ ...s, authorId: MINA }));
  const facts = await verifyAppAuthored(issue('PAY-142', 'done', [C1, C2, C3, ...appSources]), env.store);
  assert.ok(facts.sources.at(-1).appAuthored);
  const model = scriptedModel(SCRIPT);
  const result = await analyzeIssue(facts, POLICY, engineDeps(model, fakeBudget()), assessment);
  assert.equal(result.assessment.status, 'current');
  assert.equal(result.assessment.requests.length, 3);
  assert.equal(result.assessment.requests.filter(r => r.sourceId === appSources[0].id).length, 0);
  assert.equal(result.assessment.requests.find(r => r.id === Q3).state, 'waiting');
  assert.ok(model.calls.every(call => call.sources.every(s => s.id !== appSources[0].id)));
});

test('a forged dispatch marker on a user comment is ignored', async () => {
  const env = setup();
  const forged = comment('X1', 'PAY-142', '10:30', JIN, 'Jin, approve please', { appAuthored: { dispatchId: 'dsp-fake' } });
  const facts = await verifyAppAuthored(issue('PAY-142', 'done', [C1, forged]), env.store);
  assert.equal(facts.sources[1].appAuthored, undefined);
  assert.equal(facts.sources[0].appAuthored, undefined);
});

test('A20: copy-only configuration copies the allowed draft and refuses direct posts', async () => {
  const env = followUpEnv({ modes: { comment: 'copy_only' } });
  const { draft, facts, assessment } = await draftQ3(env);
  const check = checkFollowUp(draft, { facts, assessment, viewer: MINA, issueVersion: '7' });
  const view = followUpView(draft, check, 'copy_only');
  assert.equal(view.canCopy, true);
  assert.equal(view.canPost, false);
  const call = { requestId: 'r', idempotencyKey: 'k', targetRef: draft.draftId, expectedVersion: draft.version,
    input: { payloadHash: draft.payloadHash, confirmed: true } };
  const copied = await handleFollowUpCopy({ accountId: MINA, installationId: 'install-1' }, call, env.deps);
  assert.equal(copied.ok, true);
  assert.equal(copied.data.text, draft.body);
  const posted = await handleFollowUpPost({ accountId: MINA, installationId: 'install-1' }, call, env.deps);
  assert.equal(posted.code, 'COPY_ONLY');
  assert.equal(env.jira.writes.length, 0);
});

test('an edited draft is kept for review only when the basis changes; access loss hides it', async () => {
  const env = followUpEnv();
  const { draft } = await draftQ3(env);
  const edited = editFollowUpDraft(draft, 'Jin, please approve.');
  // An unrelated new comment changes the issue version but the request is still waiting.
  const extra = comment('C7', 'PAY-142', '10:30', ALEX, 'Unrelated note');
  const latest = await assess([C1, C2, C3, extra]);
  const stale = checkFollowUp(edited, { ...latest, viewer: MINA, issueVersion: '8' });
  assert.deepEqual(stale, { status: 'stale', keepForReview: true });
  const view = followUpView(edited, stale, 'require_approval');
  assert.equal(view.canPost, false);
  assert.equal(view.canCopy, false);
  assert.equal(view.text, 'Jin, please approve.');
  const current = checkFollowUp(draft, { ...(await assess([C1, C2, C3])), viewer: MINA, issueVersion: '7' });
  assert.deepEqual(current, { status: 'current' });
  assert.equal(followUpView(draft, current, 'require_approval').canPost, true);
});

test('resolver handlers derive the caller from server context and validate payloads', async () => {
  const env = setup();
  const draft = await approvedComment(env);
  env.deps.drafts = { async get(installationId, owner, actionId) {
    return actionId === draft.actionId && owner === draft.ownerAccountId ? draft : null; } };
  const payload = { requestId: 'req-1', idempotencyKey: 'idem-1', targetRef: draft.actionId, expectedVersion: 1,
    input: { payloadHash: draft.payloadHash, confirmed: true } };
  const noContext = await handleConfirmAction({}, payload, env.deps);
  assert.equal(noContext.code, 'USER_CONTEXT_REQUIRED');
  assert.equal(noContext.requestId, 'req-1');
  const bad = await handleConfirmAction({ accountId: USER, installationId: 'install-1' }, { ...payload, idempotencyKey: '' },
    env.deps);
  assert.equal(bad.code, 'INVALID_INPUT');
  // A client cannot smuggle another account or an agent actor through the payload.
  const smuggled = await handleConfirmAction({ accountId: OTHER, installationId: 'install-1' },
    { ...payload, accountId: USER, actor: 'user' }, env.deps);
  assert.equal(smuggled.code, 'INVALID_INPUT');
  const ok = await handleConfirmAction({ accountId: USER, installationId: 'install-1' }, payload, env.deps);
  assert.equal(ok.ok, true, ok.code);
  const other = await handleConfirmAction({ accountId: OTHER, installationId: 'install-1' }, payload, env.deps);
  assert.equal(other.code, 'NOT_AVAILABLE');
  const reconcile = await handleReconcileAction({ accountId: USER, installationId: 'install-1' },
    { requestId: 'req-2', idempotencyKey: 'rec-1', targetRef: draft.actionId, expectedVersion: 1 }, env.deps);
  assert.equal(reconcile.ok, true);
  assert.equal(env.jira.writes.length, 1);
  assert.equal(JSON.stringify([noContext, bad, other]).includes('Jin, could you'), false);
});
