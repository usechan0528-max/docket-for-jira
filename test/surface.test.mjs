import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSurface } from '../dist/surface.js';

const identity = {
  accountId: 'account-a', cloudId: 'cloud-a',
  installContext: 'ari:cloud:jira::site/cloud-a',
};
const project = { id: '10000', key: 'PAY' };
const issue = { id: '10011', key: 'PAY-11' };
const context = surface => ({
  ...identity,
  moduleKey: 'docket-' + surface,
  extension: surface === 'global' ? {} : surface === 'issue' ? { project, issue } : { project },
});
const denied = { status: 'unavailable' };
const port = {
  project: async id => id === project.id ? { ...project, canManage: false } : null,
  issue: async key => key === issue.key ? { ...issue, projectId: project.id } : null,
};

test('empty surfaces disclose only permitted navigation metadata', async () => {
  assert.deepEqual(await resolveSurface(context('global'), {}, port), {
    status: 'ready', surface: 'global', canManage: false,
  });
  assert.deepEqual(await resolveSurface(context('project'), {}, port), {
    status: 'ready', surface: 'project', projectKey: 'PAY', canManage: false,
  });
});

test('project fallback resolves the same authorized issue as the panel', async () => {
  const expected = { status: 'ready', surface: 'issue', projectKey: 'PAY', issueKey: 'PAY-11', canManage: false };
  assert.deepEqual(await resolveSurface(context('issue'), {}, port), expected);
  assert.deepEqual(await resolveSurface(context('project'), { issueKey: 'PAY-11' }, port), expected);
});

test('settings and in-project setup require current project administration', async () => {
  let canManage = true;
  const changingPort = { ...port, project: async () => ({ ...project, canManage }) };
  for (const allowed of [true, false]) {
    canManage = allowed;
    const expected = allowed ? { status: 'ready', surface: 'settings', projectKey: 'PAY', canManage } : denied;
    assert.deepEqual(await resolveSurface(context('settings'), {}, changingPort), expected);
    assert.deepEqual(await resolveSurface(context('project'), { settings: true }, changingPort), expected);
  }
});

test('invalid identity, forged navigation and ambiguous inputs never reach Jira', async () => {
  let calls = 0;
  const spy = { project: async () => { calls++; return null; }, issue: async () => { calls++; return null; } };
  for (const patch of [
    { accountId: '' }, { cloudId: undefined }, { installContext: null }, { cloudId: 'cloud-b' },
    { moduleKey: 'unknown' }, { extension: {} }, { extension: { project: { id: '../admin' } } },
  ]) {
    assert.deepEqual(await resolveSurface({ ...context('project'), ...patch }, {}, spy), denied);
  }
  for (const input of [
    null, [], { canManage: true }, { projectId: '10000' }, { issueKey: '../PAY-11' },
    { settings: true, issueKey: 'PAY-11' }, { accountId: 'admin' }, { issueKey: 'OTHER-1' },
  ]) {
    assert.deepEqual(await resolveSurface(context('project'), input, spy), denied);
  }
  for (const surface of ['global', 'settings', 'issue']) {
    assert.deepEqual(await resolveSurface(context(surface), { issueKey: issue.key }, spy), denied);
  }
  assert.equal(calls, 0);
});

test('moved, restricted, stale and failed Jira reads cannot disclose metadata', async () => {
  for (const patch of [
    { project: async () => null },
    { project: async () => ({ ...project, id: '10001', canManage: true }) },
    { project: async () => ({ ...project, key: 'OTHER', canManage: true }) },
    { issue: async () => null },
    { issue: async () => ({ ...issue, projectId: '10001' }) },
    { issue: async () => ({ ...issue, projectId: project.id, id: '10012' }) },
    { issue: async () => ({ ...issue, projectId: project.id, key: 'PAY-12' }) },
    { issue: async () => { throw new Error('private'); } },
  ]) {
    assert.deepEqual(await resolveSurface(context('issue'), {}, { ...port, ...patch }), denied);
  }
});
