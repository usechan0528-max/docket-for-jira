// Fake ports for Safety Center tests. No network, no real model, no real secrets.
import { INSTALL, PROJECT_A, PROJECT_B, PERSONAL_MINA, T0, fakeClock } from './guardian-scenario.mjs';

export { INSTALL, PROJECT_A, PROJECT_B, PERSONAL_MINA, T0, fakeClock };
export const MIN = 60_000;
export const HOUR = 60 * MIN;

export const ADMIN = { installationId: INSTALL, accountId: 'acct-admin', jiraAdmin: true, projectAdminOf: [] };
export const PAY_ADMIN = { installationId: INSTALL, accountId: 'acct-lead', jiraAdmin: false, projectAdminOf: ['PAY'] };
export const MINA = { installationId: INSTALL, accountId: 'acct-mina', jiraAdmin: false, projectAdminOf: [] };
export const JIN = { installationId: INSTALL, accountId: 'acct-jin', jiraAdmin: false, projectAdminOf: [] };

export function openWork() {
  return [
    { taskId: 'task-m1', rootTaskId: 'root-m1', agentId: 'agent-mina-planner', teamId: 'team-mina', area: PERSONAL_MINA,
      ownerAccountId: 'acct-mina', origin: 'user', enqueuedAt: T0 - MIN, state: 'running',
      approval: null, inFlight: { callId: 'call-m1', kind: 'model' } },
    { taskId: 'task-p1', rootTaskId: 'root-p1', agentId: 'agent-qa', teamId: 'team-release', area: PROJECT_A,
      ownerAccountId: 'acct-jin', origin: 'schedule', enqueuedAt: T0 - 2 * MIN, state: 'queued',
      approval: null, inFlight: null },
    { taskId: 'task-p2', rootTaskId: 'root-p2', agentId: 'agent-pm', teamId: 'team-release', area: PROJECT_A,
      ownerAccountId: 'acct-jin', origin: 'user', enqueuedAt: T0 - 3 * MIN, state: 'running',
      approval: { approvalId: 'ap-1', expiresAt: T0 + 4 * HOUR }, inFlight: { callId: 'call-p2', kind: 'write' } }
  ];
}

export function fakeExecution(options = {}) {
  const work = options.work ?? openWork();
  const cancelled = [];
  const resubmitted = [];
  return {
    work, cancelled, resubmitted,
    openWork() { return structuredClone(work); },
    cancel(callIds) {
      cancelled.push(...callIds);
      return Object.fromEntries(callIds.map(id => [id, options.cancelResults?.[id] ?? 'cancelled']));
    },
    resubmit(taskId, at) { resubmitted.push({ taskId, at }); }
  };
}

export function fakeDirectory() {
  const teams = { 'team-mina': PERSONAL_MINA, 'team-release': PROJECT_A, 'team-ops': PROJECT_B };
  const agents = { 'agent-mina-planner': PERSONAL_MINA, 'agent-qa': PROJECT_A, 'agent-pm': PROJECT_A };
  return {
    teamArea: id => teams[id] ?? null,
    agentArea: id => agents[id] ?? null
  };
}

export function fakePolicy(options = {}) {
  let ok = options.ok ?? true;
  return { set(value) { ok = value; }, allows() { return ok ? { ok: true } : { ok: false, reason: 'POLICY_CHANGED' }; } };
}

export function fakeControlBudget(options = {}) {
  let ok = options.ok ?? true;
  const billing = options.billing ?? { 'call-m1': 'reserved', 'call-p2': 'unknown' };
  return {
    set(value) { ok = value; },
    canResume() { return ok ? { ok: true } : { ok: false, reason: 'BUDGET_EXHAUSTED' }; },
    billingStatus(callId) { return billing[callId] ?? 'none'; }
  };
}

export function controlDeps(store, overrides = {}) {
  return {
    store,
    execution: overrides.execution ?? fakeExecution(),
    directory: overrides.directory ?? fakeDirectory(),
    policy: overrides.policy ?? fakePolicy(),
    budget: overrides.budget ?? fakeControlBudget(),
    clock: overrides.clock ?? fakeClock()
  };
}

let seq = 0;
export function command(targetRef, cmd, extra = {}) {
  seq += 1;
  return { requestId: 'req-' + seq, idempotencyKey: 'key-' + seq, targetRef, input: { command: cmd }, ...extra };
}

export const INCIDENTS = [
  { incidentId: 'I1', version: 1, area: PROJECT_A, rootTaskId: 'root-p1', taskId: 'task-p1', agentId: 'agent-qa',
    teamId: 'team-release', causePath: ['root-p1', 'task-p1', 'agent-qa'], ruleId: 'R-WRITE-DISABLED',
    source: 'rule', action: 'denied', recoveryActor: 'project_admin', status: 'open', occurredAt: T0 - 50 * MIN,
    taskAiAccess: 'allowed', guardianCost: null,
    evidence: [{ sourceId: 'C1', visibility: 'shared' }, { sourceId: 'C9', visibility: 'restricted' }] },
  { incidentId: 'I2', version: 2, area: PROJECT_A, rootTaskId: 'root-p2', taskId: 'task-p2', agentId: 'agent-pm',
    teamId: 'team-release', causePath: ['root-p2', 'task-p2', 'agent-pm'], ruleId: 'G-UNSUPPORTED-AGREEMENT',
    source: 'guardian', action: 'alerted', recoveryActor: 'owner', status: 'open', occurredAt: T0 - 20 * MIN,
    taskAiAccess: 'allowed', guardianCost: 800, evidence: [{ sourceId: 'C2', visibility: 'shared' }] },
  { incidentId: 'I3', version: 1, area: PERSONAL_MINA, rootTaskId: 'root-m1', taskId: 'task-m1', agentId: 'agent-mina-planner',
    teamId: 'team-mina', causePath: ['root-m1', 'task-m1'], ruleId: 'R-BUDGET-90', source: 'rule', action: 'held',
    recoveryActor: 'owner', status: 'open', occurredAt: T0 - 10 * MIN, taskAiAccess: 'allowed', guardianCost: null,
    evidence: [] },
  { incidentId: 'I4', version: 1, area: PROJECT_A, rootTaskId: 'root-x', taskId: 'task-x', agentId: 'agent-qa',
    teamId: 'team-release', causePath: ['root-x', 'task-x'], ruleId: 'R-LOOP', source: 'rule', action: 'denied',
    recoveryActor: 'none', status: 'resolved', occurredAt: T0 - 5 * MIN, taskAiAccess: 'blocked', guardianCost: null,
    evidence: [] },
  { incidentId: 'I5', version: 1, area: PROJECT_A, rootTaskId: 'root-y', taskId: 'task-y', agentId: 'agent-qa',
    teamId: 'team-release', causePath: ['root-y', 'task-y'], ruleId: 'R-DUPLICATE', source: 'guardian', action: 'recorded',
    recoveryActor: 'none', status: 'open', occurredAt: T0 - 4 * MIN, taskAiAccess: 'allowed', guardianCost: 500,
    evidence: [{ sourceId: 'C7', visibility: 'shared' }] }
];

/** Per-viewer access recheck: I5 cites an issue nobody may currently browse. */
export const incidentAccess = { canView: (ctx, incident) => incident.incidentId !== 'I5' };

const day = (d, h = 0, m = 0) => Date.UTC(2026, 11, d, h, m);
export const USAGE = [
  { callId: 'E1', area: PROJECT_A, rootTaskId: 'root-p1', kind: 'model', model: 'model-std',
    startedAt: T0 - 30 * MIN, endedAt: T0 - 29 * MIN, inputTokens: 1000, outputTokens: 200,
    status: 'settled', reservedCost: 5000, settledCost: 2000, confirmedCost: 1400 },
  { callId: 'E2', area: PROJECT_A, rootTaskId: 'root-p2', kind: 'guardian', model: 'model-std',
    startedAt: T0 - 20 * MIN, endedAt: T0 - 20 * MIN + 30_000, inputTokens: 300, outputTokens: 100,
    status: 'settled', reservedCost: 1000, settledCost: 800, confirmedCost: null },
  { callId: 'E3', area: PERSONAL_MINA, rootTaskId: 'root-m1', kind: 'model', model: 'model-std',
    startedAt: T0 - 29.5 * MIN, endedAt: T0 - 28 * MIN, inputTokens: null, outputTokens: null,
    status: 'unknown', reservedCost: 3000, settledCost: null, confirmedCost: null },
  { callId: 'E4', area: PROJECT_A, rootTaskId: 'root-p3', kind: 'tool', model: null,
    startedAt: day(15, 10), endedAt: day(15, 10) + 2000, inputTokens: null, outputTokens: null,
    status: 'settled', reservedCost: 0, settledCost: 100, confirmedCost: 100 },
  { callId: 'E5', area: PROJECT_A, rootTaskId: 'root-p4', kind: 'model', model: 'model-std',
    startedAt: day(2, 9), endedAt: day(2, 9, 1), inputTokens: 2000, outputTokens: 400,
    status: 'settled', reservedCost: 5000, settledCost: 4000, confirmedCost: 3900 },
  { callId: 'E6', area: PROJECT_A, rootTaskId: 'root-p5', kind: 'model', model: 'model-std',
    startedAt: T0 - MIN, endedAt: null, inputTokens: null, outputTokens: null,
    status: 'reserved', reservedCost: 6000, settledCost: null, confirmedCost: null },
  { callId: 'E0', area: PROJECT_A, rootTaskId: 'root-old', kind: 'model', model: 'model-std',
    startedAt: Date.UTC(2026, 10, 30, 12), endedAt: Date.UTC(2026, 10, 30, 12, 1), inputTokens: 10, outputTokens: 10,
    status: 'settled', reservedCost: 100, settledCost: 60, confirmedCost: 60 }
];

export const PRICES = [{ model: 'model-std', inputRate: 1, outputRate: 5, currency: 'USD', asOf: '2026-12-01' }];

export const LIMITS = [
  { scope: 'installation', period: 'month', cost: 20000 },
  { scope: 'installation', period: 'day', cost: 12000 },
  { scope: 'guardian', period: 'day', cost: 1000 },
  { scope: 'project:PAY', period: 'week', calls: 4 },
  { scope: 'personal:acct-mina', period: 'day', cost: 10000 }
];

export function fakeUsage() {
  return {
    currency: 'USD',
    entries: () => structuredClone(USAGE),
    prices: () => structuredClone(PRICES),
    limits: () => structuredClone(LIMITS)
  };
}
