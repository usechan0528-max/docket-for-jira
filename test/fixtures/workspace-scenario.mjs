// Fake ports for the personal workspace tests. No network, no real accounts or tokens.
import {
  createWorkspace, InMemoryRecordStore, InMemoryDerivedLedger, ManualClock
} from '../../dist/domain/workspace/index.js';

export const INSTALL = 'install-test-1';
export const MINA = 'acc-mina-0001';
export const ALEX = 'acc-alex-0002';
export const KST = 'Asia/Seoul';

export const minaCtx = { installationId: INSTALL, accountId: MINA, timeZone: KST };
export const alexCtx = { installationId: INSTALL, accountId: ALEX, timeZone: KST };

export const TEAMS = [
  {
    teamId: 'team-mina-main', installationId: INSTALL, ownerId: MINA, scope: 'personal', active: true,
    members: [
      { agentId: 'agent-pm', role: 'leader', joinedAt: '2026-12-01T00:00:00.000Z' },
      { agentId: 'agent-qa', role: 'member', joinedAt: '2026-12-01T00:00:00.000Z' }
    ]
  },
  {
    teamId: 'team-mina-coach', installationId: INSTALL, ownerId: MINA, scope: 'personal', active: true,
    members: [{ agentId: 'agent-coach', role: 'leader', joinedAt: '2026-12-01T00:00:00.000Z' }]
  },
  {
    teamId: 'team-project-pay', installationId: INSTALL, ownerId: ALEX, scope: 'shared', active: true,
    members: [{ agentId: 'agent-project', role: 'leader', joinedAt: '2026-12-01T00:00:00.000Z' }]
  },
  {
    teamId: 'team-alex-main', installationId: INSTALL, ownerId: ALEX, scope: 'personal', active: true,
    members: [{ agentId: 'agent-alex', role: 'leader', joinedAt: '2026-12-01T00:00:00.000Z' }]
  }
];

export function fakeDirectory(teams = TEAMS) {
  const list = teams.map(team => structuredClone(team));
  return {
    teams: list,
    async team(installationId, teamId) {
      return list.find(t => t.installationId === installationId && t.teamId === teamId) ?? null;
    },
    async personalTeams(installationId, ownerId) {
      return list.filter(t => t.installationId === installationId && t.ownerId === ownerId && t.scope === 'personal');
    },
    join(teamId, member) {
      list.find(t => t.teamId === teamId).members.push(member);
    }
  };
}

export function fakeRunControl() {
  const stopped = [];
  return {
    stopped,
    async stopTask(scope, taskId, reason) { stopped.push({ ownerId: scope.ownerId, taskId, reason }); }
  };
}

export function fakeJira(items = [], readable = null) {
  const calls = { writes: 0 };
  return {
    calls,
    items,
    async workItems() { return { items: structuredClone(items), complete: true }; },
    async canRead(ctx, issueId) { return readable ? readable(ctx, issueId) : true; }
  };
}

export function fakeRequests(requests = []) {
  return { async requestsFor() { return structuredClone(requests); } };
}

export function setup(options = {}) {
  const store = new InMemoryRecordStore();
  const clock = new ManualClock(options.now ?? '2026-12-18T00:00:00.000Z');
  const directory = fakeDirectory(options.teams);
  const runs = fakeRunControl();
  const ledger = new InMemoryDerivedLedger();
  const jira = options.jira ?? fakeJira();
  const requests = options.requests ?? fakeRequests();
  const ws = createWorkspace({ store, clock, directory, runs, ledger, jira, requests });
  return { ws, store, clock, directory, runs, ledger, jira, requests };
}

let counter = 0;
export function mutation(input, expectedVersion, key) {
  counter += 1;
  const base = { requestId: `req-${counter}`, idempotencyKey: key ?? `key-${counter}`, input };
  return expectedVersion === undefined ? base : { ...base, expectedVersion };
}

export function ok(result) {
  if (!result.ok) throw new Error(`Expected ok, got ${result.code}: ${result.safeMessage}`);
  return result.data;
}

export const scopeOf = ctx => ({ installationId: ctx.installationId, area: 'personal', ownerId: ctx.accountId });
export const PM = { agentId: 'agent-pm', teamId: 'team-mina-main' };
export const QA = { agentId: 'agent-qa', teamId: 'team-mina-main' };
export const COACH = { agentId: 'agent-coach', teamId: 'team-mina-coach' };
export const PROJECT_AGENT = { agentId: 'agent-project', teamId: 'team-project-pay' };
