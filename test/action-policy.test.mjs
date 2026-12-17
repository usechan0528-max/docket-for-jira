import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decideAction, evaluatePolicy, defaultMode, approvalTtlMs, ROLE_PRESETS, presetForJob, presetModes,
  comparePreset, LEADER_PRESETS, matchRule, previewAutomation, resolveInstructionConflicts,
  grantException, useException, FIRST_INTEGRATION_LAYER, LOCKED_ACTIONS
} from '../dist/domain/policy/index.js';
import {
  HOUR, DAY, T0, MINA, JIN, ALEX, AGENT, PAY, OPS, aiActor, userActor, ctx, policy, layer
} from './fixtures/policy-scenario.mjs';

const deepFreeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
};

const automationRule = (overrides = {}) => ({
  id: 'rule-remind', version: 3, ownerId: MINA,
  when: { events: ['issue_overdue'] },
  who: { agentIds: [AGENT] },
  where: { projectIds: [PAY] },
  if: { statuses: ['In Progress'], maxRuns: 5 },
  then: { action: 'remind', mode: 'automatic' },
  expiresAt: T0 + 7 * DAY,
  ...overrides
});

// ---- catalog and defaults ----

test('default modes follow the permission table', () => {
  for (const a of ['read', 'analyze', 'track', 'private_draft']) assert.equal(defaultMode(a), 'automatic');
  for (const a of ['remind', 'notify', 'share', 'post_comment', 'create_issue', 'change_assignee',
    'change_priority', 'change_due', 'change_label', 'transition', 'save_memory', 'change_settings',
    'convert_private_task']) assert.equal(defaultMode(a), 'require_approval');
  for (const a of ['delete_issue', 'change_permission', 'approve_on_behalf']) assert.equal(defaultMode(a), 'disabled');
  assert.deepEqual([...LOCKED_ACTIONS].sort(), ['approve_on_behalf', 'change_permission', 'delete_issue']);
});

test('approval validity defaults are 24h, 12h, 4h and 7d', () => {
  assert.equal(approvalTtlMs('post_comment'), 24 * HOUR);
  assert.equal(approvalTtlMs('remind'), 24 * HOUR);
  assert.equal(approvalTtlMs('create_issue'), 24 * HOUR);
  assert.equal(approvalTtlMs('change_assignee'), 12 * HOUR);
  assert.equal(approvalTtlMs('change_due'), 12 * HOUR);
  assert.equal(approvalTtlMs('transition'), 4 * HOUR);
  assert.equal(approvalTtlMs('save_memory'), 7 * DAY);
  assert.equal(approvalTtlMs('change_settings'), 7 * DAY);
  assert.equal(approvalTtlMs('read'), null);
});

test('analysis is automatic and writes require approval from the real user by default', () => {
  const read = decideAction(policy(), ctx('analyze'));
  assert.equal(read.outcome, 'allow');
  const write = decideAction(policy(), ctx('post_comment'));
  assert.equal(write.outcome, 'require_approval');
  assert.equal(write.approvalTtlMs, 24 * HOUR);
  assert.deepEqual(write.requirements, [{ id: 'default', mode: 'single', approvers: [MINA] }]);
  assert.match(write.policyVersion, /^[0-9a-f]{64}$/);
});

test('evaluatePolicy is an alias with (actor, target, action, policy) arguments', () => {
  const c = ctx('transition');
  const a = evaluatePolicy(c.actor, c.target, 'transition', policy(), c);
  assert.deepEqual(a, decideAction(policy(), c));
});

// ---- precedence ----

test('Disabled wins over Require approval and Automatic across layers', () => {
  const p = policy([
    layer('proj', 'project', { change_assignee: 'automatic' }),
    layer('team', 'team', { change_assignee: 'disabled' }),
    layer('agent', 'agent', { change_assignee: 'require_approval' })
  ]);
  const d = decideAction(p, ctx('change_assignee'));
  assert.equal(d.outcome, 'deny');
  assert.equal(d.code, 'DISABLED');
  assert.ok(d.appliedRules.some(r => r.id === 'team'));
});

test('Require approval wins over Automatic and approval requirements accumulate', () => {
  const p = policy([
    layer('proj', 'project', { transition: 'require_approval' },
      { approvals: { transition: { id: 'lead', mode: 'single', approvers: [JIN] } } }),
    layer('team', 'team', { transition: 'automatic' },
      { approvals: { transition: { id: 'qa', mode: 'all', approvers: [ALEX, MINA] } } })
  ]);
  const d = decideAction(p, ctx('transition'));
  assert.equal(d.outcome, 'require_approval');
  // The real user's own confirmation is always kept alongside policy approvers.
  assert.deepEqual(d.requirements.map(r => r.id).sort(), ['default', 'lead', 'qa']);
});

test('a layer may add approvers without setting a mode', () => {
  const p = policy([layer('proj', 'project', {}, { approvals: { post_comment: { id: 'lead', mode: 'single', approvers: [JIN] } } })]);
  const d = decideAction(p, ctx('post_comment'));
  assert.deepEqual(d.requirements.map(r => r.id), ['default', 'lead']);
  assert.equal(decideAction(p, ctx('analyze')).requirements.length, 0);
});

test('layers can only shorten approval validity', () => {
  const p = policy([
    layer('a', 'project', {}, { approvalTtlMs: { post_comment: 2 * HOUR } }),
    layer('b', 'team', {}, { approvalTtlMs: { post_comment: 48 * HOUR } })
  ]);
  assert.equal(decideAction(p, ctx('post_comment')).approvalTtlMs, 2 * HOUR);
});

test('first integration layer disables every Jira write', () => {
  const p = policy([FIRST_INTEGRATION_LAYER]);
  for (const a of ['post_comment', 'create_issue', 'transition', 'change_label', 'change_due']) {
    assert.equal(decideAction(p, ctx(a)).code, 'DISABLED', a);
  }
  assert.equal(decideAction(p, ctx('analyze')).outcome, 'allow');
});

// ---- hard prohibitions and server-enforced permission ----

test('AI deletion, permission change and approval on behalf are always denied', () => {
  const loose = policy([layer('x', 'project', {
    delete_issue: 'automatic', change_permission: 'automatic', approve_on_behalf: 'automatic'
  })], [automationRule({ then: { action: 'delete_issue', mode: 'automatic' } })]);
  for (const a of ['delete_issue', 'change_permission', 'approve_on_behalf']) {
    const d = decideAction(loose, ctx(a));
    assert.equal(d.outcome, 'deny', a);
    assert.equal(d.code, 'ACTION_FORBIDDEN', a);
    assert.equal(decideAction(loose, ctx(a, { actor: userActor() })).outcome, 'deny');
  }
});

test('a policy can only tighten: missing or unknown Jira permission denies', () => {
  const open = policy([], [automationRule()]);
  const base = ctx('remind', { event: 'issue_overdue' });
  assert.equal(decideAction(open, base).outcome, 'allow');
  assert.equal(decideAction(open, { ...base, jiraPermission: 'denied' }).code, 'JIRA_PERMISSION_DENIED');
  assert.equal(decideAction(open, { ...base, jiraPermission: 'unknown' }).code, 'JIRA_PERMISSION_DENIED');
  assert.equal(decideAction(policy(), ctx('analyze', { jiraPermission: 'unknown' })).outcome, 'deny');
});

test('system limits cannot be bypassed by rules', () => {
  const p = policy([], [automationRule()]);
  const over = ctx('remind', { event: 'issue_overdue', usage: { jiraWritesInWindow: 0, notificationsInWindow: 30, ruleRuns: {} } });
  assert.equal(decideAction(p, over).code, 'LIMIT_EXCEEDED');
  const writes = ctx('post_comment', { usage: { jiraWritesInWindow: 20, notificationsInWindow: 0, ruleRuns: {} } });
  assert.equal(decideAction(p, writes).code, 'LIMIT_EXCEEDED');
});

test('only the user starts a private task conversion', () => {
  assert.equal(decideAction(policy(), ctx('convert_private_task')).code, 'USER_ONLY');
  assert.equal(decideAction(policy(), ctx('convert_private_task', { initiatedBy: 'schedule', actor: userActor() })).code, 'USER_ONLY');
  const d = decideAction(policy(), ctx('convert_private_task', { actor: userActor() }));
  assert.equal(d.outcome, 'require_approval');
});

test('rejects malformed context fail-closed', () => {
  assert.equal(decideAction(policy(), ctx('teleport')).code, 'INVALID_INPUT');
  assert.equal(decideAction(policy(), ctx('read', { actor: { kind: 'ai', userId: '' } })).code, 'INVALID_INPUT');
});

// ---- presets ----

test('five role presets map jobs to starting points', () => {
  assert.deepEqual(Object.keys(ROLE_PRESETS).sort(), ['assistant', 'collaborator', 'custom', 'operator', 'read_only']);
  assert.equal(presetForJob('Risk Analyst'), 'read_only');
  assert.equal(presetForJob('Work Coach'), 'read_only');
  assert.equal(presetForJob('Reporter'), 'assistant');
  assert.equal(presetForJob('Personal Assistant'), 'assistant');
  assert.equal(presetForJob('QA Engineer'), 'collaborator');
  assert.equal(presetForJob('Follow-up Manager'), 'collaborator');
  assert.equal(presetForJob('PM'), 'operator');
  assert.equal(presetForJob('Release Manager'), 'operator');
  assert.equal(presetForJob('Something new'), 'read_only');
});

test('presets never make locked actions available and read only blocks writes', () => {
  for (const name of Object.keys(ROLE_PRESETS)) {
    const modes = presetModes(name);
    for (const a of LOCKED_ACTIONS) assert.equal(modes[a], 'disabled', `${name} ${a}`);
  }
  const p = policy([layer('agent', 'agent', presetModes('read_only'))]);
  assert.equal(decideAction(p, ctx('post_comment')).code, 'DISABLED');
  assert.equal(decideAction(p, ctx('analyze')).outcome, 'allow');
  const op = policy([layer('agent', 'agent', presetModes('operator'))]);
  assert.equal(decideAction(op, ctx('transition')).outcome, 'require_approval');
});

test('comparePreset lists the actions that would change before applying', () => {
  const current = presetModes('assistant');
  const diff = comparePreset(current, 'collaborator');
  assert.ok(diff.length > 0);
  assert.ok(diff.some(c => c.action === 'post_comment' && c.from === 'disabled' && c.to === 'require_approval'));
  assert.deepEqual(comparePreset(current, 'assistant'), []);
});

test('leader presets never widen execution', () => {
  assert.deepEqual(Object.keys(LEADER_PRESETS).sort(), ['advisor', 'coordinator', 'custom', 'director', 'manager']);
  const base = ctx('post_comment');
  const viaCoordinator = { ...base, leader: { preset: 'coordinator', delegatedActions: ['post_comment'] } };
  assert.equal(decideAction(policy(), viaCoordinator).code, 'LEADER_SCOPE');
  const viaDirector = { ...base, leader: { preset: 'director', delegatedActions: ['post_comment'] } };
  assert.equal(decideAction(policy(), viaDirector).outcome, 'require_approval');
  const notDelegated = { ...base, leader: { preset: 'director', delegatedActions: [] } };
  assert.equal(decideAction(policy(), notDelegated).code, 'LEADER_SCOPE');
  const reads = { ...ctx('analyze'), leader: { preset: 'coordinator', delegatedActions: [] } };
  assert.equal(decideAction(policy(), reads).outcome, 'allow');
});

// ---- WHEN / WHO / WHERE / IF / THEN ----

test('a matching automation rule allows automatic execution within count and period', () => {
  const p = policy([], [automationRule()]);
  const c = ctx('remind', { event: 'issue_overdue' });
  const d = decideAction(p, c);
  assert.equal(d.outcome, 'allow');
  assert.ok(d.appliedRules.some(r => r.id === 'rule-remind' && r.version === 3));
});

test('outside rule conditions no automatic execution happens', () => {
  const p = policy([], [automationRule()]);
  const cases = [
    ctx('remind', { event: 'issue_created' }),                                    // WHEN
    ctx('remind', { event: 'issue_overdue', actor: aiActor(MINA, 'agent-other') }), // WHO
    ctx('remind', { event: 'issue_overdue', target: { projectId: OPS, status: 'In Progress' } }), // WHERE
    ctx('remind', { event: 'issue_overdue', target: { projectId: PAY, status: 'Done' } }),          // IF
    ctx('remind', { event: 'issue_overdue', usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: { 'rule-remind': 5 } } }),
    ctx('remind', { event: 'issue_overdue', now: T0 + 7 * DAY })                    // expired
  ];
  for (const c of cases) assert.equal(decideAction(p, c).outcome, 'require_approval');
});

test('automation rules without explicit count or expiry are ignored', () => {
  const noCount = automationRule({ if: { statuses: ['In Progress'] } });
  const noExpiry = automationRule({ expiresAt: undefined });
  for (const r of [noCount, noExpiry]) {
    assert.equal(decideAction(policy([], [r]), ctx('remind', { event: 'issue_overdue' })).outcome, 'require_approval');
  }
});

test('explicit Require approval in a layer outranks an automation rule', () => {
  const p = policy([layer('proj', 'project', { remind: 'require_approval' })], [automationRule()]);
  assert.equal(decideAction(p, ctx('remind', { event: 'issue_overdue' })).outcome, 'require_approval');
});

test('rules can tighten and add approvers but never automate non-skippable confirmations', () => {
  const tighten = automationRule({ id: 'r2', then: { action: 'analyze', mode: 'disabled' } });
  assert.equal(decideAction(policy([], [tighten]), ctx('analyze', { event: 'issue_overdue' })).code, 'DISABLED');
  const approver = automationRule({ id: 'r3', then: { action: 'transition', mode: 'require_approval',
    approval: { id: 'r3', mode: 'single', approvers: [JIN] } } });
  const d = decideAction(policy([], [approver]), ctx('transition', { event: 'issue_overdue' }));
  assert.deepEqual(d.requirements.map(r => r.id).sort(), ['default', 'r3']);
  for (const action of ['post_comment', 'save_memory', 'convert_private_task']) {
    const r = automationRule({ id: 'auto', then: { action, mode: 'automatic' } });
    const actor = action === 'convert_private_task' ? userActor() : aiActor();
    assert.equal(decideAction(policy([], [r]), ctx(action, { event: 'issue_overdue', actor })).outcome, 'require_approval', action);
  }
});

test('matchRule reports the failing clause', () => {
  const r = automationRule();
  assert.deepEqual(matchRule(r, ctx('remind', { event: 'issue_overdue' })), { matched: true });
  assert.deepEqual(matchRule(r, ctx('remind', { event: 'x' })), { matched: false, clause: 'when' });
  assert.deepEqual(matchRule(r, ctx('remind', { event: 'issue_overdue', target: { projectId: OPS } })), { matched: false, clause: 'where' });
});

test('automation preview shows examples, count, impact, cost and stop method with zero writes', () => {
  const rule = deepFreeze(automationRule());
  const p = deepFreeze(policy([], [rule]));
  const samples = deepFreeze([
    { projectId: PAY, issueKey: 'PAY-142', status: 'In Progress' },
    { projectId: PAY, issueKey: 'PAY-150', status: 'Done' },
    { projectId: OPS, issueKey: 'OPS-1', status: 'In Progress' },
    { projectId: PAY, issueKey: 'PAY-151', status: 'In Progress' }
  ]);
  const preview = previewAutomation(rule, p, samples, {
    now: T0, actor: aiActor(), event: 'issue_overdue', costPerRun: 2, jiraPermission: 'granted'
  });
  assert.deepEqual(preview.examples.map(e => e.issueKey), ['PAY-142', 'PAY-151']);
  assert.deepEqual(preview.excluded.map(e => [e.issueKey, e.clause]), [['PAY-150', 'if'], ['OPS-1', 'where']]);
  assert.equal(preview.expectedRuns, 2);
  assert.equal(preview.estimatedCost, 4);
  assert.equal(preview.action, 'remind');
  assert.equal(preview.automatic, true);
  assert.match(preview.stopMethod, /Pause rule/);
  assert.equal(preview.writes, 0);
});

test('preview caps expected runs at the rule count and reports locked actions as not automatic', () => {
  const rule = automationRule({ if: { maxRuns: 1 } });
  const samples = [{ projectId: PAY, issueKey: 'A' }, { projectId: PAY, issueKey: 'B' }];
  const pv = previewAutomation(rule, policy([], [rule]), samples, { now: T0, actor: aiActor(), event: 'issue_overdue', costPerRun: 1, jiraPermission: 'granted' });
  assert.equal(pv.expectedRuns, 1);
  const bad = automationRule({ then: { action: 'delete_issue', mode: 'automatic' } });
  const pv2 = previewAutomation(bad, policy([], [bad]), samples, { now: T0, actor: aiActor(), event: 'issue_overdue', costPerRun: 1, jiraPermission: 'granted' });
  assert.equal(pv2.automatic, false);
  assert.equal(pv2.expectedRuns, 0);
});

// ---- instruction conflicts and exceptions ----

const instruction = (mode, extra = {}) => ({
  id: `ins-${mode}`, version: 2, level: 'team', text: 'Do not post on Fridays.', conflictMode: mode,
  authorizers: [JIN], allowScopedException: false, ...extra
});
const conflict = (rule, extra = {}) => ({
  rule, requestedBy: MINA, issueKey: 'PAY-142', impact: 'Comment would post on Friday.',
  alternatives: ['Schedule for Monday'], ...extra
});

test('four conflict modes resolve with the applied text, impact, alternatives and permission', () => {
  const r = m => resolveInstructionConflicts([conflict(instruction(m))], { now: T0, exceptions: [] });
  assert.equal(r('flexible').outcome, 'adjusted');
  const confirm = r('confirm_before_override');
  assert.equal(confirm.outcome, 'needs_confirmation');
  assert.equal(confirm.items[0].display.appliedText, 'Do not post on Fridays.');
  assert.equal(confirm.items[0].display.impact, 'Comment would post on Friday.');
  assert.deepEqual(confirm.items[0].display.alternatives, ['Schedule for Monday']);
  assert.deepEqual(confirm.items[0].display.requiredPermission, { kind: 'requester', accountIds: [MINA] });
  const auth = r('require_authorization');
  assert.equal(auth.outcome, 'needs_authorization');
  assert.deepEqual(auth.items[0].display.requiredPermission, { kind: 'authorizer', accountIds: [JIN] });
  assert.equal(r('strict').outcome, 'blocked');
});

test('the most restrictive conflict wins and protected categories never take exceptions', () => {
  const both = resolveInstructionConflicts([
    conflict(instruction('flexible')), conflict(instruction('strict'))
  ], { now: T0, exceptions: [] });
  assert.equal(both.outcome, 'blocked');
  for (const cat of ['access', 'consent', 'system_safety', 'budget_cap']) {
    const ins = instruction('flexible', { protectedCategory: cat });
    assert.equal(resolveInstructionConflicts([conflict(ins)], { now: T0, exceptions: [] }).outcome, 'blocked');
    const g = grantException(conflict(ins), { id: 'e', grantedBy: userActor(MINA), scope: { kind: 'once' }, reason: 'x', now: T0 });
    assert.equal(g.ok, false);
    assert.equal(g.code, 'EXCEPTION_NOT_ALLOWED');
  }
});

test('confirm before override grants a one-time exception that cannot be reused', () => {
  const c = conflict(instruction('confirm_before_override'));
  const g = grantException(c, { id: 'exc-1', grantedBy: userActor(MINA), scope: { kind: 'once' }, reason: 'Hotfix', now: T0 });
  assert.equal(g.ok, true);
  assert.equal(g.value.ruleVersion, 2);
  assert.equal(g.value.grantedBy, MINA);
  assert.equal(g.value.reason, 'Hotfix');
  assert.ok(g.value.expiresAt > T0);
  const resolved = resolveInstructionConflicts([c], { now: T0 + 1, exceptions: [g.value] });
  assert.equal(resolved.outcome, 'proceed');
  assert.equal(resolved.items[0].exceptionId, 'exc-1');
  const use = { ruleId: c.rule.id, ruleVersion: 2, issueKey: 'PAY-142', now: T0 + 2 };
  const first = useException(g.value, use);
  assert.equal(first.ok, true);
  const second = useException(first.value, use);
  assert.deepEqual([second.ok, second.code], [false, 'EXCEPTION_USED']);
  assert.equal(resolveInstructionConflicts([c], { now: T0 + 3, exceptions: [first.value] }).outcome, 'needs_confirmation');
});

test('exceptions are rejected for AI, wrong confirmer, strict rules and unauthorized scopes', () => {
  const confirm = conflict(instruction('confirm_before_override'));
  const g = (c, grant) => grantException(c, { id: 'e', reason: 'r', now: T0, scope: { kind: 'once' }, ...grant });
  assert.equal(g(confirm, { grantedBy: aiActor() }).code, 'AI_CANNOT_AUTHORIZE');
  assert.equal(g(confirm, { grantedBy: userActor(ALEX) }).code, 'NOT_AUTHORIZED');
  assert.equal(g(conflict(instruction('strict')), { grantedBy: userActor(MINA) }).code, 'EXCEPTION_NOT_ALLOWED');
  const auth = conflict(instruction('require_authorization'));
  assert.equal(g(auth, { grantedBy: userActor(MINA) }).code, 'NOT_AUTHORIZED');
  assert.equal(g(auth, { grantedBy: userActor(JIN) }).ok, true);
  assert.equal(g(auth, { grantedBy: userActor(JIN), scope: { kind: 'issue', issueKey: 'PAY-142', expiresAt: T0 + DAY } }).code, 'SCOPE_NOT_ALLOWED');
  assert.equal(g(conflict(instruction('flexible')), { grantedBy: userActor(MINA) }).code, 'EXCEPTION_NOT_NEEDED');
});

test('issue scoped exceptions respect issue, rule version and expiry', () => {
  const ins = instruction('require_authorization', { allowScopedException: true, maxExceptionMs: 3 * DAY });
  const c = conflict(ins);
  const tooLong = grantException(c, { id: 'e', grantedBy: userActor(JIN), reason: 'r', now: T0,
    scope: { kind: 'issue', issueKey: 'PAY-142', expiresAt: T0 + 4 * DAY } });
  assert.equal(tooLong.code, 'SCOPE_NOT_ALLOWED');
  const g = grantException(c, { id: 'e2', grantedBy: userActor(JIN), reason: 'Release week', now: T0,
    scope: { kind: 'issue', issueKey: 'PAY-142', expiresAt: T0 + DAY } });
  assert.equal(g.ok, true);
  const use = (over = {}) => useException(g.value, { ruleId: ins.id, ruleVersion: 2, issueKey: 'PAY-142', now: T0 + HOUR, ...over });
  const once = use();
  assert.equal(once.ok, true);
  assert.equal(useException(once.value, { ruleId: ins.id, ruleVersion: 2, issueKey: 'PAY-142', now: T0 + 2 * HOUR }).ok, true);
  assert.equal(use({ issueKey: 'PAY-151' }).code, 'EXCEPTION_SCOPE');
  assert.equal(use({ ruleVersion: 3 }).code, 'EXCEPTION_STALE');
  assert.equal(use({ now: T0 + DAY }).code, 'EXCEPTION_EXPIRED');
  const otherIssue = resolveInstructionConflicts([conflict(ins, { issueKey: 'PAY-151' })], { now: T0, exceptions: [g.value] });
  assert.equal(otherIssue.outcome, 'needs_authorization');
});

test('sha256 and stable stringify are deterministic', async () => {
  const { sha256, stableStringify } = await import('../dist/domain/policy/index.js');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('한글'.repeat(40)).length, 64);
  assert.equal(stableStringify({ b: 1, a: [2, { d: 3, c: undefined }] }), '{"a":[2,{"d":3}],"b":1}');
});

test('decisions do not mutate inputs', () => {
  const p = deepFreeze(policy([layer('x', 'project', { transition: 'require_approval' })], [automationRule()]));
  const c = deepFreeze(ctx('transition'));
  assert.doesNotThrow(() => decideAction(p, c));
});
