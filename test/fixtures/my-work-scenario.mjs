// Fake Jira work items and assessed requests for My Tasks. Invented keys and accounts only.
import { MINA, ALEX } from './workspace-scenario.mjs';

export const JIRA_ITEMS = [
  {
    issueId: '10142', issueKey: 'PAY-142', projectId: 'PAY', summary: 'Release 2.4 deployment review',
    status: { name: 'In Progress', category: 'indeterminate' }, assigneeId: MINA, priority: 'High',
    dueDate: '2026-12-18', watcherIds: [MINA],
    links: [{ type: 'blocks', issueId: '10200', assigneeId: ALEX }]
  },
  {
    issueId: '20007', issueKey: 'OPS-7', projectId: 'OPS', summary: 'Rotate staging certificates',
    status: { name: 'To Do', category: 'new' }, assigneeId: ALEX, priority: 'Medium',
    dueDate: '2026-12-20', watcherIds: [MINA], links: []
  },
  {
    issueId: '10151', issueKey: 'PAY-151', projectId: 'PAY', summary: 'Payment retry limits',
    status: { name: 'In Progress', category: 'indeterminate' }, assigneeId: ALEX, priority: 'Low',
    dueDate: '2026-12-22', watcherIds: [], links: [{ type: 'blocks', issueId: '10160', assigneeId: MINA }]
  },
  {
    issueId: '10160', issueKey: 'PAY-160', projectId: 'PAY', summary: 'Retry dashboard',
    status: { name: 'To Do', category: 'new' }, assigneeId: MINA, priority: null,
    dueDate: '2026-12-19', watcherIds: [], links: [{ type: 'is_blocked_by', issueId: '10151', assigneeId: ALEX }]
  },
  {
    issueId: '30003', issueKey: 'MKT-3', projectId: 'MKT', summary: 'Campaign copy',
    status: { name: 'To Do', category: 'new' }, assigneeId: MINA, priority: 'Highest',
    dueDate: '2026-12-18', watcherIds: [], links: []
  },
  {
    issueId: '40009', issueKey: 'SEC-9', projectId: 'SEC', summary: 'Restricted incident',
    status: { name: 'To Do', category: 'new' }, assigneeId: MINA, priority: 'Highest',
    dueDate: '2026-12-18', watcherIds: [], links: []
  }
];

function request(id, issueId, requesterId, responderIds, extra = {}) {
  return {
    id, issueId, sourceId: id.split('/')[1]?.split('#')[0] ?? 'C1', unit: 0, requesterId, responderIds,
    assignment: 'single', kind: 'approval', deliverable: 'Deployment approval', requestedAt: '2026-12-17T01:00:00.000Z',
    due: null, state: 'waiting', reasons: [], risks: [], replyLinked: false, outcome: null, fulfilledBy: null,
    promisedDate: null, evidence: [], ...extra
  };
}

export const REQUESTS = [
  request('PAY-142/C1#0', '10142', ALEX, [MINA], { due: { date: '2026-12-18', kind: 'explicit' } }),
  request('PAY-142/C1#1', '10142', ALEX, [MINA], { deliverable: 'QA evidence', kind: 'delivery', reasons: ['promised'], promisedDate: '2026-12-19' }),
  request('PAY-151/C4#0', '10151', MINA, [ALEX], { deliverable: 'Retry limit answer', kind: 'answer' }),
  request('PAY-142/C2#0', '10142', ALEX, [MINA], { state: 'needs_review', reasons: ['conflicting_evidence'] }),
  request('SEC-9/C1#0', '40009', ALEX, [MINA])
];

export const readableExceptSec = (ctx, issueId) => issueId !== '40009';
