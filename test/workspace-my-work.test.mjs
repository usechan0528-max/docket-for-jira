import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseQuickAdd, recommendPriority, PRIORITY_WEIGHTS, detectConflicts, buildTaskView
} from '../dist/domain/workspace/index.js';
import {
  setup, mutation, ok, minaCtx, scopeOf, fakeJira, fakeRequests, MINA, KST
} from './fixtures/workspace-scenario.mjs';
import { JIRA_ITEMS, REQUESTS, readableExceptSec } from './fixtures/my-work-scenario.mjs';

const SCOPE = scopeOf(minaCtx);

async function scenario(now = '2026-12-18T00:00:00.000Z') {
  const env = setup({ now, jira: fakeJira(JIRA_ITEMS, readableExceptSec), requests: fakeRequests(REQUESTS) });
  const { ws } = env;
  const demo = ok(await ws.createTask(minaCtx, mutation({
    title: 'Prepare demo', dueDate: '2026-12-18', dueTime: '10:30', estimateMinutes: 120, block: { time: '10:00', minutes: 60 }
  })));
  const standup = ok(await ws.createTask(minaCtx, mutation({
    title: 'Standup notes', startDate: '2026-12-01', recurrence: { freq: 'daily', interval: 1 },
    estimateMinutes: 15, block: { time: '10:30', minutes: 30 }
  })));
  const converted = ok(await ws.createTask(minaCtx, mutation({ title: 'Retry dashboard draft', notes: 'my private sketch' })));
  await ws.system.linkConvertedIssue(SCOPE, converted.id, '10160');
  let list = ok(await ws.listMyTasks(minaCtx, { requestId: 'r0' }));
  ok(await ws.savePreferences(minaCtx, mutation({ excludedProjectIds: ['MKT'] }, list.versions.settings)));
  return { ...env, demo, standup, converted, ids: { demo: `task:${demo.id}`, standup: `task:${standup.id}`, converted: `task:${converted.id}` } };
}

const list = async (ws, payload = {}, ctx = minaCtx) => ok(await ws.listMyTasks(ctx, { requestId: 'r', ...payload }));

test('multi-project Jira items, requests and personal tasks merge and count once', async () => {
  const { ws, ids } = await scenario();
  const view = await list(ws);
  assert.equal(view.view, 'list');
  assert.equal(view.today, '2026-12-18');
  const rowIds = view.list.rows.map(r => r.itemId).sort();
  assert.deepEqual(rowIds, ['jira:10142', 'jira:10151', 'jira:10160', 'jira:20007', ids.demo, ids.standup].sort());
  assert.equal(view.total, 6);
  const pay142 = view.list.rows.find(r => r.itemId === 'jira:10142');
  assert.deepEqual(pay142.relations.map(r => [r.type, r.requestId ?? r.issueId]).sort(), [
    ['assigned', '10142'], ['blocking_others', '10200'], ['needs_review', 'PAY-142/C2#0'],
    ['promised', 'PAY-142/C1#1'], ['requested', 'PAY-142/C1#0'], ['requested', 'PAY-142/C1#1']
  ].sort());
  const pay160 = view.list.rows.find(r => r.itemId === 'jira:10160');
  assert.equal(pay160.taskId !== null, true, 'converted personal task merges into its Jira item');
  assert.equal(pay160.title, 'Retry dashboard');
  assert.equal(view.list.rows.some(r => r.itemId === ids.converted), false);
  const ops7 = view.list.rows.find(r => r.itemId === 'jira:20007');
  assert.deepEqual(ops7.relations.map(r => r.type), ['watching']);
  const pay151 = view.list.rows.find(r => r.itemId === 'jira:10151');
  assert.deepEqual(pay151.relations.map(r => [r.type, r.counterpartIds?.[0] ?? null]), [['waiting', 'acc-alex-0002']]);
  assert.deepEqual(view.summary, { myDay: 0, dueToday: 3, overdue: 0, waitingOnOthers: 1, needsReview: 1, total: 6 });
});

test('the new-task default belongs to one owner and preserves existing view preferences', async () => {
  const {ws} = await scenario();
  const before = await list(ws);
  assert.equal(before.defaultTeamId, null);
  ok(await ws.setDefaultTeam(minaCtx, mutation({teamId:'team-mina-main'}, before.versions.settings)));
  const after = await list(ws);
  assert.equal(after.defaultTeamId, 'team-mina-main');
  assert.deepEqual(ok(await ws.listTasks(minaCtx,{requestId:'fallback'})).defaults,
    {teamId:'team-mina-main',version:after.versions.settings});
  const stale = await ws.quickAdd(minaCtx,mutation({text:'Private draft'},before.versions.settings));
  assert.equal(stale.code,'VERSION_CONFLICT');
  const created = ok(await ws.quickAdd(minaCtx,mutation({text:'Share with main'},after.versions.settings)));
  assert.deepEqual(created.access.teamIds,['team-mina-main']);
  assert.equal(after.total,before.total);
  assert.equal((await list(ws,{}, {...minaCtx,accountId:'acc-alex-0002'})).defaultTeamId,null);
});

test('the four views count the same work once', async () => {
  const { ws } = await scenario();
  const views = {};
  for (const name of ['list', 'board', 'calendar', 'timeline']) views[name] = await list(ws, { view: name });
  for (const name of Object.keys(views)) {
    assert.equal(views[name].total, 6, name);
    assert.deepEqual(views[name].list.rows, views.list.list.rows, name);
    assert.equal(JSON.stringify(views[name]).includes('my private sketch'), false);
  }
  const board = views.board.board.columns;
  assert.deepEqual(board.map(c => [c.id, c.itemIds.length]), [['todo', 4], ['in_progress', 2], ['done', 0]]);
  const calendar = views.calendar.calendar;
  assert.equal(calendar.days.length, 7);
  const entries = calendar.days.flatMap(d => d.entries);
  assert.equal(entries.length, 12, 'recurring occurrences appear per day');
  assert.equal(new Set(entries.map(e => e.itemId)).size + calendar.outside.length + calendar.unscheduled.length, 6);
  assert.equal(views.timeline.timeline.bars.length + views.timeline.timeline.unscheduled.length, 6);
});

test('excluded projects, unreadable issues and AI candidates stay out of confirmed totals', async () => {
  const { ws, demo, jira } = await scenario();
  const before = await list(ws);
  assert.equal(before.list.rows.some(r => r.projectId === 'MKT'), false);
  assert.equal(before.list.rows.some(r => r.issueKey === 'SEC-9'), false);
  assert.equal(JSON.stringify(before).includes('SEC-9'), false, 'unreadable request leaves no trace');
  await ws.ai.proposeCandidates(SCOPE, [
    { id: 'cand-1', title: 'Send QA evidence', evidence: [{ issueId: '10142', projectId: 'PAY', requestId: 'PAY-142/C1#1', quote: 'please attach QA evidence' }] },
    { id: 'cand-2', title: 'Restricted follow-up', evidence: [{ issueId: '40009', projectId: 'SEC', quote: 'hidden' }] },
    { id: 'cand-3', title: 'Campaign follow-up', evidence: [{ issueId: '30003', projectId: 'MKT', quote: 'copy review' }] },
    { id: 'cand-4', title: 'Demo rehearsal', evidence: [{ issueId: '10142', projectId: 'PAY', quote: 'rehearse demo' }] }
  ]);
  let view = await list(ws);
  assert.deepEqual(view.candidates.map(c => c.id), ['cand-1', 'cand-4']);
  assert.equal(view.total, 6);
  assert.equal(view.summary.total, 6);

  const hidden = await ws.decideCandidate(minaCtx, mutation({ candidateId: 'cand-2', decision: 'accept' }, view.versions.candidates));
  assert.equal(hidden.code, 'NOT_AVAILABLE');
  const accepted = ok(await ws.decideCandidate(minaCtx, mutation({ candidateId: 'cand-1', decision: 'accept' }, view.versions.candidates)));
  assert.equal(accepted.task.title, 'Send QA evidence');
  assert.deepEqual(accepted.task.links.requestIds, ['PAY-142/C1#1']);
  view = await list(ws);
  assert.equal(view.total, 7);
  assert.deepEqual(view.candidates.map(c => c.id), ['cand-4']);
  ok(await ws.decideCandidate(minaCtx, mutation({ candidateId: 'cand-4', decision: 'merge', taskId: demo.id }, view.versions.candidates)));
  view = await list(ws);
  assert.equal(view.total, 7);
  assert.equal(view.candidates.length, 0);
  const merged = ok(await ws.getTask(minaCtx, { requestId: 'r', taskId: demo.id }));
  assert.deepEqual(merged.links.candidateIds, ['cand-4']);
  await ws.ai.proposeCandidates(SCOPE, [{ id: 'cand-1', title: 'Send QA evidence', evidence: [{ issueId: '10142', projectId: 'PAY', quote: 'again' }] }]);
  assert.equal((await list(ws)).candidates.length, 0, 'decided candidates never resurface');
  assert.equal(jira.calls.writes, 0);
});

test('ignoring a candidate and replaying a decision', async () => {
  const { ws } = await scenario();
  await ws.ai.proposeCandidates(SCOPE, [{ id: 'cand-9', title: 'Maybe', evidence: [{ issueId: '10142', projectId: 'PAY', quote: 'maybe' }] }]);
  const view = await list(ws);
  const m = mutation({ candidateId: 'cand-9', decision: 'ignore' }, view.versions.candidates);
  ok(await ws.decideCandidate(minaCtx, m));
  ok(await ws.decideCandidate(minaCtx, m));
  const after = await list(ws);
  assert.equal(after.candidates.length, 0);
  assert.equal(after.total, view.total);
});

test('Today follows the user time zone while My Day is the user plan for that date', async () => {
  const { ws, clock, ids, jira } = await scenario();
  let view = await list(ws);
  assert.deepEqual(view.today, '2026-12-18');
  const preview = ok(await ws.previewMyDay(minaCtx, { requestId: 'p' }));
  assert.deepEqual(view.dayPreview, preview);
  const stale = await ws.applyMyDay(minaCtx, mutation({date:'2026-12-17',itemIds:[ids.demo]}, view.versions.settings));
  assert.equal(stale.code, 'VERSION_CONFLICT');
  assert.deepEqual(preview.suggestions.map(s => s.itemId).sort(), ['jira:10142', ids.demo, ids.standup].sort());
  assert.equal(preview.suggestions[0].itemId, 'jira:10142');
  assert.ok(preview.conflicts.some(c => c.type === 'overlap'));
  assert.equal(view.summary.myDay, 0);
  const bad = await ws.applyMyDay(minaCtx, mutation({ itemIds: ['jira:99999'] }, view.versions.settings));
  assert.equal(bad.code, 'INVALID_INPUT');
  ok(await ws.applyMyDay(minaCtx, mutation({ date:view.today,itemIds: ['jira:10142', ids.demo] }, view.versions.settings)));
  view = await list(ws);
  assert.equal(view.summary.myDay, 2);
  assert.deepEqual(view.myDay, ['jira:10142', ids.demo]);
  const pay142 = view.list.rows.find(r => r.itemId === 'jira:10142');
  assert.equal(pay142.dueDate, '2026-12-18', 'My Day never changes the Jira due date');
  assert.equal(jira.calls.writes, 0);

  clock.set('2026-12-18T16:00:00.000Z');
  view = await list(ws);
  assert.equal(view.today, '2026-12-19');
  assert.equal(view.summary.myDay, 0, 'yesterday\'s plan does not carry over');
  assert.equal(view.summary.dueToday, 2);
  assert.equal(view.summary.overdue, 2);
  const utc = await list(ws, {}, { installationId: minaCtx.installationId, accountId: MINA });
  assert.equal(utc.today, '2026-12-18');
  assert.equal(utc.assumedUtc, true);
  assert.equal(utc.summary.dueToday, 3);
});

test('recommended priority uses the documented weights and reports missing data', async () => {
  assert.deepEqual(PRIORITY_WEIGHTS, {
    urgency: 30, manualPriority: 20, blockingOthers: 15, projectImportance: 10, dependency: 10, promise: 10, delayRisk: 5
  });
  assert.equal(Object.values(PRIORITY_WEIGHTS).reduce((a, b) => a + b, 0), 100);
  const { ws } = await scenario();
  const view = await list(ws);
  const pay142 = view.list.rows.find(r => r.itemId === 'jira:10142');
  assert.equal(pay142.priority.score, 70);
  assert.deepEqual(pay142.priority.missing, ['projectImportance', 'delayRisk']);
  const byFactor = Object.fromEntries(pay142.priority.factors.map(f => [f.factor, f.contribution]));
  assert.deepEqual(byFactor, { urgency: 30, manualPriority: 15, blockingOthers: 15, projectImportance: 0, dependency: 0, promise: 10, delayRisk: 0 });
  const pay151 = view.list.rows.find(r => r.itemId === 'jira:10151');
  assert.equal(pay151.priority.factors.find(f => f.factor === 'dependency').value, 0.5);

  const full = {
    id: 'x', status: 'todo', dueDate: '2026-12-10', priority: 'highest', projectId: 'P', estimateMinutes: 60, issueId: 'i1',
    relations: [{ type: 'requested', requestId: 'a' }, { type: 'blocking_others', issueId: 'b' }, { type: 'promised', requestId: 'a' }]
  };
  const dependents = [1, 2].map(n => ({ id: `d${n}`, status: 'todo', relations: [{ type: 'dependency', issueId: 'i1' }] }));
  const ctx = { today: '2026-12-18', items: [full, ...dependents], projectImportance: { P: 1 }, capacityMinutes: 480 };
  assert.equal(recommendPriority(full, ctx).score, 100);
  const urgentOnly = { id: 'u', status: 'todo', dueDate: '2026-12-18', priority: null, projectId: null, estimateMinutes: null, issueId: null, relations: [] };
  const urgent = recommendPriority(urgentOnly, ctx);
  assert.equal(urgent.score, 30);
  assert.deepEqual(urgent.missing, ['manualPriority', 'projectImportance', 'delayRisk']);
});

test('manual ordering is preserved over the recommended order', async () => {
  const { ws, ids } = await scenario();
  let view = await list(ws);
  const recommended = view.list.rows.map(r => r.itemId);
  assert.equal(recommended[0], 'jira:10142');
  ok(await ws.savePreferences(minaCtx, mutation({ sort: 'manual', manualOrder: ['jira:20007', ids.standup] }, view.versions.settings)));
  view = await list(ws);
  const manual = view.list.rows.map(r => r.itemId);
  assert.deepEqual(manual.slice(0, 2), ['jira:20007', ids.standup]);
  assert.deepEqual(manual.slice(2), recommended.filter(id => id !== 'jira:20007' && id !== ids.standup));
  assert.equal(view.list.rows[0].manualRank, 0);
  assert.equal(typeof view.list.rows[0].priority.score, 'number');
});

test('schedule conflicts: time slots, recurrence, deadlines and dependencies', async () => {
  const { ws, ids } = await scenario();
  let view = await list(ws);
  const types = view.conflicts.map(c => c.type).sort();
  assert.deepEqual(types, ['after_due', 'dependency_order', 'overlap']);
  const overlap = view.conflicts.find(c => c.type === 'overlap');
  assert.deepEqual([...overlap.itemIds].sort(), [ids.demo, ids.standup].sort());
  assert.equal(overlap.date, '2026-12-18');
  const dep = view.conflicts.find(c => c.type === 'dependency_order');
  assert.deepEqual([dep.itemId, dep.dependsOn], ['jira:10160', 'jira:10151']);
  ok(await ws.savePreferences(minaCtx, mutation({ capacityMinutes: 120 }, view.versions.settings)));
  view = await list(ws);
  const overload = view.conflicts.find(c => c.type === 'overload');
  assert.equal(overload.date, '2026-12-18');
  assert.equal(overload.minutes, 135);

  const base = { status: 'todo', dueDate: null, dueTime: null, estimateMinutes: null, relations: [], occurrences: {} };
  const late = { ...base, id: 'late', startDate: '2026-12-18', recurrence: null, block: { time: '23:30', minutes: 90 } };
  const early = { ...base, id: 'early', startDate: '2026-12-19', recurrence: null, block: { time: '00:30', minutes: 30 } };
  const midnight = detectConflicts([late, early], { from: '2026-12-18', to: '2026-12-19', capacityMinutes: 480 });
  assert.deepEqual(midnight.map(c => [c.type, c.date, c.start]), [['overlap', '2026-12-19', '00:30']]);
  const a = { ...base, id: 'a', startDate: '2026-12-18', recurrence: { freq: 'daily', interval: 1 }, block: { time: '09:00', minutes: 30 } };
  const b = { ...base, id: 'b', startDate: '2026-12-18', recurrence: { freq: 'daily', interval: 1 }, block: { time: '09:15', minutes: 30 }, occurrences: { '2026-12-19': 'skipped' } };
  const daily = detectConflicts([a, b], { from: '2026-12-18', to: '2026-12-20', capacityMinutes: 480 });
  assert.deepEqual(daily.map(c => c.date), ['2026-12-18', '2026-12-20']);
});

test('Quick add parses trailing schedule words and sigils in the user time zone', async () => {
  const parsed = parseQuickAdd('Write release notes tomorrow 3pm #release !high ~1h30m every week', { today: '2026-12-18' });
  assert.equal(parsed.title, 'Write release notes');
  assert.equal(parsed.dueDate, '2026-12-19');
  assert.equal(parsed.dueTime, '15:00');
  assert.deepEqual(parsed.tags, ['release']);
  assert.equal(parsed.priority, 'high');
  assert.equal(parsed.estimateMinutes, 90);
  assert.deepEqual(parsed.recurrence, { freq: 'weekly', interval: 1 });
  assert.equal(parseQuickAdd('Review the daily report', { today: '2026-12-18' }).title, 'Review the daily report');
  assert.equal(parseQuickAdd('Review the daily report', { today: '2026-12-18' }).recurrence, undefined);
  const friday = parseQuickAdd('Pay invoice by fri at 09:30', { today: '2026-12-16' });
  assert.deepEqual([friday.title, friday.dueDate, friday.dueTime], ['Pay invoice', '2026-12-18', '09:30']);
  const every = parseQuickAdd('Water plants every 2 days', { today: '2026-12-18' });
  assert.deepEqual([every.title, every.startDate, every.recurrence], ['Water plants', '2026-12-18', { freq: 'daily', interval: 2 }]);
  const dated = parseQuickAdd('File report 2027-01-05', { today: '2026-12-18' });
  assert.equal(dated.dueDate, '2027-01-05');

  const { ws, clock } = setup({ now: '2026-12-18T16:00:00.000Z' });
  const kst = ok(await ws.quickAdd(minaCtx, mutation({ text: 'Call vendor today !low', checklist: ['Find number'] })));
  assert.deepEqual([kst.title, kst.dueDate, kst.priority, kst.checklist.length], ['Call vendor', '2026-12-19', 'low', 1]);
  const utc = ok(await ws.quickAdd({ installationId: minaCtx.installationId, accountId: MINA }, mutation({ text: 'Call vendor today' })));
  assert.equal(utc.dueDate, '2026-12-18');
  const empty = await ws.quickAdd(minaCtx, mutation({ text: 'tomorrow #x' }));
  assert.equal(empty.code, 'INVALID_INPUT');
  void clock;
});

test('Smart Lists combine filters and the last view is remembered', async () => {
  const { ws, ids } = await scenario();
  let view = await list(ws);
  const saved = ok(await ws.saveSmartList(minaCtx, mutation({
    name: 'PAY requests', filters: { projectIds: ['PAY'], relations: ['requested'] }
  }, view.versions.settings)));
  view = await list(ws, { smartListId: saved.smartList.id });
  assert.deepEqual(view.list.rows.map(r => r.itemId), ['jira:10142']);
  assert.equal(view.total, 1);
  assert.equal(view.summary.total, 1);
  view = await list(ws, { filters: { sources: ['personal'], due: ['today'] } });
  assert.deepEqual(view.list.rows.map(r => r.itemId).sort(), [ids.demo, ids.standup].sort());
  view = await list(ws, { filters: { relations: ['waiting', 'watching'] } });
  assert.deepEqual(view.list.rows.map(r => r.itemId).sort(), ['jira:10151', 'jira:20007']);
  const badFilter = await ws.listMyTasks(minaCtx, { requestId: 'r', filters: { due: ['someday'] } });
  assert.equal(badFilter.code, 'INVALID_INPUT');
  const unknownList = await ws.listMyTasks(minaCtx, { requestId: 'r', smartListId: 'sl-nope' });
  assert.equal(unknownList.code, 'NOT_AVAILABLE');
  view = await list(ws);
  assert.equal(view.view, 'list');
  ok(await ws.savePreferences(minaCtx, mutation({ lastView: 'board' }, view.versions.settings)));
  view = await list(ws);
  assert.equal(view.view, 'board');
  assert.deepEqual(view.smartLists.map(s => s.name), ['PAY requests']);
});

test('another user sees none of the personal items, plans or Smart Lists', async () => {
  const { ws } = await scenario();
  const alex = ok(await ws.listMyTasks({ installationId: minaCtx.installationId, accountId: 'acc-alex-0002', timeZone: KST }, { requestId: 'r' }));
  assert.equal(alex.list.rows.some(r => r.kind === 'personal'), false);
  assert.equal(alex.smartLists.length, 0);
  assert.equal(JSON.stringify(alex).includes('my private sketch'), false);
});

test('buildTaskView counts a recurring task once across calendar days', () => {
  const item = {
    id: 'task:r', kind: 'personal', title: 'Daily', status: 'todo', startDate: '2026-12-18', dueDate: null,
    recurrence: { freq: 'daily', interval: 1 }, occurrences: {}, relations: []
  };
  const cal = buildTaskView([item], 'calendar', { today: '2026-12-18', range: { from: '2026-12-18', to: '2026-12-20' } });
  assert.equal(cal.total, 1);
  assert.equal(cal.calendar.days.flatMap(d => d.entries).length, 3);
});

test('concurrent candidate decisions have exactly one effect and proposals deduplicate within a batch', async () => {
  const {ws} = await scenario();
  const proposal = {id:'race',title:'Check release',evidence:[{issueId:'10142',quote:'review'}]};
  const before = await list(ws);
  await ws.ai.proposeCandidates(SCOPE,[proposal,proposal]);
  const view = await list(ws);
  const results = await Promise.all(['accept','accept','ignore'].map(decision =>
    ws.decideCandidate(minaCtx,mutation({candidateId:'race',decision},view.versions.candidates))));
  const winners = results.filter(result=>result.ok);
  assert.equal(winners.length,1);
  assert.equal((await list(ws)).total,before.total + Number(winners[0].data.candidate.status==='accepted'));
  assert.equal(view.candidates.length,1);
});

test('viewer rechecks hide stale evidence from candidate lists, decisions and replays', async () => {
  const jira=fakeJira(JIRA_ITEMS.slice(0,1),()=>true);
  let items=JIRA_ITEMS.slice(0,1);
  jira.recheckWorkItems=async()=>({items,complete:true});
  const {ws}=setup({jira});
  await ws.ai.proposeCandidates(SCOPE,['first','second','restricted'].map(id=>({
    id,title:id,evidence:[{issueId:'10142',quote:id==='restricted'?'private comment':items[0].summary}]
  })));
  const view=await list(ws);
  assert.deepEqual(view.candidates.map(c=>c.id),['first','second']);
  const input=mutation({candidateId:'first',decision:'ignore'},view.versions.candidates);
  ok(await ws.decideCandidate(minaCtx,input));
  items=[{...items[0],summary:'Updated'}];
  const after=await list(ws);
  assert.equal(after.candidates.length,0);
  assert.equal((await ws.decideCandidate(minaCtx,input)).code,'NOT_AVAILABLE');
  assert.equal((await ws.decideCandidate(minaCtx,mutation({candidateId:'second',decision:'accept'},after.versions.candidates))).code,'NOT_AVAILABLE');
});

test('a lost candidate completion resumes once and respects the reviewed sharing settings', async () => {
  const {ws,store}=await scenario();
  await ws.ai.proposeCandidates(SCOPE,[{id:'retry',title:'Check retry',evidence:[{issueId:'10142',quote:'review'}]}]);
  const before=await list(ws);
  const input={candidateId:'retry',decision:'accept',settingsVersion:before.versions.settings};
  const version=before.versions.candidates;
  const stale=mutation({...input,settingsVersion:input.settingsVersion+1},version);
  assert.equal((await ws.decideCandidate(minaCtx,stale)).code,'VERSION_CONFLICT');
  const commit=store.commit.bind(store);
  let interrupted=false;
  store.commit=async (scope,key,v,change)=>{
    if (!interrupted && change.action==='candidate.accept') {
      interrupted=true;
      throw Error('WRITE_UNKNOWN');
    }
    return commit(scope,key,v,change);
  };
  const request=mutation(input,version);
  assert.equal((await ws.decideCandidate(minaCtx,request)).code,'WRITE_UNKNOWN');
  const pending=await list(ws);
  const ignore=mutation({candidateId:'retry',decision:'ignore'},pending.versions.candidates);
  assert.equal((await ws.decideCandidate(minaCtx,ignore)).code,'VERSION_CONFLICT');
  const saved=ok(await ws.decideCandidate(minaCtx,request));
  assert.equal(ok(await ws.decideCandidate(minaCtx,request)).task.id,saved.task.id);
  assert.equal((await list(ws)).total,before.total+1);
});

test('excluding a project removes converted tasks and unresolved requests from all four views', async () => {
  const {ws}=await scenario();
  const before=await list(ws);
  ok(await ws.savePreferences(minaCtx,mutation({excludedProjectIds:['PAY','MKT']},before.versions.settings)));
  for (const view of ['list','board','calendar','timeline']) {
    const work=await list(ws,{view});
    assert.equal(work.total,3);
    assert.equal(work.coverage.unresolvedRequests,0);
    assert.equal(work.list.rows.some(r=>r.title.includes('Retry')),false);
  }
});

test('personal planning edits preserve unseen preferences and only list readable projects', async () => {
  const {ws}=await scenario();
  const before=await list(ws);
  assert.deepEqual(before.projects.map(p=>p.id).sort(),['MKT','OPS','PAY']);
  assert.equal(before.projects.find(p=>p.id==='MKT').included,false);
  const change=mutation({capacityMinutes:90,projectChanges:[
    {id:'PAY',included:true,importance:0.8},{id:'OPS',included:false,importance:null}
  ]},before.versions.settings);
  ok(await ws.savePreferences(minaCtx,change));
  ok(await ws.savePreferences(minaCtx,change));
  const after=await list(ws);
  assert.equal(after.total,5);
  assert.equal(after.dayPreview.capacityMinutes,90);
  assert.equal(after.list.rows.find(r=>r.itemId==='jira:10142').priority.factors.find(f=>f.factor==='projectImportance').contribution,8);
  const edit=projectChanges=>ws.savePreferences(minaCtx,mutation({projectChanges},after.versions.settings));
  for (const invalid of [null,[{}],[{id:'PAY',included:true,importance:1.01}],Array(2).fill(change.input.projectChanges[0])]) {
    assert.equal((await edit(invalid)).code,'INVALID_INPUT');
  }
  ok(await edit([{id:'PAY',included:true,importance:null}]));
  assert.equal((await list(ws)).projects.find(p=>p.id==='PAY').importance,null);
  assert.equal((await ws.savePreferences(minaCtx,mutation(change.input,before.versions.settings))).code,'VERSION_CONFLICT');
});

test('a partial Jira page cannot erase a hidden project preference or expose its key', async () => {
  const jira=fakeJira(JIRA_ITEMS.slice(0,2));
  let partial=false;
  jira.recheckWorkItems=async()=>({items:JIRA_ITEMS.slice(0,partial?1:2),complete:!partial});
  const {ws}=setup({jira});
  ok(await ws.savePreferences(minaCtx,mutation({projectImportance:{OPS:0.4},excludedProjectIds:['OPS']},0)));
  partial=true;
  const work=await list(ws);
  assert.equal(work.coverage.jiraComplete,false);
  assert.deepEqual(work.projects.map(p=>p.key),['PAY']);
  ok(await ws.savePreferences(minaCtx,mutation({
    projectChanges:[{id:'PAY',included:true,importance:0}]
  },work.versions.settings)));
  partial=false;
  const restored=await list(ws);
  assert.deepEqual(restored.projects.find(p=>p.id==='OPS'),{id:'OPS',key:'OPS',included:false,importance:0.4});
  assert.equal(restored.projects.find(p=>p.id==='PAY').importance,0);
});

test('discovery needs verified, individually assigned open requests and binds approval to the reviewed date', async () => {
  const origin={sourceId:'C1',revision:'1',relation:'request',quote:'Review the release'};
  const request={...REQUESTS[0],evidence:[origin]};
  const feed={items:[request,request],complete:true,verifiedOrigins:[request.id]};
  const {ws,jira}=setup({jira:fakeJira(JIRA_ITEMS.slice(0,1)),requests:{requestsFor:async()=>feed}});
  const before=await list(ws);
  assert.equal(before.candidates.length,1);
  assert.equal(before.candidates[0].suggestedDueDate,'2026-12-18');
  const input=mutation({candidateId:before.candidates[0].id,decision:'accept'},0);
  for(const patch of [{state:'needs_review'},{state:'fulfilled'},{assignment:'any'},{responderIds:[MINA,'other']}]) {
    feed.items=[{...request,...patch}];
    assert.deepEqual((await list(ws)).candidates,[]);
  }
  feed.items=[request];
  feed.verifiedOrigins=[];
  assert.equal((await ws.decideCandidate(minaCtx,input)).code,'NOT_AVAILABLE');
  feed.verifiedOrigins=[request.id];
  feed.items=[{...request,due:{date:'2026-12-21',kind:'explicit'}}];
  assert.equal((await ws.decideCandidate(minaCtx,input)).code,'NOT_AVAILABLE');
  const next=await list(ws);
  const accept=mutation({candidateId:next.candidates[0].id,decision:'accept'},0);
  const saved=ok(await ws.decideCandidate(minaCtx,accept));
  assert.equal(saved.task.dueDate,'2026-12-21');
  assert.equal(saved.task.title.includes(origin.quote),false);
  feed.items=[request];
  assert.deepEqual((await list(ws)).candidates,[]);
  assert.equal(jira.calls.writes,0);
});

test('duplicate discoveries collapse across batches without hiding distinct work on the same issue',async()=>{
  const {ws}=await scenario();
  const evidence=[{issueId:'10142',quote:'rehearse demo'},{issueId:'10142',quote:'before Friday'}];
  const item={id:'demo-one',title:'Rehearse demo',evidence};
  assert.equal(await ws.ai.proposeCandidates(SCOPE,[item,{...item,id:'duplicate',evidence:[...evidence].reverse()}]),1);
  assert.equal(await ws.ai.proposeCandidates(SCOPE,[{...item,id:'again',title:' Rehearse demo '}]),0);
  assert.equal(await ws.ai.proposeCandidates(SCOPE,[{...item,id:'other',title:'Record demo'}]),1);
  assert.deepEqual((await list(ws)).candidates.map(c=>c.id),['demo-one','other']);
});
