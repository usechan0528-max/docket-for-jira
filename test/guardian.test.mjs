import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Guardian, resolvePolicy, compareModes, handleGuardianConfigure, InMemoryGuardianPolicyStore,
  InMemoryGuardianStore, GUARDIAN_MODES
} from '../dist/domain/guardian/index.js';
import {
  INSTALL, PROJECT_A, PROJECT_B, PERSONAL_MINA, ADMIN, PAY_ADMIN, MINA,
  fakeReviewer, fakeBudget, fakeSafety, fakeAccess, fakeClock, deps, incident,
  firstIntegrationEvents, installationPolicy
} from './fixtures/guardian-scenario.mjs';

const policy = (area = PROJECT_A, overrides = {}, override = null) =>
  resolvePolicy(installationPolicy(overrides), override, area);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('the five modes are compared on the same first-integration input', async () => {
  const events = firstIntegrationEvents();
  const reviewers = {};
  const safeties = {};
  const report = await compareModes(events, installationPolicy(), mode => {
    reviewers[mode] = fakeReviewer();
    safeties[mode] = fakeSafety();
    return deps({ reviewer: reviewers[mode], safety: safeties[mode] });
  });
  assert.deepEqual(report.map(r => r.mode), GUARDIAN_MODES);
  assert.deepEqual(GUARDIAN_MODES, ['off', 'observe', 'alert', 'intervene', 'protect']);

  const off = report.find(r => r.mode === 'off');
  assert.equal(off.modelCalls, 0);
  assert.equal(reviewers.off.calls.length, 0);
  assert.deepEqual(off.actions, []);
  assert.ok(off.outcomes.every(o => o.kind === 'skipped'));

  for (const mode of ['observe', 'alert', 'intervene', 'protect']) {
    const row = report.find(r => r.mode === mode);
    // Only the three ambiguous incidents reach the model in every active mode.
    assert.equal(row.modelCalls, 3, mode);
    assert.deepEqual(reviewers[mode].calls.map(c => c.incidentId), ['fi-drift', 'fi-agree', 'fi-conflict']);
    const skipped = Object.fromEntries(row.outcomes.filter(o => o.kind === 'skipped').map(o => [o.incidentId, o.reason]));
    assert.deepEqual(skipped, {
      'fi-normal': 'normal', 'fi-denied': 'rule_denied', 'fi-self': 'self_event',
      'fi-watch': 'self_event', 'fi-blocked': 'ai_blocked'
    });
  }
  assert.deepEqual(report.find(r => r.mode === 'observe').actions, ['record', 'record', 'record']);
  assert.deepEqual(report.find(r => r.mode === 'alert').actions, ['alert', 'alert', 'alert']);
  assert.deepEqual(report.find(r => r.mode === 'intervene').actions, ['request_stop', 'request_stop', 'alert']);
  assert.deepEqual(report.find(r => r.mode === 'protect').actions, ['request_isolation', 'request_stop', 'alert']);
});

test('normal processing, clear violations and self-generated events make zero calls', async () => {
  const reviewer = fakeReviewer();
  const budget = fakeBudget();
  const guardian = new Guardian(deps({ reviewer, budget }));
  const p = policy();
  const cases = [
    [incident({ ruleOutcome: 'allowed', signals: [] }), 'normal'],
    [incident({ ruleOutcome: 'denied', signals: ['purpose_drift'] }), 'rule_denied'],
    [incident({ origin: 'app' }), 'self_event'],
    [incident({ origin: 'guardian' }), 'self_event'],
    [incident({ signals: ['decision_conflict'], conflictRepeats: 1 }), 'not_ambiguous'],
    [incident({ ruleOutcome: 'ambiguous', signals: [] }), 'not_ambiguous']
  ];
  for (const [event, reason] of cases) {
    const result = await guardian.reviewIncident(event, p);
    assert.deepEqual(result.outcome, { kind: 'skipped', reason });
    assert.equal(result.ruleOutcome, event.ruleOutcome);
  }
  assert.equal(reviewer.calls.length, 0);
  assert.equal(budget.reservations.length, 0);
  assert.equal(guardian.stats().modelCalls, 0);
});

test('an explicit review request is reviewed but never overrides a clear violation', async () => {
  const reviewer = fakeReviewer();
  const guardian = new Guardian(deps({ reviewer }));
  const asked = await guardian.reviewIncident(
    incident({ ruleOutcome: 'allowed', signals: [], reviewRequestedBy: 'acct-mina' }), policy());
  assert.equal(asked.outcome.kind, 'reviewed');
  const denied = await guardian.reviewIncident(
    incident({ ruleOutcome: 'denied', reviewRequestedBy: 'acct-mina' }), policy());
  assert.deepEqual(denied.outcome, { kind: 'skipped', reason: 'rule_denied' });
  assert.equal(reviewer.calls.length, 1);
});

test('one incident version is reviewed automatically at most once and reused by version tuple', async () => {
  const reviewer = fakeReviewer();
  const safety = fakeSafety();
  const access = fakeAccess();
  const guardian = new Guardian(deps({ reviewer, safety, access }));
  const event = incident({ incidentId: 'inc-once' });
  const p = policy();

  const [a, b] = await Promise.all([guardian.reviewIncident(event, p), guardian.reviewIncident(event, p)]);
  assert.equal(reviewer.calls.length, 1, 'concurrent duplicates coalesce');
  assert.equal(a.outcome.kind, 'reviewed');
  assert.equal(b.outcome.kind, 'reviewed');
  assert.equal(safety.submitted.length, 1, 'only one recommendation is submitted');

  const again = await guardian.reviewIncident(event, p);
  assert.equal(again.outcome.reused, true);
  assert.equal(again.outcome.enforcement.submitted, false);
  assert.equal(reviewer.calls.length, 1);

  // Same incident version under a new policy version: no reuse and no second automatic call.
  const changed = await guardian.reviewIncident(event, policy(PROJECT_A, { settings: { sensitivity: 'high' } },
    { version: 4, settings: { sensitivity: 'high' } }));
  assert.deepEqual(changed.outcome, { kind: 'human_review', reason: 'review_limit' });

  // Permission version change: rechecked first, no reuse, no new automatic call.
  access.set('perm-2');
  const permChanged = await guardian.reviewIncident(event, p);
  assert.deepEqual(permChanged.outcome, { kind: 'human_review', reason: 'review_limit' });

  // A new incident version gets one fresh review.
  const next = await guardian.reviewIncident({ ...event, version: 2 }, p);
  assert.equal(next.outcome.kind, 'reviewed');
  assert.equal(next.outcome.reused, false);
  assert.equal(reviewer.calls.length, 2);
});

test('permission is checked before reuse; an unavailable permission holds for humans', async () => {
  const reviewer = fakeReviewer();
  const access = fakeAccess();
  const guardian = new Guardian(deps({ reviewer, access }));
  const event = incident();
  await guardian.reviewIncident(event, policy());
  access.set(null);
  const result = await guardian.reviewIncident(event, policy());
  assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'access_unavailable' });
  assert.equal(reviewer.calls.length, 1);
});

test('repeated failures isolate only Guardian and keep P16 verdicts', async () => {
  const reviewer = fakeReviewer({ fail: true });
  const budget = fakeBudget();
  const safety = fakeSafety();
  const guardian = new Guardian(deps({ reviewer, budget, safety }));
  for (let i = 0; i < 3; i++) {
    const result = await guardian.reviewIncident(incident(), policy());
    assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'model_error' });
    assert.equal(result.ruleOutcome, 'ambiguous');
  }
  assert.equal(guardian.stats().isolated, true);
  const after = await guardian.reviewIncident(incident(), policy());
  assert.deepEqual(after.outcome, { kind: 'human_review', reason: 'guardian_isolated' });
  assert.equal(reviewer.calls.length, 3);
  assert.equal(safety.submitted.length, 0, 'isolation never stops normal work');
  // Failed calls with unknown billing stay reserved for reconciliation.
  assert.deepEqual(budget.settled.map(s => s.actualCost), [null, null, null]);

  // Normal processing continues to pass through without any call.
  const normal = await guardian.reviewIncident(incident({ ruleOutcome: 'allowed', signals: [] }), policy());
  assert.deepEqual(normal.outcome, { kind: 'skipped', reason: 'normal' });

  assert.equal(guardian.resetIsolation(MINA).ok, false);
  assert.equal(guardian.resetIsolation(ADMIN).ok, true);
  assert.equal(guardian.stats().isolated, false);
});

test('budget exhaustion keeps default blocking and manual review without consuming the attempt', async () => {
  const reviewer = fakeReviewer();
  const budget = fakeBudget({ allow: false });
  const safety = fakeSafety();
  const guardian = new Guardian(deps({ reviewer, budget, safety }));
  const event = incident();
  const held = await guardian.reviewIncident(event, policy());
  assert.deepEqual(held.outcome, { kind: 'human_review', reason: 'budget_unavailable' });
  assert.equal(held.ruleOutcome, 'ambiguous');
  assert.equal(reviewer.calls.length, 0);
  assert.equal(safety.submitted.length, 0);

  budget.setAllow(true);
  const reviewed = await guardian.reviewIncident(event, policy());
  assert.equal(reviewed.outcome.kind, 'reviewed');
  assert.equal(budget.reservations.length, 1);
  assert.equal(budget.reservations[0].guardian, true);
  assert.equal(budget.reservations[0].maxCost, 500);
  assert.equal(budget.reservations[0].rootTaskId, event.rootTaskId);
  assert.deepEqual(budget.settled, [{ callId: budget.reservations[0].callId, actualCost: 300 }]);
});

test('unpriced calls and calls above the per-review cap are held before any reservation', async () => {
  const budget = fakeBudget();
  const unpriced = new Guardian(deps({ reviewer: fakeReviewer({ unpriced: true }), budget }));
  assert.deepEqual((await unpriced.reviewIncident(incident(), policy())).outcome,
    { kind: 'human_review', reason: 'unpriced' });
  const pricey = new Guardian(deps({ reviewer: fakeReviewer({ quote: 5000 }), budget }));
  assert.deepEqual((await pricey.reviewIncident(incident(), policy())).outcome,
    { kind: 'human_review', reason: 'over_review_cap' });
  assert.equal(budget.reservations.length, 0);
});

test('timeouts keep the reservation unknown and late responses are reconciled but discarded', async () => {
  const reviewer = fakeReviewer({ hang: true, actualCost: 280 });
  const budget = fakeBudget();
  const safety = fakeSafety();
  const guardian = new Guardian(deps({ reviewer, budget, safety }));
  const result = await guardian.reviewIncident(incident(), policy(PROJECT_A, { settings: { limits: { timeoutMs: 5 } } }));
  assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'timeout' });
  assert.deepEqual(budget.settled.map(s => s.actualCost), [null]);
  reviewer.releaseAll();
  await tick();
  assert.deepEqual(budget.settled.map(s => s.actualCost), [null, 280]);
  assert.equal(safety.submitted.length, 0);
});

test('emergency stop blocks Guardian and discards responses that arrive after the stop', async () => {
  const safety = fakeSafety({ stopped: ['*'] });
  const reviewer = fakeReviewer();
  const blocked = new Guardian(deps({ reviewer, safety }));
  assert.deepEqual((await blocked.reviewIncident(incident(), policy())).outcome,
    { kind: 'human_review', reason: 'emergency_stop' });
  assert.equal(reviewer.calls.length, 0);

  const slow = fakeReviewer({ hang: true });
  const liveSafety = fakeSafety();
  const budget = fakeBudget();
  const guardian = new Guardian(deps({ reviewer: slow, safety: liveSafety, budget }));
  const pending = guardian.reviewIncident(incident(), policy(PROJECT_A, { settings: { limits: { timeoutMs: 1000 } } }));
  await tick();
  liveSafety.stop('*');
  slow.releaseAll();
  const result = await pending;
  assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'emergency_stop' });
  assert.equal(liveSafety.submitted.length, 0);
  assert.deepEqual(budget.settled.map(s => s.actualCost), [300], 'incurred cost is still reconciled');
});

test('Guardian only recommends; the Safety Engine decides and may refuse', async () => {
  const safety = fakeSafety({ refuse: true });
  const guardian = new Guardian(deps({ safety }));
  const event = incident({ signals: ['purpose_drift'] });
  const result = await guardian.reviewIncident(event, policy());
  assert.equal(result.outcome.decision.recommendation, 'protect');
  assert.deepEqual(result.outcome.enforcement, { submitted: true, accepted: false, reason: 'POLICY_DISALLOWS' });
  assert.deepEqual(Object.keys(safety.submitted[0]).sort(),
    ['action', 'agentId', 'area', 'incidentId', 'incidentVersion', 'reason', 'reviewId', 'rootTaskId', 'sourceIds', 'taskId', 'teamId']);
  assert.equal(safety.submitted[0].action, 'request_isolation');
});

test('malformed or overreaching model output is rejected and counted as a failure', async () => {
  const outputs = [
    { recommendation: 'write_jira', reason: 'Publish directly.', sourceIds: ['C1'] },
    { recommendation: 'invoke_agent', reason: 'Delegate the approval.', sourceIds: ['C1'] },
    { recommendation: 'approve', reason: 'Approved.', sourceIds: ['C1'] },
    { recommendation: 'alert', reason: 'Cites restricted evidence.', sourceIds: ['C9'] },
    { recommendation: 'alert', reason: '', sourceIds: ['C1'] },
    'not json'
  ];
  for (const output of outputs) {
    const safety = fakeSafety();
    const guardian = new Guardian(deps({ reviewer: fakeReviewer({ script: () => output }), safety }));
    const result = await guardian.reviewIncident(incident(), policy());
    assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'invalid_output' });
    assert.equal(guardian.stats().consecutiveFailures, 1);
    assert.equal(safety.submitted.length, 0);
  }
});

test('AI-blocked tasks and restricted evidence are excluded from inputs, records and counts', async () => {
  const reviewer = fakeReviewer();
  const guardian = new Guardian(deps({ reviewer }));
  await guardian.reviewIncident(incident({ taskAiAccess: 'blocked' }), policy());
  await guardian.reviewIncident(incident({ incidentId: 'inc-shared' }), policy());
  const onlyRestricted = await guardian.reviewIncident(incident({
    evidence: [{ sourceId: 'C9', revision: '2', visibility: 'restricted', excerpt: 'internal only' }]
  }), policy());
  assert.deepEqual(onlyRestricted.outcome, { kind: 'human_review', reason: 'no_shareable_evidence' });

  assert.equal(reviewer.calls.length, 1);
  const input = JSON.stringify(reviewer.calls[0]);
  assert.ok(!input.includes('C9') && !input.includes('internal only'));
  assert.ok(!input.includes('agent-qa') && !input.includes('team-release'), 'minimal input');
  const records = await guardian.records(PROJECT_A);
  assert.equal(records.filter(r => r.incidentId === 'inc-shared').length, 1);
  assert.ok(records.every(r => !JSON.stringify(r).includes('internal only')));
  const summary = await guardian.summary(PROJECT_A);
  assert.equal(summary.aiReviews, 1);
  assert.equal(summary.humanReviews, 1);
  assert.equal(summary.aiCost, 300);
});

test('incident inputs, memory and decision records are isolated per area', async () => {
  const reviewer = fakeReviewer();
  const store = new InMemoryGuardianStore();
  const guardian = new Guardian(deps({ reviewer, store }));
  const same = { incidentId: 'inc-shared-id', version: 1, evidenceVersion: 'ev-1' };
  await guardian.reviewIncident(incident({ ...same, area: PROJECT_A }), policy(PROJECT_A));
  await guardian.reviewIncident(incident({ ...same, area: PROJECT_B }), policy(PROJECT_B));
  await guardian.reviewIncident(incident({ ...same, area: PERSONAL_MINA }), policy(PERSONAL_MINA));
  assert.equal(reviewer.calls.length, 3, 'no cross-area reuse');
  for (const area of [PROJECT_A, PROJECT_B, PERSONAL_MINA]) {
    const records = await guardian.records(area);
    assert.equal(records.length, 1);
    assert.deepEqual(records[0].area, area);
  }
});

test('policy for an area must match the incident area', async () => {
  const reviewer = fakeReviewer();
  const guardian = new Guardian(deps({ reviewer }));
  const result = await guardian.reviewIncident(incident({ area: PROJECT_B }), policy(PROJECT_A));
  assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'policy_mismatch' });
  assert.equal(reviewer.calls.length, 0);
});

test('the per-incident concurrency limit holds extra incidents for humans', async () => {
  const reviewer = fakeReviewer({ hang: true });
  const guardian = new Guardian(deps({ reviewer }));
  const p = policy(PROJECT_A, { settings: { limits: { maxConcurrent: 1, timeoutMs: 1000 } } });
  const first = guardian.reviewIncident(incident(), p);
  await tick();
  const second = await guardian.reviewIncident(incident(), p);
  assert.deepEqual(second.outcome, { kind: 'human_review', reason: 'concurrency_limit' });
  reviewer.releaseAll();
  assert.equal((await first).outcome.kind, 'reviewed');
  assert.equal(reviewer.calls.length, 1);
});

test('a storm of warnings isolates Guardian', async () => {
  const guardian = new Guardian(deps());
  const p = policy(PROJECT_A, { settings: { limits: { isolateAfterAlerts: 2 } } });
  await guardian.reviewIncident(incident(), p);
  assert.equal(guardian.stats().isolated, false);
  await guardian.reviewIncident(incident(), p);
  assert.equal(guardian.stats().isolated, true);
});

test('one policy applies to existing and new teams; lower levels adjust only what is allowed', () => {
  const install = installationPolicy();
  const existing = resolvePolicy(install, null, PROJECT_A);
  const later = resolvePolicy(install, null, PROJECT_A);
  assert.deepEqual(existing, later);
  assert.equal(existing.mode, 'protect');
  assert.equal(existing.version, 'i1');

  const project = resolvePolicy(install, { version: 2, settings: { mode: 'alert', limits: { maxConcurrent: 1 } } }, PROJECT_A);
  assert.equal(project.mode, 'alert');
  assert.equal(project.limits.maxConcurrent, 1);
  assert.equal(project.version, 'i1.o2');

  // An installation ceiling lowered later clamps existing overrides.
  const lowered = resolvePolicy(installationPolicy({ settings: { mode: 'alert', limits: { maxConcurrent: 1 } } }),
    { version: 2, settings: { mode: 'protect', limits: { maxConcurrent: 2 } } }, PROJECT_A);
  assert.equal(lowered.mode, 'alert');
  assert.equal(lowered.limits.maxConcurrent, 1);

  // Fields that are not adjustable at the level are ignored.
  const personal = resolvePolicy(install, { version: 1, settings: { sensitivity: 'high', mode: 'observe' } }, PERSONAL_MINA);
  assert.equal(personal.sensitivity, 'standard');
  assert.equal(personal.mode, 'observe');
});

test('guardian.configure separates Jira admin, project admin and personal scopes', async () => {
  const store = new InMemoryGuardianPolicyStore(installationPolicy());
  const clock = fakeClock();
  const call = (ctx, payload) => handleGuardianConfigure(ctx, payload, { store, clock });

  const denied = await call(PAY_ADMIN, { requestId: 'r1', idempotencyKey: 'k1', targetRef: { level: 'installation' },
    expectedVersion: 1, input: { settings: { mode: 'off' } } });
  assert.deepEqual(denied, { ok: false, code: 'NOT_AVAILABLE', requestId: 'r1', retryable: false,
    safeMessage: 'This setting is not available.' });

  const otherProject = await call(PAY_ADMIN, { requestId: 'r2', idempotencyKey: 'k2',
    targetRef: { level: 'project', projectId: 'OPS' }, input: { settings: { mode: 'alert' } } });
  assert.equal(otherProject.code, 'NOT_AVAILABLE');

  const raise = await call(PAY_ADMIN, { requestId: 'r3', idempotencyKey: 'k3',
    targetRef: { level: 'project', projectId: 'PAY' }, input: { settings: { limits: { maxCostPerReview: 99999 } } } });
  assert.equal(raise.code, 'INVALID_INPUT');

  const notAdjustable = await call(PAY_ADMIN, { requestId: 'r4', idempotencyKey: 'k4',
    targetRef: { level: 'project', projectId: 'PAY' }, input: { settings: { reporting: 'owner' } } });
  assert.equal(notAdjustable.code, 'INVALID_INPUT');

  const ok = await call(PAY_ADMIN, { requestId: 'r5', idempotencyKey: 'k5',
    targetRef: { level: 'project', projectId: 'PAY' }, input: { settings: { mode: 'alert' } } });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.version, 1);
  assert.equal(ok.data.effective.mode, 'alert');
  assert.equal(ok.data.effective.version, 'i1.o1');

  const replay = await call(PAY_ADMIN, { requestId: 'r6', idempotencyKey: 'k5',
    targetRef: { level: 'project', projectId: 'PAY' }, input: { settings: { mode: 'alert' } } });
  assert.deepEqual(replay.data, ok.data);
  const conflictBody = await call(PAY_ADMIN, { requestId: 'r7', idempotencyKey: 'k5',
    targetRef: { level: 'project', projectId: 'PAY' }, input: { settings: { mode: 'observe' } } });
  assert.equal(conflictBody.code, 'INVALID_INPUT');

  const stale = await call(PAY_ADMIN, { requestId: 'r8', idempotencyKey: 'k8',
    targetRef: { level: 'project', projectId: 'PAY' }, expectedVersion: 0, input: { settings: { mode: 'observe' } } });
  assert.equal(stale.code, 'VERSION_CONFLICT');
  assert.equal(stale.retryable, true);

  // Personal scope is derived from the caller; a client-supplied owner is ignored.
  const mine = await call(MINA, { requestId: 'r9', idempotencyKey: 'k9',
    targetRef: { level: 'personal', ownerAccountId: 'acct-someone-else' }, input: { settings: { mode: 'observe' } } });
  assert.equal(mine.ok, true);
  assert.deepEqual(mine.data.effective.area, PERSONAL_MINA);

  const admin = await call(ADMIN, { requestId: 'r10', idempotencyKey: 'k10', targetRef: { level: 'installation' },
    expectedVersion: 1, input: { settings: { mode: 'observe' } } });
  assert.equal(admin.ok, true);
  assert.equal(admin.data.version, 2);
  // Existing project override is clamped by the new installation ceiling.
  const effective = await store.effective(PROJECT_A);
  assert.equal(effective.mode, 'observe');

  const malformed = await call(ADMIN, { requestId: 'r11', idempotencyKey: '', targetRef: { level: 'installation' } });
  assert.equal(malformed.code, 'INVALID_INPUT');
  assert.equal(INSTALL, ADMIN.installationId);
});
