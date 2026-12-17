// Shared fake inputs for action-policy and approval-inbox tests. No network, no real accounts.
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
export const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);

export const MINA = 'acct-mina';
export const JIN = 'acct-jin';
export const ALEX = 'acct-alex';
export const SORA = 'acct-sora';
export const AGENT = 'agent-pm-1';

export const PAY = 'proj-pay';
export const OPS = 'proj-ops';

export const aiActor = (userId = MINA, agentId = AGENT) => ({ kind: 'ai', userId, agentId });
export const userActor = (userId = MINA) => ({ kind: 'user', userId });

export function ctx(action, overrides = {}) {
  return {
    actor: aiActor(),
    initiatedBy: 'user',
    action,
    target: { projectId: PAY, issueKey: 'PAY-142', status: 'In Progress', fields: { priority: 'High' } },
    now: T0,
    jiraPermission: 'granted',
    usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} },
    ...overrides
  };
}

export const LIMITS = { maxJiraWritesPerWindow: 20, maxNotificationsPerWindow: 30 };

export function policy(layers = [], rules = [], limits = LIMITS) {
  return { layers, rules, limits };
}

export function layer(id, level, modes, extra = {}) {
  return { id, level, version: 1, modes, ...extra };
}
