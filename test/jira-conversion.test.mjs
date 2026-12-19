import test from 'node:test';
import assert from 'node:assert/strict';
import {
  previewConversion, confirmConversion, reconcileConversion, mergeConvertedWork,
  handleConversionPreview, handleConversionConfirm
} from '../dist/domain/conversion/index.js';
import { dispatchKey } from '../dist/domain/actions/index.js';
import {
  fakeJira, memoryStore, fakeApprovals, fakePolicy, fakeSafety, fakeClock, caller, USER, OTHER
} from './fixtures/fake-jira.mjs';

const NOTE = 'PRIVATE NOTE: salary negotiation with vendor';
const CHAT = 'chat: ask Jin quietly';

function privateTasks() {
  const tasks = new Map();
  const linkCalls = [];
  let interfere = 0;
  tasks.set('task-1', {
    taskId: 'task-1', installationId: 'install-1', ownerAccountId: USER, version: 3,
    title: 'Prepare rollback checklist', description: 'Steps for PAY rollback', dueDate: '2026-12-20', priority: 'High',
    notes: [NOTE], attachments: [{ id: 'att-1', name: 'contract.pdf' }], chats: [CHAT], memoryRefs: ['mem-1'],
    jiraLink: null
  });
  return {
    tasks, linkCalls,
    /** Makes the next N link attempts lose to a concurrent edit of the task. */
    interfere(count = 1) { interfere = count; },
    reader: {
      async read(installationId, owner, taskId) {
        const task = tasks.get(taskId);
        return task && task.installationId === installationId && task.ownerAccountId === owner ? structuredClone(task) : null;
      }
    },
    linker: {
      async link(installationId, owner, taskId, expectedVersion, link) {
        linkCalls.push({ taskId, expectedVersion, link });
        const task = tasks.get(taskId);
        if (!task || task.ownerAccountId !== owner || task.installationId !== installationId) return false;
        if (interfere > 0) { interfere -= 1; task.version += 1; return false; }
        if (task.version !== expectedVersion) return false;
        task.jiraLink = link;
        task.version += 1;
        return true;
      }
    }
  };
}

const META = {
  '10001': [
    { id: 'summary', name: 'Summary', required: true, type: 'string' },
    { id: 'description', name: 'Description', required: false, type: 'text' },
    { id: 'duedate', name: 'Due date', required: false, type: 'date' },
    { id: 'priority', name: 'Priority', required: false, type: 'priority' }
  ],
  '10002': [
    { id: 'summary', name: 'Summary', required: true, type: 'string' },
    { id: 'customfield_100', name: 'Team', required: true, type: 'string' }
  ]
};

function setup(options = {}) {
  const jira = fakeJira(options.jira);
  jira.addProject('PAY');
  const store = memoryStore();
  const approvals = fakeApprovals();
  const policy = fakePolicy({ create_issue: options.mode ?? 'automatic' });
  const safety = fakeSafety();
  const clock = fakeClock();
  const personal = privateTasks();
  const metaCalls = [];
  const createMeta = {
    async fields(who, projectId, issueTypeId) {
      metaCalls.push({ accountId: who.accountId, projectId, issueTypeId });
      if (options.hiddenProjectFor === who.accountId) return null;
      return projectId === 'PAY' ? META[issueTypeId] ?? null : null;
    }
  };
  const deps = { jira: jira.gateway, store, approvals, policy, safety, clock,
    tasks: personal.reader, linker: personal.linker, createMeta };
  return { jira, store, approvals, policy, personal, deps, metaCalls };
}

const MAPPING = {
  summary: { from: 'title' },
  description: { from: 'description' },
  duedate: { from: 'dueDate' }
};

async function preview(env, extra = {}) {
  return previewConversion({ caller: caller(), taskId: 'task-1', projectId: 'PAY', issueTypeId: '10001',
    mapping: MAPPING, ...extra }, env.deps);
}

async function confirmWith(env, previewed, extra = {}) {
  return confirmConversion({
    caller: caller(), taskId: 'task-1', projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING,
    expectedVersion: previewed.data.taskVersion, previewHash: previewed.data.previewHash, confirmed: true,
    idempotencyKey: 'convert-1', ...extra
  }, env.deps);
}

test('preview shows only the mapped public fields, the diff from the private task and what is excluded', async () => {
  const env = setup();
  const result = await preview(env);
  assert.equal(result.ok, true, result.code);
  const p = result.data;
  assert.deepEqual(p.fields, { summary: 'Prepare rollback checklist', description: 'Steps for PAY rollback',
    duedate: '2026-12-20' });
  assert.deepEqual(p.missingRequired, []);
  assert.equal(p.ready, true);
  assert.deepEqual(p.notIncluded, { notes: 1, attachments: 1, chats: 1, memory: 1 });
  assert.deepEqual(p.privateOnly, ['priority']);
  assert.deepEqual(p.diff.find(d => d.fieldId === 'summary'),
    { fieldId: 'summary', name: 'Summary', from: 'title', privateValue: 'Prepare rollback checklist',
      publicValue: 'Prepare rollback checklist' });
  assert.equal(p.visibility.projectId, 'PAY');
  assert.match(p.visibility.message, /Everyone who can browse/);
  const text = JSON.stringify(p);
  assert.equal(text.includes(NOTE) || text.includes(CHAT) || text.includes('contract.pdf') || text.includes('mem-1'), false);
  assert.equal(p.taskVersion, 3);
  assert.equal((await preview(env)).data.previewHash, p.previewHash);
  assert.equal(env.metaCalls[0].accountId, USER);
  assert.equal(env.jira.writes.length, 0);
});

test('preview reports missing required fields and typed values are shown as typed', async () => {
  const env = setup();
  const result = await preview(env, { issueTypeId: '10002', mapping: { summary: { from: 'title' } } });
  assert.deepEqual(result.data.missingRequired, ['customfield_100']);
  assert.equal(result.data.ready, false);
  const typed = await preview(env, { issueTypeId: '10002',
    mapping: { summary: { from: 'title' }, customfield_100: { value: 'Payments' } } });
  assert.equal(typed.data.ready, true);
  assert.deepEqual(typed.data.diff.find(d => d.fieldId === 'customfield_100'),
    { fieldId: 'customfield_100', name: 'Team', from: 'typed', privateValue: null, publicValue: 'Payments' });
});

test('notes, attachments, chats and memory cannot be mapped; invalid fields are refused', async () => {
  const env = setup();
  for (const from of ['notes', 'attachments', 'chats', 'memory', 'memoryRefs']) {
    const result = await preview(env, { mapping: { ...MAPPING, description: { from } } });
    assert.equal(result.code, 'INVALID_INPUT', from);
  }
  assert.equal((await preview(env, { mapping: { ...MAPPING, labels: { value: 'x' } } })).code, 'INVALID_INPUT');
  assert.equal((await preview(env, { mapping: { ...MAPPING, duedate: { value: '20/12/2026' } } })).code, 'INVALID_INPUT');
  assert.equal((await preview(env, { mapping: { summary: { from: 'title', value: 'x' } } })).code, 'INVALID_INPUT');
});

test('conversion is user-initiated and owner-only; unavailable projects reveal nothing', async () => {
  const env = setup();
  assert.equal((await previewConversion({ caller: caller(USER, { actor: 'agent' }), taskId: 'task-1', projectId: 'PAY',
    issueTypeId: '10001', mapping: MAPPING }, env.deps)).code, 'NOT_PERMITTED');
  assert.equal((await previewConversion({ caller: caller(OTHER), taskId: 'task-1', projectId: 'PAY',
    issueTypeId: '10001', mapping: MAPPING }, env.deps)).code, 'NOT_AVAILABLE');
  const hidden = setup({ hiddenProjectFor: USER });
  assert.equal((await preview(hidden)).code, 'NOT_AVAILABLE');
  const previewed = await preview(env);
  const agent = await confirmWith(env, previewed, { caller: caller(USER, { actor: 'agent' }) });
  assert.equal(agent.code, 'NOT_PERMITTED');
  assert.equal(env.jira.writes.length, 0);
});

test('confirm creates one issue as the user from the previewed fields and links both sides', async () => {
  const env = setup();
  const previewed = await preview(env);
  const result = await confirmWith(env, previewed);
  assert.equal(result.ok, true, result.code);
  assert.equal(env.jira.writes.length, 1);
  const [write] = env.jira.writes;
  assert.equal(write.accountId, USER);
  assert.deepEqual(write.payload, { kind: 'create_issue', projectId: 'PAY', issueTypeId: '10001',
    fields: previewed.data.fields });
  assert.equal(JSON.stringify(write).includes(NOTE), false);
  const created = env.jira.projects.get('PAY').created;
  assert.equal(created.length, 1);
  assert.equal(result.data.issueId, created[0]);
  assert.equal(result.data.linked, true);
  // Jira side carries only the opaque dispatch marker; the private side keeps the original task.
  assert.ok(env.jira.projects.get('PAY').dispatches.has(write.marker.dispatchId));
  const task = env.personal.tasks.get('task-1');
  assert.equal(task.title, 'Prepare rollback checklist');
  assert.deepEqual(task.notes, [NOTE]);
  assert.deepEqual(task.jiraLink, { issueId: created[0], issueKey: result.data.issueKey, conversionId: write.marker.dispatchId });
  // The converted task and its issue count once.
  const merged = mergeConvertedWork([...env.personal.tasks.values()], created);
  assert.equal(merged.total, 1);
  // Confirming again (double click, second window) does not create another issue.
  const again = await confirmWith(env, previewed, { idempotencyKey: 'convert-2' });
  assert.equal(again.ok, true);
  assert.equal(again.data.replayed, true);
  assert.equal(env.jira.writes.length, 1);
});

test('confirmation, preview hash, task version and required fields are checked before creating', async () => {
  const env = setup();
  const previewed = await preview(env);
  assert.equal((await confirmWith(env, previewed, { confirmed: false })).code, 'CONFIRMATION_REQUIRED');
  assert.equal((await confirmWith(env, previewed, { previewHash: 'sha256:other' })).code, 'VERSION_CONFLICT');
  assert.equal((await confirmWith(env, previewed, { mapping: { summary: { from: 'title' } } })).code, 'VERSION_CONFLICT');
  // The private task changes after the preview.
  env.personal.tasks.get('task-1').title = 'Edited title';
  env.personal.tasks.get('task-1').version = 4;
  assert.equal((await confirmWith(env, previewed)).code, 'VERSION_CONFLICT');
  const missing = await preview(env, { issueTypeId: '10002', mapping: { summary: { from: 'title' } } });
  assert.equal((await confirmWith(env, missing, { issueTypeId: '10002', mapping: { summary: { from: 'title' } } })).code,
    'INVALID_INPUT');
  assert.equal(env.jira.writes.length, 0);
});

test('an explicit failure keeps the private task and draft; a new confirmation creates exactly one issue', async () => {
  const env = setup();
  const previewed = await preview(env);
  env.jira.failNext('rejected');
  const failed = await confirmWith(env, previewed);
  assert.equal(failed.code, 'WRITE_FAILED');
  const task = env.personal.tasks.get('task-1');
  assert.equal(task.version, 3);
  assert.equal(task.jiraLink, null);
  const record = (await env.store.read(dispatchKey('install-1', 'convert:task-1', 3))).record;
  assert.equal(record.status, 'failed');
  assert.deepEqual(record.payload.fields, previewed.data.fields);
  const retried = await confirmWith(env, previewed, { idempotencyKey: 'convert-2' });
  assert.equal(retried.ok, true, retried.code);
  assert.equal(env.jira.projects.get('PAY').created.length, 1);
});

test('a lost create response finds the created issue and links it without creating a duplicate', async () => {
  const env = setup();
  const previewed = await preview(env);
  env.jira.loseNextResponses(1);
  const result = await confirmWith(env, previewed);
  assert.equal(result.ok, true, result.code);
  assert.equal(result.data.reconciled, true);
  assert.equal(env.jira.writes.length, 1);
  const created = env.jira.projects.get('PAY').created;
  assert.equal(created.length, 1);
  assert.equal(env.personal.tasks.get('task-1').jiraLink.issueId, created[0]);
  const again = await confirmWith(env, previewed, { idempotencyKey: 'convert-3' });
  assert.equal(again.ok, true);
  assert.equal(env.jira.writes.length, 1);
  assert.equal(mergeConvertedWork([...env.personal.tasks.values()], created).total, 1);
});

test('an unresolved lost create is never resent; a later reconcile links the issue once it appears', async () => {
  const env = setup();
  const previewed = await preview(env);
  // The request reaches Jira but neither the response nor the marker search sees it yet.
  const original = env.jira.gateway.asUser.bind(env.jira.gateway);
  let visible = false;
  env.jira.gateway.asUser = user => {
    const client = original(user);
    return client && { ...client,
      async write(payload, marker) { await client.write(payload, marker); throw new Error('timeout'); },
      async findDispatch(target, id) { return visible ? client.findDispatch(target, id) : { found: false }; } };
  };
  const first = await confirmWith(env, previewed);
  assert.equal(first.code, 'WRITE_UNKNOWN');
  assert.equal(env.personal.tasks.get('task-1').jiraLink, null);
  const retry = await confirmWith(env, previewed, { idempotencyKey: 'convert-2' });
  assert.equal(retry.code, 'WRITE_UNKNOWN');
  assert.equal(env.jira.writes.length, 1);
  env.personal.tasks.get('task-1').version++;
  const edited = await confirmWith(env, await preview(env), { idempotencyKey: 'after-edit' });
  assert.equal(edited.code, 'WRITE_UNKNOWN');
  assert.equal(env.jira.writes.length, 1);
  visible = true;
  const recovered = await reconcileConversion({ caller: caller(), taskId: 'task-1', draftVersion: 3 }, env.deps);
  assert.equal(recovered.ok, true, recovered.code);
  assert.equal(env.personal.tasks.get('task-1').jiraLink.issueId, env.jira.projects.get('PAY').created[0]);
  assert.equal(env.jira.writes.length, 1);
});

test('two windows confirming the same conversion create one issue', async () => {
  const env = setup();
  const previewed = await preview(env);
  const results = await Promise.all([
    confirmWith(env, previewed, { idempotencyKey: 'w1' }),
    confirmWith(env, previewed, { idempotencyKey: 'w2' })
  ]);
  assert.equal(env.jira.writes.length, 1);
  assert.ok(results.some(r => r.ok));
  assert.ok(results.every(r => r.ok || r.code === 'IN_PROGRESS'));
});

test('a link that loses to a concurrent task edit is retried without another create', async () => {
  const env = setup();
  const previewed = await preview(env);
  env.personal.interfere(1);
  const result = await confirmWith(env, previewed);
  assert.equal(result.ok, true, result.code);
  assert.equal(result.data.linked, true);
  assert.equal(env.personal.linkCalls.length, 2);
  assert.equal(env.jira.writes.length, 1);
  // If linking keeps failing, the created issue is reported and a later confirm only links.
  const env2 = setup();
  const p2 = await preview(env2);
  env2.personal.interfere(2);
  const pending = await confirmWith(env2, p2);
  assert.equal(pending.ok, true);
  assert.equal(pending.data.linked, false);
  const relinked = await confirmWith(env2, p2, { idempotencyKey: 'convert-2', expectedVersion: 3 });
  assert.equal(relinked.ok, true, relinked.code);
  assert.equal(relinked.data.linked, true);
  assert.equal(env2.jira.writes.length, 1);
});

test('creation policy applies: without approval nothing is created and the task is unchanged', async () => {
  const env = setup({ mode: 'require_approval' });
  const previewed = await preview(env);
  const result = await confirmWith(env, previewed);
  assert.equal(result.code, 'APPROVAL_REQUIRED');
  assert.equal(env.jira.writes.length, 0);
  assert.equal(env.personal.tasks.get('task-1').version, 3);
  const disabled = setup({ mode: 'disabled' });
  assert.equal((await confirmWith(disabled, await preview(disabled))).code, 'NOT_PERMITTED');
  assert.equal(disabled.jira.writes.length, 0);
});

test('resolver handlers take the caller from context and validate strictly', async () => {
  const env = setup();
  const ctx = { accountId: USER, installationId: 'install-1' };
  const previewPayload = { taskId: 'task-1', projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING };
  assert.equal((await handleConversionPreview({}, previewPayload, env.deps)).code, 'USER_CONTEXT_REQUIRED');
  assert.equal((await handleConversionPreview(ctx, { ...previewPayload, ownerAccountId: USER }, env.deps)).code,
    'INVALID_INPUT');
  const previewed = await handleConversionPreview(ctx, previewPayload, env.deps);
  assert.equal(previewed.ok, true);
  const confirmPayload = { requestId: 'req-1', idempotencyKey: 'k1', targetRef: 'task-1', expectedVersion: 3,
    input: { projectId: 'PAY', issueTypeId: '10001', mapping: MAPPING, previewHash: previewed.data.previewHash,
      confirmed: true } };
  const other = await handleConversionConfirm({ accountId: OTHER, installationId: 'install-1' }, confirmPayload, env.deps);
  assert.equal(other.code, 'NOT_AVAILABLE');
  assert.equal(other.requestId, 'req-1');
  const ok = await handleConversionConfirm(ctx, confirmPayload, env.deps);
  assert.equal(ok.ok, true, ok.code);
  assert.equal(env.jira.writes.length, 1);
});
