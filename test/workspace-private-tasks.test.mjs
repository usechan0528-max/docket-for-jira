import test from 'node:test';
import assert from 'node:assert/strict';
import { recurrenceDates, trackedMinutes, decideAiAccess } from '../dist/domain/workspace/index.js';
import {
  setup, mutation, ok, minaCtx, alexCtx, scopeOf, PM, QA, COACH, PROJECT_AGENT, MINA
} from './fixtures/workspace-scenario.mjs';

const MINA_SCOPE = scopeOf(minaCtx);

async function create(ws, input, key) {
  return ok(await ws.createTask(minaCtx, mutation(input, undefined, key)));
}

async function command(ws, task, cmd) {
  return ok(await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: cmd }, task.version)));
}

test('a new task has no AI access when no default personal team is set', async () => {
  const { ws } = setup();
  const task = await create(ws, { title: 'Draft release checklist', notes: 'private salary note' });
  assert.equal(task.ownerId, MINA);
  assert.equal(task.access.mode, 'none');
  const decision = await ws.ai.decide(MINA_SCOPE, PM, task.id);
  assert.deepEqual(decision, { allowed: false, reason: 'no_ai_access' });
  const search = await ws.ai.search(MINA_SCOPE, PM, 'release');
  assert.equal(search.count, 0);
  assert.deepEqual(search.items, []);
});

test('the default personal team becomes the initial AI access only for tasks created afterwards', async () => {
  const { ws } = setup();
  const before = await create(ws, { title: 'Before default' });
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  const after = await create(ws, { title: 'After default' });
  assert.equal(before.access.mode, 'none');
  assert.equal(after.access.mode, 'default_team');
  assert.deepEqual(after.access.teamIds, ['team-mina-main']);
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, after.id)).allowed, true);
  assert.equal((await ws.ai.decide(MINA_SCOPE, COACH, after.id)).reason, 'team_not_allowed');
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, before.id)).reason, 'no_ai_access');
});

test('a shared project team can never be a default team or receive a personal task', async () => {
  const { ws } = setup();
  const shared = await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-project-pay' }));
  assert.equal(shared.ok, false);
  assert.equal(shared.code, 'INVALID_INPUT');
  const foreign = await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-alex-main' }));
  assert.equal(foreign.ok, false);
  const task = await create(ws, { title: 'Personal only' });
  const grant = await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'teams', teamIds: ['team-project-pay'] }, task.version));
  assert.equal(grant.ok, false);
  assert.equal(grant.code, 'INVALID_INPUT');
  assert.equal((await ws.ai.decide(MINA_SCOPE, PROJECT_AGENT, task.id)).allowed, false);
});

test('only the owner can read a personal task and unknown IDs look the same', async () => {
  const { ws } = setup();
  const task = await create(ws, { title: 'Mine' });
  const foreign = await ws.getTask(alexCtx, { requestId: 'r1', taskId: task.id });
  const missing = await ws.getTask(alexCtx, { requestId: 'r2', taskId: 'pt-does-not-exist' });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.code, 'NOT_AVAILABLE');
  assert.deepEqual({ ...foreign, requestId: '' }, { ...missing, requestId: '' });
  const alexList = ok(await ws.listTasks(alexCtx, { requestId: 'r3' }));
  assert.equal(alexList.items.length, 0);
  const update = await ws.taskCommand(alexCtx, mutation({ taskId: task.id, command: { type: 'complete' } }, task.version));
  assert.equal(update.code, 'NOT_AVAILABLE');
  const bad = await ws.listTasks({ installationId: '', accountId: MINA }, { requestId: 'r4' });
  assert.equal(bad.code, 'NOT_AVAILABLE');
});

test('idempotent create, key reuse with a different body and stale versions', async () => {
  const { ws } = setup();
  const first = ok(await ws.createTask(minaCtx, mutation({ title: 'Once' }, undefined, 'create-1')));
  const replay = ok(await ws.createTask(minaCtx, mutation({ title: 'Once' }, undefined, 'create-1')));
  assert.equal(replay.id, first.id);
  assert.equal(ok(await ws.listTasks(minaCtx, { requestId: 'r' })).items.length, 1);
  const conflict = await ws.createTask(minaCtx, mutation({ title: 'Other' }, undefined, 'create-1'));
  assert.equal(conflict.code, 'INVALID_INPUT');
  const updated = await command(ws, first, { type: 'update', patch: { title: 'Once more' } });
  assert.equal(updated.version, first.version + 1);
  const stale = await ws.taskCommand(minaCtx, mutation({ taskId: first.id, command: { type: 'complete' } }, first.version));
  assert.equal(stale.code, 'VERSION_CONFLICT');
  const empty = await ws.createTask(minaCtx, mutation({ title: '   ' }));
  assert.equal(empty.code, 'INVALID_INPUT');
  const badDate = await ws.createTask(minaCtx, mutation({ title: 'x', dueDate: '2026-02-30' }));
  assert.equal(badDate.code, 'INVALID_INPUT');
});

test('a replayed command returns the stored result even after later versions', async () => {
  const { ws } = setup();
  const task = await create(ws, { title: 'Replay' });
  const m = mutation({ taskId: task.id, command: { type: 'checklist.add', text: 'Step A' } }, task.version);
  const once = ok(await ws.taskCommand(minaCtx, m));
  const twice = ok(await ws.taskCommand(minaCtx, m));
  assert.equal(twice.checklist.length, 1);
  assert.equal(twice.version, once.version);
});

test('checklists, completion and soft delete', async () => {
  const { ws } = setup();
  let task = await create(ws, { title: 'Checklist', checklist: ['Read spec', 'Write tests'] });
  assert.deepEqual(task.checklist.map(i => [i.text, i.done]), [['Read spec', false], ['Write tests', false]]);
  task = await command(ws, task, { type: 'checklist.toggle', itemId: task.checklist[0].id, done: true });
  task = await command(ws, task, { type: 'checklist.remove', itemId: task.checklist[1].id });
  assert.deepEqual(task.checklist.map(i => [i.text, i.done]), [['Read spec', true]]);
  task = await command(ws, task, { type: 'complete' });
  assert.equal(task.status, 'done');
  task = await command(ws, task, { type: 'reopen' });
  assert.equal(task.status, 'open');
  const missing = await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: { type: 'checklist.toggle', itemId: 'nope', done: true } }, task.version));
  assert.equal(missing.code, 'INVALID_INPUT');
  await command(ws, task, { type: 'delete' });
  assert.equal((await ws.getTask(minaCtx, { requestId: 'r', taskId: task.id })).code, 'NOT_AVAILABLE');
  assert.equal(ok(await ws.listTasks(minaCtx, { requestId: 'r' })).items.length, 0);
});

test('recurring occurrences keep their own completion state', async () => {
  const { ws } = setup();
  let task = await create(ws, {
    title: 'Weekly sync notes', startDate: '2026-12-07', recurrence: { freq: 'weekly', interval: 1, count: 4 }
  });
  assert.deepEqual(recurrenceDates(task, '2026-12-01', '2027-01-31'), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  task = await command(ws, task, { type: 'occurrence.set', date: '2026-12-14', status: 'done' });
  assert.equal(task.status, 'open');
  assert.equal(task.occurrences['2026-12-14'], 'done');
  const offSchedule = await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: { type: 'occurrence.set', date: '2026-12-15', status: 'done' } }, task.version));
  assert.equal(offSchedule.code, 'INVALID_INPUT');
  const monthly = { startDate: '2027-01-31', recurrence: { freq: 'monthly', interval: 1, until: '2027-05-31' } };
  assert.deepEqual(recurrenceDates(monthly, '2027-01-01', '2027-12-31'), ['2027-01-31', '2027-03-31', '2027-05-31']);
  const everyTwoDays = { startDate: '2026-12-18', recurrence: { freq: 'daily', interval: 2 } };
  assert.deepEqual(recurrenceDates(everyTwoDays, '2026-12-19', '2026-12-24'), ['2026-12-20', '2026-12-22', '2026-12-24']);
});

test('manual entries and the timer keep their source and overlapping time counts once', async () => {
  const { ws, clock } = setup({ now: '2026-12-18T00:30:00.000Z' });
  let task = await create(ws, { title: 'Timed' });
  task = await command(ws, task, { type: 'time.add', start: '2026-12-18T00:00:00.000Z', end: '2026-12-18T01:00:00.000Z' });
  task = await command(ws, task, { type: 'timer.start' });
  const twice = await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: { type: 'timer.start' } }, task.version));
  assert.equal(twice.code, 'INVALID_INPUT');
  clock.set('2026-12-18T01:30:00.000Z');
  task = await command(ws, task, { type: 'timer.stop' });
  assert.equal(task.timer, null);
  assert.deepEqual(task.timeEntries.map(e => e.source), ['manual', 'timer']);
  assert.equal(task.trackedMinutes, 90);
  assert.equal(trackedMinutes([
    { start: '2026-12-18T00:00:00.000Z', end: '2026-12-18T00:10:00.000Z' },
    { start: '2026-12-18T00:20:00.000Z', end: '2026-12-18T00:30:00.000Z' }
  ]), 20);
  const reversed = await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: { type: 'time.add', start: '2026-12-18T03:00:00.000Z', end: '2026-12-18T02:00:00.000Z' } }, task.version));
  assert.equal(reversed.code, 'INVALID_INPUT');
});

test('notes and attachments stay hidden from AI until separately allowed', async () => {
  const { ws } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  const task = await create(ws, {
    title: 'Vendor contract', notes: 'negotiation ceiling 40k', attachments: [{ id: 'att-1', name: 'draft.pdf', objectKey: 'obj-1' }]
  });
  const [view] = await ws.ai.tasks(MINA_SCOPE, PM);
  assert.equal(view.title, 'Vendor contract');
  assert.equal('notes' in view, false);
  assert.equal('attachments' in view, false);
  assert.equal((await ws.ai.search(MINA_SCOPE, PM, 'ceiling')).count, 0);
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, task.id, 'notes')).reason, 'field_protected');
  const allowed = ok(await ws.setTaskAccess(minaCtx, mutation({
    taskId: task.id, mode: 'default_team', fields: { notes: true, attachments: false }
  }, task.version)));
  assert.equal(allowed.accessVersion, task.accessVersion + 1);
  const [withNotes] = await ws.ai.tasks(MINA_SCOPE, PM);
  assert.equal(withNotes.notes, 'negotiation ceiling 40k');
  assert.equal('attachments' in withNotes, false);
  assert.equal((await ws.ai.search(MINA_SCOPE, PM, 'ceiling')).count, 1);
});

test('new team members, including leaders, need consent for earlier tasks', async () => {
  const { ws, directory, clock } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  let task = await create(ws, { title: 'Past work' });
  clock.set('2026-12-19T00:00:00.000Z');
  directory.join('team-mina-main', { agentId: 'agent-new-leader', role: 'leader', joinedAt: '2026-12-19T00:00:00.000Z' });
  const newcomer = { agentId: 'agent-new-leader', teamId: 'team-mina-main' };
  assert.equal((await ws.ai.decide(MINA_SCOPE, newcomer, task.id)).reason, 'consent_required');
  assert.equal((await ws.ai.tasks(MINA_SCOPE, newcomer)).length, 0);
  assert.equal((await ws.ai.decide(MINA_SCOPE, QA, task.id)).allowed, true);
  const later = await create(ws, { title: 'Later work' });
  assert.equal((await ws.ai.decide(MINA_SCOPE, newcomer, later.id)).allowed, true);
  task = await command(ws, task, { type: 'consent.grant', teamId: 'team-mina-main', agentId: 'agent-new-leader' });
  assert.equal((await ws.ai.decide(MINA_SCOPE, newcomer, task.id)).allowed, true);
  const outsider = await ws.taskCommand(minaCtx, mutation({ taskId: task.id, command: { type: 'consent.grant', teamId: 'team-mina-main', agentId: 'agent-unknown' } }, task.version));
  assert.equal(outsider.code, 'INVALID_INPUT');
});

test('a specific agent allow-list admits only the listed agents of the owner\'s teams', async () => {
  const { ws } = setup();
  const task = await create(ws, { title: 'Coach only' });
  const granted = ok(await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'agents', agentIds: ['agent-coach'] }, task.version)));
  assert.equal(granted.access.mode, 'agents');
  assert.equal((await ws.ai.decide(MINA_SCOPE, COACH, task.id)).allowed, true);
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, task.id)).reason, 'agent_not_allowed');
  const foreign = await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'agents', agentIds: ['agent-alex'] }, granted.version));
  assert.equal(foreign.code, 'INVALID_INPUT');
  const noDefault = await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'default_team' }, granted.version));
  assert.equal(noDefault.code, 'INVALID_INPUT');
});

test('decideAiAccess rejects teams outside the owner, inactive teams and agents that left', () => {
  const task = {
    ownerId: MINA, installationId: 'install-test-1', status: 'open', createdAt: '2026-12-18T00:00:00.000Z',
    access: { mode: 'teams', teamIds: ['t1'], agentIds: [], fields: { notes: false, attachments: false },
      grantedAt: { t1: '2026-12-18T00:00:00.000Z' }, consents: [] }
  };
  const team = { teamId: 't1', installationId: 'install-test-1', ownerId: MINA, scope: 'personal', active: true,
    members: [{ agentId: 'a1', role: 'member', joinedAt: '2026-12-01T00:00:00.000Z' }] };
  assert.equal(decideAiAccess(task, { agentId: 'a1', teamId: 't1' }, team).allowed, true);
  assert.equal(decideAiAccess(task, { agentId: 'a1', teamId: 't1' }, { ...team, active: false }).reason, 'team_unavailable');
  assert.equal(decideAiAccess(task, { agentId: 'a1', teamId: 't1' }, { ...team, ownerId: 'someone' }).reason, 'team_unavailable');
  assert.equal(decideAiAccess(task, { agentId: 'a1', teamId: 't1' }, { ...team, scope: 'shared' }).reason, 'team_unavailable');
  assert.equal(decideAiAccess(task, { agentId: 'a2', teamId: 't1' }, team).reason, 'not_a_member');
  assert.equal(decideAiAccess(task, { agentId: 'a1', teamId: 't1' }, null).reason, 'team_unavailable');
});

test('revocation stops work and invalidates every derived result but keeps ordinary reminders', async () => {
  const { ws, runs, clock } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  const task = await create(ws, {
    title: 'Quarterly plan', reminders: [{ id: 'rem-1', at: '2026-12-18T09:00:00.000Z' }]
  });
  const other = await create(ws, { title: 'Quarterly review' });
  const consumer = { teamId: 'team-mina-main', agentId: 'agent-pm' };
  const kinds = ['run', 'search', 'report', 'learning', 'guardian', 'cache', 'count'];
  for (const kind of kinds) {
    assert.equal(await ws.ai.recordDerived(MINA_SCOPE, {
      id: `d-${kind}`, kind, consumer,
      inputs: [{ taskId: task.id, accessVersion: task.accessVersion }, { taskId: other.id, accessVersion: other.accessVersion }],
      value: kind === 'count' ? 2 : 'summary'
    }), true);
  }
  assert.equal(await ws.ai.recordDerived(MINA_SCOPE, {
    id: 'd-other', kind: 'report', consumer, inputs: [{ taskId: other.id, accessVersion: other.accessVersion }], value: 'only other'
  }), true);
  assert.equal((await ws.ai.readDerived(MINA_SCOPE, consumer)).length, 8);
  assert.equal((await ws.ai.guardianInputs(MINA_SCOPE, PM)).length, 2);

  const revoked = ok(await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'none' }, task.version)));
  assert.equal(revoked.access.mode, 'none');
  assert.deepEqual(runs.stopped, [{ ownerId: MINA, taskId: task.id, reason: 'access_revoked' }]);
  const remaining = await ws.ai.readDerived(MINA_SCOPE, consumer);
  assert.deepEqual(remaining.map(r => r.id), ['d-other']);
  for (const kind of kinds) {
    const ids = (await ws.ai.readDerived(MINA_SCOPE, consumer, kind)).map(r => r.id);
    assert.deepEqual(ids, kind === 'report' ? ['d-other'] : []);
  }
  assert.equal((await ws.ai.search(MINA_SCOPE, PM, 'Quarterly')).count, 1);
  assert.deepEqual((await ws.ai.guardianInputs(MINA_SCOPE, PM)).map(t => t.taskId), [other.id]);
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, task.id)).allowed, false);
  const late = await ws.ai.recordDerived(MINA_SCOPE, {
    id: 'd-late', kind: 'run', consumer, inputs: [{ taskId: task.id, accessVersion: task.accessVersion }], value: 'late'
  });
  assert.equal(late, false);

  clock.set('2026-12-18T09:00:00.000Z');
  const reminders = await ws.dueReminders(MINA_SCOPE);
  assert.deepEqual(reminders.map(r => [r.taskId, r.reminderId]), [[task.id, 'rem-1']]);
});

test('narrowing notes access also invalidates results built on the earlier grant', async () => {
  const { ws, runs } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  const task = await create(ws, { title: 'Notes', notes: 'secret' });
  const opened = ok(await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'default_team', fields: { notes: true } }, task.version)));
  const consumer = { teamId: 'team-mina-main' };
  assert.equal(await ws.ai.recordDerived(MINA_SCOPE, {
    id: 'cache-1', kind: 'cache', consumer, inputs: [{ taskId: task.id, accessVersion: opened.accessVersion }], value: 'secret summary'
  }), true);
  const narrowed = ok(await ws.setTaskAccess(minaCtx, mutation({ taskId: task.id, mode: 'default_team', fields: { notes: false } }, opened.version)));
  assert.equal(narrowed.accessVersion, opened.accessVersion + 1);
  assert.equal((await ws.ai.readDerived(MINA_SCOPE, consumer)).length, 0);
  assert.equal(runs.stopped.length, 1);
});

test('deleting a task stops its work and removes it from AI inputs', async () => {
  const { ws, runs } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  const task = await create(ws, { title: 'Throwaway' });
  await command(ws, task, { type: 'delete' });
  assert.deepEqual(runs.stopped.map(s => s.reason), ['task_deleted']);
  assert.equal((await ws.ai.tasks(MINA_SCOPE, PM)).length, 0);
  assert.equal((await ws.ai.decide(MINA_SCOPE, PM, task.id)).reason, 'task_unavailable');
});

test('AI reads of another owner\'s scope see nothing', async () => {
  const { ws } = setup();
  ok(await ws.setDefaultTeam(minaCtx, mutation({ teamId: 'team-mina-main' })));
  await create(ws, { title: 'Mina task' });
  const alexScope = scopeOf(alexCtx);
  assert.equal((await ws.ai.tasks(alexScope, PM)).length, 0);
  assert.equal((await ws.ai.tasks(alexScope, { agentId: 'agent-alex', teamId: 'team-alex-main' })).length, 0);
});

test('linkConvertedIssue records the issue key and conversion ID once and only for the owner', async () => {
  const { ws } = setup();
  const task = await create(ws, { title: 'Convert me', notes: 'private' });
  assert.equal(await ws.system.linkConvertedIssue(scopeOf(alexCtx), task.id, '10200', { issueKey: 'PAY-200', conversionId: 'dsp-1' }), false);
  assert.equal(await ws.system.linkConvertedIssue(MINA_SCOPE, task.id, '10200', { issueKey: 'PAY-200', conversionId: 'dsp-1' }), true);
  const linked = ok(await ws.getTask(minaCtx, { requestId: 'g1', taskId: task.id }));
  assert.equal(linked.jiraIssueId, '10200');
  assert.equal(linked.jiraIssueKey, 'PAY-200');
  assert.equal(linked.jiraConversionId, 'dsp-1');
  assert.equal(linked.notes, 'private');
  assert.equal(await ws.system.linkConvertedIssue(MINA_SCOPE, task.id, '10200', { issueKey: 'PAY-200', conversionId: 'dsp-1' }), true);
  assert.equal(ok(await ws.getTask(minaCtx, { requestId: 'g2', taskId: task.id })).version, linked.version);
  assert.equal(await ws.system.linkConvertedIssue(MINA_SCOPE, task.id, '10201'), false);
});

test('revoking access during persistence discards a late derived value',async()=>{
  const {ws,ledger}=setup();
  ok(await ws.setDefaultTeam(minaCtx,mutation({teamId:'team-mina-main'})));
  const task=await create(ws,{title:'Private plan'});
  const put=ledger.put.bind(ledger);
  ledger.put=async(scope,record)=>{
    ok(await ws.setTaskAccess(minaCtx,mutation({taskId:task.id,mode:'none'},task.version)));
    await put(scope,record);
  };
  const consumer={teamId:'team-mina-main',agentId:'agent-pm'};
  const result=await ws.ai.recordDerived(MINA_SCOPE,{id:'late',kind:'report',consumer,
    inputs:[{taskId:task.id,accessVersion:task.accessVersion}],value:'Sensitive draft'});
  assert.equal(result,false);
  assert.deepEqual(await ws.ai.readDerived(MINA_SCOPE,consumer),[]);
  assert.doesNotMatch(JSON.stringify(await ledger.list(MINA_SCOPE)),/Sensitive draft/);
});

test('failed derived cleanup still stops running work on permission loss',async()=>{
  const {ws,ledger,runs}=setup();
  ok(await ws.setDefaultTeam(minaCtx,mutation({teamId:'team-mina-main'})));
  const task=await create(ws,{title:'Review'});
  ledger.invalidateTask=async()=>{throw Error('Unavailable');};
  await assert.rejects(ws.setTaskAccess(minaCtx,mutation({taskId:task.id,mode:'none'},task.version)));
  assert.equal(runs.stopped.length,1);
  assert.equal((await ws.ai.decide(MINA_SCOPE,PM,task.id)).allowed,false);
});

test('an older permission replay does not invalidate a newly authorized report',async()=>{
  const {ws}=setup();
  const task=await create(ws,{title:'Review'});
  const grant=mutation({taskId:task.id,mode:'teams',teamIds:['team-mina-main']},task.version);
  const shared=ok(await ws.setTaskAccess(minaCtx,grant));
  const consumer={teamId:'team-mina-main',agentId:'agent-pm'};
  assert.equal(await ws.ai.recordDerived(MINA_SCOPE,{id:'new',kind:'report',consumer,
    inputs:[{taskId:task.id,accessVersion:shared.accessVersion}],value:'Current'}),true);
  ok(await ws.setTaskAccess(minaCtx,grant));
  assert.equal((await ws.ai.readDerived(MINA_SCOPE,consumer)).length,1);
});
