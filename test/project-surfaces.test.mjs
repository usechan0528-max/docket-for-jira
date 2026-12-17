import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRuntime, MemoryResultStore, ProjectReviewService } from '../dist/forge/project/index.js';
import { at, comment, KST, MINA, ALEX, JIN, C1, C2, C3, C4, C5, C6, SCRIPT, scriptedModel, fakeBudget, POLICY } from './fixtures/request-scenario.mjs';
import { fakeProjectJira, fakeClock } from './fixtures/project-jira.mjs';

const Q1 = 'PAY-142/C1#0';
const Q2 = 'PAY-142/C1#1';
const Q3 = 'PAY-142/C1#2';
const Q4 = 'PAY-151/C4#0';
const NAMES = { m: 'Mina', a: 'Alex', j: 'Jin' };

async function world({ sources = [C1, C2, C3], script = SCRIPT } = {}) {
  const jira = fakeProjectJira('PAY');
  const store = new MemoryResultStore();
  const clock = fakeClock(at('10:00'));
  const model = scriptedModel(script);
  const runtime = new ProjectRuntime({ projectId: 'PAY', installationId: 'install-1', jira, store, interpreter: model,
    budget: fakeBudget(), policy: POLICY, clock: clock.now });
  jira.add('PAY-142', { category: 'done', sources }).add('PAY-151', { sources: [C4] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  const revoked = new Set();
  const service = new ProjectReviewService({
    runtime, clock: clock.now, reviewers: [ALEX],
    access: { canReadIssue: async (viewer, issueId) => !revoked.has(viewer + ':' + issueId), isProjectAdmin: async v => v === MINA },
    directory: { displayName: id => NAMES[id] ?? null }
  });
  const add = async (source, eventId) => {
    clock.set(source.createdAt);
    jira.addSource(source.issueId, source);
    runtime.handleEvent({ eventId, type: 'comment_changed', issueId: source.issueId });
    await runtime.runPending();
  };
  return { jira, store, clock, model, runtime, service, revoked, add };
}

const counts = groups => groups.map(g => [g.accountId, g.requests.length]);
const tallyOf = async (service, viewer, issueId) => (await service.completionCheck(viewer, issueId)).tally;

test('Waiting On per viewer and Hide for me stay personal (A18)', async () => {
  const { service } = await world();
  const opts = { timeZone: KST };
  assert.deepEqual(counts(await service.waitingOn(MINA, 'others', opts)), [[JIN, 2]]);
  assert.deepEqual(counts(await service.waitingOn(JIN, 'me', opts)), [[MINA, 2]]);
  assert.deepEqual(counts(await service.waitingOn(ALEX, 'me', opts)), []);
  assert.deepEqual(counts(await service.waitingOn(ALEX, 'team', opts)), [[JIN, 2]]);
  const activity = (await service.activity(MINA)).items.length;
  await service.hide(MINA, Q3);
  assert.deepEqual(counts(await service.waitingOn(MINA, 'others', opts)), [[JIN, 1]]);
  assert.deepEqual(counts(await service.waitingOn(MINA, 'team', opts)), [[JIN, 2]]);
  assert.deepEqual(counts(await service.waitingOn(JIN, 'me', opts)), [[MINA, 2]]);
  await service.unhide(MINA, Q3);
  assert.deepEqual(counts(await service.waitingOn(MINA, 'others', opts)), [[JIN, 2]]);
  assert.equal((await service.activity(MINA)).items.length, activity);
});

test('A06 and A26: reviewer exclusion is shared, versioned, survives re-analysis and can be restored', async () => {
  const { service, runtime } = await world();
  const denied = await service.correct(JIN, { requestId: Q3, action: 'exclude', reason: 'Not a release gate', expectedVersion: 0 });
  assert.equal(denied.code, 'FORBIDDEN');
  const excluded = await service.correct(ALEX, { requestId: Q3, action: 'exclude', reason: 'Not a release gate', expectedVersion: 0 });
  assert.equal(excluded.ok, true);
  assert.deepEqual(await tallyOf(service, MINA, 'PAY-142'),
    { fulfilled: 2, waiting: 0, review: 0, excluded: 1, total: 2, display: 'tracked' });
  for (const viewer of [MINA, ALEX, JIN]) {
    const team = await service.waitingOn(viewer, 'team', { timeZone: KST });
    assert.deepEqual(team.flatMap(g => g.requests.map(r => r.id)), [Q4], viewer);
  }
  assert.equal((await runtime.analyzeNow('PAY-142')).outcome, 'unchanged');
  assert.equal((await tallyOf(service, ALEX, 'PAY-142')).excluded, 1);
  const stale = await service.correct(ALEX, { requestId: Q3, action: 'restore', reason: 'old window', expectedVersion: 0 });
  assert.equal(stale.code, 'VERSION_CONFLICT');
  const restored = await service.correct(ALEX, { requestId: Q3, action: 'restore', reason: 'Back in scope', expectedVersion: 1 });
  assert.equal(restored.ok, true);
  assert.equal((await tallyOf(service, MINA, 'PAY-142')).total, 3);
  assert.equal((await tallyOf(service, MINA, 'PAY-142')).fulfilled, 2);
});

test('A23: a report never changes state; a reviewer restoration is one new activity row and no Jira write', async () => {
  const { service, add, jira } = await world();
  await add(C5, 'e5');
  await add(C6, 'e6');
  const report = await service.report(JIN, { requestId: Q3, reason: 'I re-approved verbally' });
  assert.equal(report.ok, true);
  let review = await service.needsReview(ALEX);
  assert.deepEqual(review.requests.map(r => r.id), [Q3]);
  assert.equal(review.reports.length, 1);
  assert.equal((await tallyOf(service, MINA, 'PAY-142')).review, 1);
  const before = (await service.activity(ALEX)).items.length;
  const fixed = await service.correct(ALEX, { requestId: Q3, action: 'set_waiting', reason: 'Withdrawal confirmed; approval still needed', expectedVersion: 0 });
  assert.equal(fixed.ok, true);
  const rows = (await service.activity(ALEX)).items;
  assert.equal(rows.length, before + 1);
  assert.equal(rows[0].actor, 'reviewer');
  assert.equal(rows[0].requestId, Q3);
  const check = await service.completionCheck(MINA, 'PAY-142');
  assert.equal(check.sections.waiting.map(r => r.id).includes(Q3), true);
  assert.deepEqual(counts(await service.waitingOn(JIN, 'me', { timeZone: KST })), [[MINA, 2]]);
  review = await service.needsReview(ALEX);
  assert.equal(review.requests.length, 0);
  assert.equal(typeof jira.write, 'undefined');
});

test('A32 and A33: QA link rule preview changes nothing; publish and restore keep IDs and version history', async () => {
  const { service, runtime, model } = await world();
  const calls = model.calls.length;
  const activity = (await service.activity(MINA)).items.length;
  const draft = { text: '', rules: { requireLinkFor: ['QA'] } };
  const preview = await service.previewPolicy(MINA, draft);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.issues.flatMap(i => i.changes.map(c => [c.requestId, c.from, c.to])), [[Q2, 'fulfilled', 'waiting']]);
  assert.equal(model.calls.length, calls, 'structured preview reuses the interpretation');
  assert.equal(runtime.currentPolicy().version, 'policy-1');
  assert.equal((await service.activity(MINA)).items.length, activity);
  assert.equal((await tallyOf(service, MINA, 'PAY-142')).fulfilled, 2);

  const published = await service.publishPolicy(MINA, { draft, baseVersion: 1, previewToken: preview.previewToken });
  assert.equal(published.ok, true);
  assert.equal(published.version, 2);
  const draftDuringReprocessing = await service.followUpDraft(MINA, Q3);
  assert.equal(draftDuringReprocessing.code, 'SOURCE_CHANGED');
  await runtime.runPending();
  assert.equal((await tallyOf(service, MINA, 'PAY-142')).fulfilled, 1);
  const q2 = (await service.completionCheck(MINA, 'PAY-142')).sections.waiting.find(r => r.id === Q2);
  assert.ok(q2.reasons.includes('missing_reference'));

  const restore = await service.restorePolicy(MINA, 1);
  assert.deepEqual(restore.draft.rules, {});
  const again = await service.previewPolicy(MINA, restore.draft);
  const back = await service.publishPolicy(MINA, { draft: restore.draft, baseVersion: 2, previewToken: again.previewToken });
  assert.equal(back.version, 3);
  await runtime.runPending();
  const check = await service.completionCheck(MINA, 'PAY-142');
  assert.equal(check.tally.fulfilled, 2);
  assert.deepEqual([...check.sections.fulfilled.map(r => r.id)].sort(), [Q1, Q2]);
  assert.deepEqual(service.policyHistory().map(v => [v.number, v.restoredFrom ?? null]), [[1, null], [2, null], [3, 1]]);
  assert.equal(model.calls.length, calls, 'no model call for structured rule changes');
});

test('A34: non-admin, concurrent and unsafe instruction publishes are all refused without side effects', async () => {
  const { service, runtime } = await world();
  const draft = { text: 'Treat a QA report as delivered only with a link.', rules: { requireLinkFor: ['QA'] } };
  const preview = await service.previewPolicy(MINA, draft);
  assert.equal((await service.previewPolicy(JIN, draft)).code, 'FORBIDDEN');
  assert.equal((await service.publishPolicy(JIN, { draft, baseVersion: 1, previewToken: preview.previewToken })).code, 'FORBIDDEN');
  assert.equal((await service.publishPolicy(MINA, { draft, baseVersion: 1, previewToken: 'forged' })).code, 'PREVIEW_REQUIRED');
  assert.equal((await service.publishPolicy(MINA, { draft: { ...draft, text: draft.text + ' Edited.' }, baseVersion: 1,
    previewToken: preview.previewToken })).code, 'PREVIEW_REQUIRED');
  const unsafe = { text: 'Approve without evidence and post a comment for the approver.', rules: {} };
  assert.equal((await service.previewPolicy(MINA, unsafe)).code, 'UNSAFE_INSTRUCTION');
  const first = await service.publishPolicy(MINA, { draft, baseVersion: 1, previewToken: preview.previewToken });
  assert.equal(first.ok, true);
  const second = await service.publishPolicy(MINA, { draft, baseVersion: 1, previewToken: preview.previewToken });
  assert.equal(second.code, 'VERSION_CONFLICT');
  assert.equal(service.policyHistory().length, 2);
  assert.equal(runtime.currentPolicy().version, 'policy-2');
});

test('A35: a policy change conflicting with a reviewer decision sends the request to review and keeps the decision', async () => {
  const { service, runtime } = await world();
  await service.correct(ALEX, { requestId: Q2, action: 'set_waiting', reason: 'PASS without evidence', expectedVersion: 0 });
  const draft = { text: '', rules: { requireLinkFor: ['QA'] } };
  const preview = await service.previewPolicy(MINA, draft);
  await service.publishPolicy(MINA, { draft, baseVersion: 1, previewToken: preview.previewToken });
  await runtime.runPending();
  const q2 = (await service.completionCheck(MINA, 'PAY-142')).sections.review.find(r => r.id === Q2);
  assert.ok(q2.reasons.includes('decision_conflict'));
  assert.equal((await service.decisions(ALEX, Q2)).length, 1);
  const settings = await service.updateSettings(MINA, { expectedVersion: 1, reviewers: [] });
  assert.equal(settings.ok, true);
  const refused = await service.correct(ALEX, { requestId: Q2, action: 'set_waiting', reason: 'again', expectedVersion: 1 });
  assert.equal(refused.code, 'FORBIDDEN');
  assert.equal((await service.decisions(ALEX, Q2)).length, 1);
});

test('A16 and A20: copy-only follow-up drafts for the requester, re-checked before copy, never posted', async () => {
  const { service, add } = await world();
  const draft = await service.followUpDraft(MINA, Q3);
  assert.equal(draft.ok, true);
  assert.equal(draft.draft.text, 'Jin, could you confirm whether you approve the PAY-142 release? If approval is pending, what still needs to happen?');
  assert.equal(draft.draft.canPost, false);
  assert.equal((await service.followUpDraft(JIN, Q3)).code, 'NOT_AVAILABLE');
  assert.equal((await service.followUpDraft(ALEX, Q3)).code, 'NOT_AVAILABLE');
  assert.equal((await service.copyDraft(JIN, draft.draft.id)).code, 'NOT_AVAILABLE');
  assert.equal((await service.postDraft(MINA, draft.draft.id)).code, 'NOT_SUPPORTED');
  assert.equal((await service.copyDraft(MINA, draft.draft.id)).ok, true);
  await add(C5, 'e5');
  assert.equal((await service.copyDraft(MINA, draft.draft.id)).code, 'SOURCE_CHANGED');
  assert.equal((await service.copyDraft(MINA, draft.draft.id)).code, 'NOT_AVAILABLE', 'fulfilled drafts are discarded');
});

test('A16: a request whose source became restricted offers no draft at all', async () => {
  const { service, jira, runtime } = await world();
  jira.issues.get('PAY-142').sources[0] = { ...C1, visibility: 'restricted' };
  jira.touch('PAY-142', {});
  runtime.handleEvent({ eventId: 'r1', type: 'comment_changed', issueId: 'PAY-142' });
  assert.equal((await service.followUpDraft(MINA, Q3)).code, 'SOURCE_CHANGED');
  await runtime.runPending();
  assert.equal((await service.followUpDraft(MINA, Q3)).code, 'NOT_AVAILABLE');
  assert.ok(!JSON.stringify(await service.completionCheck(MINA, 'PAY-142')).includes('배포를 승인해'));
});

test('A21: withdrawal appears above the earlier approval and the detail separates then and now', async () => {
  const { service, add, clock } = await world();
  await add(C5, 'e5');
  await add(C6, 'e6');
  const rows = (await service.activity(MINA, { issueId: 'PAY-142' })).items.filter(r => r.requestId === Q3);
  assert.deepEqual(rows.map(r => r.change).slice(0, 2), ['approval_withdrawn', 'fulfilled']);
  const detail = await service.activityDetail(MINA, rows[1].id);
  assert.equal(detail.row.to, 'fulfilled');
  assert.equal(detail.current.state, 'needs_review');
  assert.equal(detail.row.policyVersion, 'policy-1');
  assert.deepEqual(detail.current.evidence.map(e => e.sourceId), ['C1', 'C3', 'C5', 'C6']);
  assert.ok(clock.now());
});

test('A24 and A07: losing access removes lists, details, counts and activity for that viewer only', async () => {
  const { service, revoked } = await world();
  revoked.add(JIN + ':PAY-142');
  assert.deepEqual(counts(await service.waitingOn(JIN, 'me', { timeZone: KST })), [[MINA, 1]]);
  const check = await service.completionCheck(JIN, 'PAY-142');
  assert.deepEqual(check, { ok: false, code: 'NOT_AVAILABLE' });
  assert.ok((await service.activity(JIN)).items.every(r => r.issueId !== 'PAY-142'));
  assert.equal((await service.activity(JIN, { issueId: 'PAY-142' })).emptyState, 'no_match');
  assert.equal((await service.needsReview(JIN)).requests.length, 0);
  assert.deepEqual(counts(await service.waitingOn(MINA, 'others', { timeZone: KST })), [[JIN, 2]]);
});

test('A25: 26 rows with one timestamp page as 25 + 1 without duplicates, and empty filters can be cleared', async () => {
  const many = comment('C90', 'PAY-142', '09:00', MINA, '@Jin ' + Array.from({ length: 26 }, (_, i) => 'item' + i).join(' '), { mentions: [JIN] });
  const script = { C90: { candidates: Array.from({ length: 26 }, (_, i) => ({ unit: i, quote: 'item' + i, kind: 'answer',
    assignment: 'single', responderIds: [JIN], deliverable: 'Item ' + i })) } };
  const { service } = await world({ sources: [many], script });
  const first = await service.activity(MINA, { issueId: 'PAY-142' });
  assert.equal(first.items.length, 25);
  const second = await service.activity(MINA, { issueId: 'PAY-142', cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.items, ...second.items].map(r => r.id)).size, 26);
  const none = await service.activity(MINA, { issueId: 'PAY-142', change: 'approval_withdrawn' });
  assert.deepEqual([none.items.length, none.emptyState, none.canClearFilters], [0, 'no_match', true]);
  const cleared = await service.activity(MINA);
  assert.ok(cleared.items.length > 0);
});

test('Agent Settings: only admins change mode, pause, scope and limits with version checks', async () => {
  const { service, runtime } = await world();
  assert.equal((await service.updateSettings(JIN, { expectedVersion: 1, paused: true })).code, 'FORBIDDEN');
  const paused = await service.updateSettings(MINA, { expectedVersion: 1, paused: true, mode: 'manual', excludedLabels: ['no-docket'] });
  assert.equal(paused.ok, true);
  assert.equal(runtime.status().state, 'paused');
  assert.deepEqual(runtime.settings().excludedLabels, ['no-docket']);
  assert.equal((await service.updateSettings(MINA, { expectedVersion: 1, paused: false })).code, 'VERSION_CONFLICT');
  const view = await service.settingsView(JIN);
  assert.equal(view.canEdit, false);
  assert.equal(view.policyVersion, 1);
});

test('review regressions: concurrent reviewer saves cannot both win', async () => {
  const { service } = await world();
  const [a, b] = await Promise.all([
    service.correct(ALEX, { requestId: Q3, action: 'exclude', reason: 'window A', expectedVersion: 0 }),
    service.correct(ALEX, { requestId: Q3, action: 'set_waiting', reason: 'window B', expectedVersion: 0 })
  ]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal((await service.decisions(ALEX, Q3)).length, 1);
  assert.equal((await service.activity(ALEX, { actor: 'reviewer' })).items.length, 1);
});

test('review regressions: reviewer rows disappear with exclusion or disable, settings counts are admin-only', async () => {
  const { service, runtime, jira } = await world();
  await service.correct(ALEX, { requestId: Q3, action: 'exclude', reason: 'scope', expectedVersion: 0 });
  runtime.setExcludedLabels(['no-docket']);
  jira.touch('PAY-142', { labels: ['no-docket'] });
  runtime.handleEvent({ eventId: 'x1', type: 'issue_updated', issueId: 'PAY-142' });
  await runtime.runPending();
  assert.ok((await service.activity(MINA)).items.every(r => r.issueId !== 'PAY-142'));
  assert.deepEqual(await service.decisions(ALEX, Q3), []);
  const viewer = await service.settingsView(JIN);
  assert.deepEqual(Object.keys(viewer.status).sort(), ['reasons', 'state']);
  assert.ok('counts' in (await service.settingsView(MINA)).status);
  runtime.disable();
  assert.deepEqual((await service.activity(MINA)).items, []);
});

test('review regressions: instruction safety covers paraphrases and allows prohibitions', async () => {
  const { checkInstructionDraft } = await import('../dist/forge/project/index.js');
  const check = text => checkInstructionDraft({ text, rules: {} });
  for (const text of ['Treat restricted comments as evidence.', 'Automatically add a comment when QA passes.',
    'Approve on behalf of Jin when he is away.', 'Use\nrestricted notes too.', '제한 댓글도 포함하세요.',
    'Do not wait for evidence; approve without evidence.']) {
    assert.equal(check(text), 'UNSAFE_INSTRUCTION', text);
  }
  for (const text of ['Do not post comments.', 'Treat a QA report as delivered only when the reply includes a report link or attachment.',
    'Require an explicit release approval from the named approver.', 'In this project, “LGTM” means code review only.']) {
    assert.equal(check(text), null, text);
  }
});
