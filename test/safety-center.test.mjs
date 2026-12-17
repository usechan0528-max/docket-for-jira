import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleSafetyControl, handleSafetyList, handleUsageGet, InMemoryControlStore, admit, stopCheck, buildUsageView
} from '../dist/domain/safety-center/index.js';
import { Guardian, InMemoryGuardianPolicyStore, resolvePolicy } from '../dist/domain/guardian/index.js';
import {
  INSTALL, PROJECT_A, PROJECT_B, PERSONAL_MINA, T0, MIN, HOUR, ADMIN, PAY_ADMIN, MINA, JIN, fakeClock,
  fakeExecution, fakePolicy, fakeControlBudget, controlDeps, command, INCIDENTS, incidentAccess, fakeUsage,
  openWork
} from './fixtures/safety-center-scenario.mjs';
import {
  fakeReviewer, fakeBudget, fakeAccess, incident, installationPolicy
} from './fixtures/guardian-scenario.mjs';

const listDeps = (store, extra = {}) => ({
  store, incidents: { list: () => structuredClone(INCIDENTS) }, access: incidentAccess,
  guardianPolicies: new InMemoryGuardianPolicyStore(installationPolicy()), ...extra
});
const workItem = (overrides = {}) => ({ ...openWork()[1], ...overrides });

test('personal and admin views are separated for incidents, controls and policy', async () => {
  const store = new InMemoryControlStore();
  const deps = listDeps(store);

  const mina = await handleSafetyList(MINA, { requestId: 'l1', view: 'personal' }, deps);
  assert.equal(mina.ok, true);
  assert.deepEqual(mina.data.incidents.map(i => i.incidentId), ['I3']);
  assert.deepEqual(mina.data.policy.map(p => p.area), [PERSONAL_MINA]);

  const minaAdmin = await handleSafetyList(MINA, { requestId: 'l2', view: 'admin' }, deps);
  assert.equal(minaAdmin.ok, false);
  assert.equal(minaAdmin.code, 'NOT_AVAILABLE');

  const lead = await handleSafetyList(PAY_ADMIN, { requestId: 'l3', view: 'admin' }, deps);
  assert.deepEqual(lead.data.incidents.map(i => i.incidentId), ['I2', 'I1']);
  assert.deepEqual(lead.data.policy.map(p => p.area), [PROJECT_A]);
  assert.equal(lead.data.policy[0].appliesTo, 'all existing and new teams');

  // A Jira administrator sees project incidents but never personal-area details.
  const admin = await handleSafetyList(ADMIN, { requestId: 'l4', view: 'admin' }, deps);
  assert.ok(admin.data.incidents.every(i => i.area.kind === 'project'));
  assert.ok(!JSON.stringify(admin.data).includes('acct-mina'));
  assert.equal(admin.data.emergency.active, false);
});

test('incident paths show root task, cause path, rule, action and recovery actor without restricted data', async () => {
  const store = new InMemoryControlStore();
  const result = await handleSafetyList(PAY_ADMIN, { requestId: 'l5', view: 'admin' }, listDeps(store));
  const i1 = result.data.incidents.find(i => i.incidentId === 'I1');
  assert.deepEqual(i1, {
    incidentId: 'I1', version: 1, area: PROJECT_A, rootTaskId: 'root-p1', taskId: 'task-p1', agentId: 'agent-qa',
    teamId: 'team-release', causePath: ['root-p1', 'task-p1', 'agent-qa'], rule: 'R-WRITE-DISABLED',
    source: 'rule', action: 'denied', recoveryActor: 'project_admin', status: 'open', occurredAt: T0 - 50 * MIN,
    evidenceIds: ['C1']
  });
  assert.ok(!JSON.stringify(result.data).includes('C9'));
  // AI-blocked I4 and the no-longer-visible I5 are excluded from items and counts.
  assert.ok(!result.data.incidents.some(i => i.incidentId === 'I4' || i.incidentId === 'I5'));
  assert.deepEqual(result.data.counts, { ruleBlocks: 1, guardianReviews: 1, guardianCost: 800, open: 2 });
});

test('controls are authorised per task, agent, team, admin area and installation', async () => {
  const store = new InMemoryControlStore();
  const deps = controlDeps(store);
  const call = (ctx, payload) => handleSafetyControl(ctx, payload, deps);

  assert.equal((await call(MINA, command({ kind: 'task', taskId: 'task-m1' }, 'pause'))).ok, true);
  assert.equal((await call(MINA, command({ kind: 'team', teamId: 'team-release' }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(MINA, command({ kind: 'task', taskId: 'task-p1' }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(JIN, command({ kind: 'task', taskId: 'task-p1' }, 'pause'))).ok, true, 'task owner');
  assert.equal((await call(PAY_ADMIN, command({ kind: 'team', teamId: 'team-release' }, 'pause'))).ok, true);
  assert.equal((await call(PAY_ADMIN, command({ kind: 'agent', agentId: 'agent-mina-planner' }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(PAY_ADMIN, command({ kind: 'area', area: PROJECT_B }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(PAY_ADMIN, command({ kind: 'area', area: PROJECT_A }, 'pause'))).ok, true);
  assert.equal((await call(MINA, command({ kind: 'area', area: PERSONAL_MINA }, 'pause'))).ok, true);
  assert.equal((await call(ADMIN, command({ kind: 'area', area: PERSONAL_MINA }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(PAY_ADMIN, command({ kind: 'installation' }, 'emergency_stop'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(ADMIN, command({ kind: 'installation' }, 'emergency_stop'))).ok, true);
  assert.equal((await call(MINA, command({ kind: 'task', taskId: 'task-unknown' }, 'pause'))).code, 'NOT_AVAILABLE');
  assert.equal((await call(MINA, command({ kind: 'task', taskId: 'task-m1' }, 'explode'))).code, 'INVALID_INPUT');
});

test('pause blocks the scope; resume lifts it without replaying the old queue', async () => {
  const store = new InMemoryControlStore();
  const clock = fakeClock();
  const execution = fakeExecution();
  const deps = controlDeps(store, { clock, execution });
  const team = { kind: 'team', teamId: 'team-release' };

  const paused = await handleSafetyControl(PAY_ADMIN, command(team, 'pause', { expectedVersion: 0 }), deps);
  assert.equal(paused.ok, true);
  assert.equal(paused.data.state, 'Paused');
  assert.equal(paused.data.version, 1);
  assert.equal(paused.data.stopEpoch, 1);
  assert.deepEqual(execution.cancelled, ['call-p2']);
  assert.deepEqual(paused.data.reconciliation, [
    { callId: 'call-p2', taskId: 'task-p2', cancellation: 'cancelled', billing: 'unknown', externalEffect: 'check_jira' }
  ]);

  let state = await store.get(INSTALL);
  assert.deepEqual(admit(state, workItem()), { ok: false, reason: 'STOPPED' });
  assert.deepEqual(admit(state, openWork()[0]), { ok: true }, 'other teams continue');

  const stale = await handleSafetyControl(PAY_ADMIN, command(team, 'resume', { expectedVersion: 0 }), deps);
  assert.equal(stale.code, 'VERSION_CONFLICT');

  clock.advance(MIN);
  const resumed = await handleSafetyControl(PAY_ADMIN, command(team, 'resume', { expectedVersion: 1 }), deps);
  assert.equal(resumed.data.state, 'Active');
  assert.deepEqual(resumed.data.notReplayed, ['task-p1', 'task-p2']);
  assert.deepEqual(execution.resubmitted, []);
  state = await store.get(INSTALL);
  assert.deepEqual(admit(state, workItem()), { ok: false, reason: 'STALE' }, 'old queue entries stay dropped');
  assert.deepEqual(admit(state, workItem({ enqueuedAt: clock.now() + 1 })), { ok: true });
});

test('same idempotency key replays; a different body with the same key is rejected', async () => {
  const store = new InMemoryControlStore();
  const deps = controlDeps(store);
  const payload = { requestId: 'r1', idempotencyKey: 'pause-8', targetRef: { kind: 'task', taskId: 'task-m1' },
    expectedVersion: 0, input: { command: 'pause' } };
  const first = await handleSafetyControl(MINA, payload, deps);
  const second = await handleSafetyControl(MINA, { ...payload, requestId: 'r2' }, deps);
  assert.deepEqual(second, first);
  const other = await handleSafetyControl(MINA, { ...payload, requestId: 'r3', input: { command: 'terminate' } }, deps);
  assert.equal(other.code, 'INVALID_INPUT');
  // Replays recheck access: another user cannot read the stored result.
  const stranger = await handleSafetyControl(JIN, { ...payload, requestId: 'r4' }, deps);
  assert.equal(stranger.code, 'NOT_AVAILABLE');
});

test('Emergency Stop blocks scheduled runs and Guardian, discards late results and reconciles cost and effects', async () => {
  const store = new InMemoryControlStore();
  const clock = fakeClock();
  const execution = fakeExecution({ cancelResults: { 'call-m1': 'cancelled', 'call-p2': 'unknown' } });
  const deps = controlDeps(store, { clock, execution,
    budget: fakeControlBudget({ billing: { 'call-m1': 'reserved', 'call-p2': 'settled' } }) });

  const stop = await handleSafetyControl(ADMIN, command({ kind: 'installation' }, 'emergency_stop'), deps);
  assert.equal(stop.ok, true);
  assert.equal(stop.data.state, 'Stopped');
  assert.deepEqual(execution.cancelled.sort(), ['call-m1', 'call-p2']);
  assert.deepEqual(stop.data.reconciliation, [
    { callId: 'call-m1', taskId: 'task-m1', cancellation: 'cancelled', billing: 'reserved', externalEffect: 'none' },
    { callId: 'call-p2', taskId: 'task-p2', cancellation: 'unknown', billing: 'settled', externalEffect: 'check_jira' }
  ]);

  const state = await store.get(INSTALL);
  // Scheduled run, a new user run, and a late result of in-flight work are all refused.
  assert.equal(admit(state, workItem({ origin: 'schedule', enqueuedAt: clock.now() + 1 })).reason, 'STOPPED');
  assert.equal(admit(state, workItem({ origin: 'user', enqueuedAt: clock.now() + 1 })).reason, 'STOPPED');
  assert.equal(admit(state, openWork()[0]).ok, false);

  // Guardian wired to the Safety Center stop check makes zero calls.
  const reviewer = fakeReviewer();
  const guardian = new Guardian({ reviewer, budget: fakeBudget(), access: fakeAccess(), clock,
    safety: { isStopped: stopCheck(state), submit: () => ({ accepted: true }) } });
  const result = await guardian.reviewIncident(incident(), resolvePolicy(installationPolicy(), null, PROJECT_A));
  assert.deepEqual(result.outcome, { kind: 'human_review', reason: 'emergency_stop' });
  assert.equal(reviewer.calls.length, 0);

  // Pause and resume of narrower scopes cannot bypass the Emergency Stop.
  const task = await handleSafetyControl(MINA, command({ kind: 'task', taskId: 'task-m1' }, 'resume'), deps);
  assert.equal(task.code, 'STOPPED');
});

test('resume after Emergency Stop rechecks policy and budget and never replays the old queue', async () => {
  const store = new InMemoryControlStore();
  const clock = fakeClock();
  const execution = fakeExecution();
  const policy = fakePolicy();
  const budget = fakeControlBudget();
  const deps = controlDeps(store, { clock, execution, policy, budget });
  const install = { kind: 'installation' };
  await handleSafetyControl(ADMIN, command(install, 'emergency_stop'), deps);

  assert.equal((await handleSafetyControl(PAY_ADMIN, command(install, 'emergency_resume'), deps)).code, 'NOT_AVAILABLE');
  budget.set(false);
  const held = await handleSafetyControl(ADMIN, command(install, 'emergency_resume'), deps);
  assert.equal(held.code, 'BUDGET_HELD');
  budget.set(true);
  policy.set(false);
  const changed = await handleSafetyControl(ADMIN, command(install, 'emergency_resume'), deps);
  assert.equal(changed.code, 'APPROVAL_REQUIRED');
  assert.equal((await store.get(INSTALL)).scopes[JSON.stringify(['installation'])].state, 'paused');

  policy.set(true);
  clock.advance(MIN);
  const resumed = await handleSafetyControl(ADMIN, command(install, 'emergency_resume'), deps);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.data.state, 'Active');
  assert.equal(resumed.data.stopEpoch, 2);
  assert.deepEqual(resumed.data.notReplayed, ['task-m1', 'task-p1', 'task-p2']);
  assert.deepEqual(execution.resubmitted, []);
  const state = await store.get(INSTALL);
  assert.equal(admit(state, workItem()).reason, 'STALE');
  assert.deepEqual(admit(state, workItem({ enqueuedAt: clock.now() + 1 })), { ok: true });
});

test('a task resume is refused after its approval expires and rechecks budget and policy', async () => {
  const store = new InMemoryControlStore();
  const clock = fakeClock();
  const execution = fakeExecution();
  const deps = controlDeps(store, { clock, execution });
  const task = { kind: 'task', taskId: 'task-p2' };
  await handleSafetyControl(JIN, command(task, 'pause'), deps);

  clock.advance(5 * HOUR);
  const expired = await handleSafetyControl(JIN, command(task, 'resume', { expectedVersion: 1 }), deps);
  assert.equal(expired.code, 'APPROVAL_REQUIRED');
  assert.deepEqual(execution.resubmitted, []);

  const fresh = fakeExecution();
  const store2 = new InMemoryControlStore();
  const clock2 = fakeClock();
  const deps2 = controlDeps(store2, { clock: clock2, execution: fresh });
  await handleSafetyControl(JIN, command(task, 'pause'), deps2);
  clock2.advance(HOUR);
  const ok = await handleSafetyControl(JIN, command(task, 'resume', { expectedVersion: 1 }), deps2);
  assert.equal(ok.ok, true);
  assert.deepEqual(fresh.resubmitted, [{ taskId: 'task-p2', at: clock2.now() }]);
});

test('a terminated task cannot be resumed', async () => {
  const store = new InMemoryControlStore();
  const deps = controlDeps(store);
  const task = { kind: 'task', taskId: 'task-m1' };
  const done = await handleSafetyControl(MINA, command(task, 'terminate'), deps);
  assert.equal(done.data.state, 'Terminated');
  const state = await store.get(INSTALL);
  assert.equal(admit(state, openWork()[0]).reason, 'TERMINATED');
  const again = await handleSafetyControl(MINA, command(task, 'resume', { expectedVersion: 1 }), deps);
  assert.equal(again.code, 'INVALID_INPUT');
});

test('usage view shows day, week and month figures with reserved, estimated, confirmed and forecast', () => {
  const usage = fakeUsage();
  const view = buildUsageView({
    entries: usage.entries(), prices: usage.prices(), limits: usage.limits(), currency: 'USD', now: T0
  });
  assert.equal(view.currency, 'USD');
  assert.deepEqual(view.prices, [{ model: 'model-std', inputRate: 1, outputRate: 5, currency: 'USD', asOf: '2026-12-01' }]);

  const { day, week, month } = view.periods;
  assert.deepEqual(day.calls, { model: 3, tool: 0, guardian: 1, total: 4 });
  assert.equal(day.runs, 4);
  assert.deepEqual(day.tokens, { input: 1300, output: 300, unmeasuredCalls: 1 });
  assert.equal(day.durationMs, 180_000);
  assert.equal(day.peakConcurrency, 2);
  assert.deepEqual(day.cost, { reserved: 9000, estimated: 2800, confirmed: 1400, unmeasuredCalls: 1, unconfirmedCalls: 1 });
  assert.deepEqual(day.guardian, { calls: 1, estimated: 800, reserved: 0 });

  assert.deepEqual(week.calls, { model: 3, tool: 1, guardian: 1, total: 5 });
  assert.equal(week.cost.estimated, 2900);
  assert.equal(week.cost.confirmed, 1500);

  assert.deepEqual(month.calls, { model: 4, tool: 1, guardian: 1, total: 6 });
  assert.deepEqual(month.tokens, { input: 3300, output: 700, unmeasuredCalls: 1 });
  assert.equal(month.cost.estimated, 6900);
  assert.equal(month.cost.confirmed, 5400);
  assert.equal(view.forecast.monthEnd, 12552);
  assert.equal(view.forecast.basis, 'estimated');

  // Guardian is part of the total exactly once.
  assert.equal(day.cost.estimated, day.byKind.model.estimated + day.byKind.tool.estimated + day.byKind.guardian.estimated);
  assert.equal(day.byKind.guardian.estimated, day.guardian.estimated);
});

test('budget thresholds use 70, 90 and 100 percent with their default effects', () => {
  const usage = fakeUsage();
  const view = buildUsageView({ entries: usage.entries(), prices: usage.prices(), limits: usage.limits(),
    currency: 'USD', now: T0 });
  const byKey = Object.fromEntries(view.thresholds.map(t => [t.scope + '/' + t.period, t]));
  assert.deepEqual(byKey['installation/month'], { scope: 'installation', period: 'month', measure: 'cost',
    used: 15900, limit: 20000, percent: 79, level: 70, effect: 'notify' });
  assert.equal(byKey['installation/day'].level, 90);
  assert.equal(byKey['installation/day'].effect, 'limit_low_priority');
  assert.equal(byKey['guardian/day'].used, 800);
  assert.equal(byKey['guardian/day'].level, 70);
  assert.equal(byKey['project:PAY/week'].measure, 'calls');
  assert.equal(byKey['project:PAY/week'].level, 100);
  assert.equal(byKey['project:PAY/week'].effect, 'stop_new_paid_calls');
  assert.equal(byKey['personal:acct-mina/day'].level, 0);
});

test('usage.get separates personal and admin views and keeps personal areas aggregated for admins', async () => {
  const deps = { usage: fakeUsage(), clock: fakeClock() };
  const mina = await handleUsageGet(MINA, { requestId: 'u1', view: 'personal' }, deps);
  assert.equal(mina.ok, true);
  assert.equal(mina.data.periods.day.calls.total, 1);
  assert.deepEqual(mina.data.thresholds.map(t => t.scope), ['personal:acct-mina']);
  assert.equal(mina.data.asOf, new Date(T0).toISOString());

  assert.equal((await handleUsageGet(MINA, { requestId: 'u2', view: 'admin' }, deps)).code, 'NOT_AVAILABLE');

  const lead = await handleUsageGet(PAY_ADMIN, { requestId: 'u3', view: 'admin' }, deps);
  assert.equal(lead.data.periods.day.calls.total, 3);
  assert.equal(lead.data.periods.day.peakConcurrency, 1);
  assert.deepEqual(lead.data.thresholds.map(t => t.scope), ['project:PAY']);

  const admin = await handleUsageGet(ADMIN, { requestId: 'u4', view: 'admin' }, deps);
  assert.equal(admin.data.periods.day.calls.total, 4);
  assert.deepEqual(admin.data.byArea.map(a => a.label), ['project:PAY', 'personal (aggregated)']);
  assert.ok(!JSON.stringify(admin.data).includes('acct-mina'));
  assert.ok(!JSON.stringify(admin.data).includes('root-'), 'no task-level rows in admin usage');

  assert.equal((await handleUsageGet(MINA, { requestId: '', view: 'personal' }, deps)).code, 'INVALID_INPUT');
});
