// Fake ports for approval-inbox tests: manual clock, in-memory store, fake Jira permissions and versions.
import { InMemoryApprovalStore, ManualClock } from '../../dist/domain/approvals/index.js';
import { T0, MINA, JIN, ALEX, SORA, AGENT, PAY, LIMITS } from './policy-scenario.mjs';

export const INSTALL = 'inst-1';
export const minaUser = { installationId: INSTALL, accountId: MINA };
export const minaAgent = { installationId: INSTALL, accountId: MINA, agentId: AGENT };
export const jinUser = { installationId: INSTALL, accountId: JIN };
export const alexUser = { installationId: INSTALL, accountId: ALEX };
export const soraUser = { installationId: INSTALL, accountId: SORA };

export function harness({ layers = [], rules = [] } = {}) {
  const clock = new ManualClock(T0);
  const store = new InMemoryApprovalStore();
  const versions = new Map([['PAY-142', 'v1'], ['PAY-150', 'v1'], ['PAY-151', 'v1'], ['OPS-1', 'v1']]);
  const noView = new Set();          // `${account}|${issueKey}`
  const noJira = new Set();          // `${account}|${action}`
  const ineligible = new Set();      // approver accounts
  const calls = { policyLoads: 0 };
  const policyState = { layers, rules };
  let seq = 0;
  const ports = {
    store,
    clock,
    ids: { next: () => `apr-${++seq}` },
    targets: { currentVersion: async target => versions.get(target.issueKey ?? target.projectId) ?? null },
    permissions: {
      canViewTarget: async (account, target) => (noView.has(`${account}|${target.issueKey}`) ? 'denied' : 'granted'),
      jiraPermission: async (account, action) => (noJira.has(`${account}|${action}`) ? 'denied' : 'granted'),
      isEligibleApprover: async account => !ineligible.has(account)
    },
    policy: {
      load: async () => {
        calls.policyLoads++;
        return { policy: { layers: policyState.layers, rules: policyState.rules, limits: LIMITS },
          usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} } };
      }
    }
  };
  return { ports, clock, store, versions, noView, noJira, ineligible, calls, policyState };
}

let keySeq = 0;
export const key = () => `idem-${++keySeq}`;

export function draft(overrides = {}) {
  return {
    action: 'post_comment',
    target: { projectId: PAY, issueKey: 'PAY-142' },
    before: { comment: null },
    after: { comment: 'Jin, please confirm the release approval.' },
    reason: 'Follow up on the missing release approval.',
    evidence: [{ sourceId: 'PAY-142/C1', revision: '3' }],
    visibility: 'project',
    risk: 'medium',
    costEstimate: 1,
    links: { taskId: 'task-7', conversationId: 'conv-3' },
    idempotencyKey: key(),
    ...overrides
  };
}
