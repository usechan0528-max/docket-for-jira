// Fake Jira, dispatch store, approval/policy/safety ports and clock for jira-actions tests.
// No network, real Jira site, token or customer data is used. Every write call is recorded.

const tick = () => new Promise(resolve => setImmediate(resolve));

const targetKey = target => target.type === 'issue' ? `issue:${target.issueId}` : `project:${target.projectId}`;

/**
 * Fake Jira reachable only through asUser(). There is deliberately no asApp().
 * options.noContext: account IDs for which no user context can be obtained.
 */
export function fakeJira(options = {}) {
  const writes = [];
  const issues = new Map();
  const projects = new Map();
  const permissions = new Map();
  const hidden = new Set();
  const noContext = new Set(options.noContext ?? []);
  let lose = 0;
  let failures = [];
  let seq = 0;
  const contextCalls = [];

  function addIssue(issueId, extra = {}) {
    const issue = {
      id: issueId, key: extra.key ?? issueId, projectId: extra.projectId ?? 'PAY', version: extra.version ?? 1,
      fields: { assignee: null, priority: 'Medium', dueDate: null, status: 'In Progress', ...(extra.fields ?? {}) },
      transitions: extra.transitions ?? ['31', '41'], comments: [], dispatches: new Map()
    };
    issues.set(issueId, issue);
    return issue;
  }
  function addProject(projectId, extra = {}) {
    const project = { id: projectId, issueTypes: extra.issueTypes ?? ['10001', '10002'], created: [], dispatches: new Map() };
    projects.set(projectId, project);
    return project;
  }

  function client(user) {
    const canSee = target => !hidden.has(`${user.accountId}|${targetKey(target)}`);
    return {
      accountId: user.accountId,
      async readTarget(target) {
        await tick();
        if (!canSee(target)) return null;
        if (target.type === 'issue') {
          const issue = issues.get(target.issueId);
          if (!issue) return null;
          return { version: String(issue.version), transitions: [...issue.transitions] };
        }
        const project = projects.get(target.projectId);
        if (!project) return null;
        return { version: 'project', issueTypes: [...project.issueTypes] };
      },
      async hasPermission(kind, target) {
        await tick();
        const key = `${user.accountId}|${kind}|${targetKey(target)}`;
        return permissions.has(key) ? permissions.get(key) : true;
      },
      async write(payload, marker) {
        await tick();
        writes.push({ accountId: user.accountId, payload: structuredClone(payload), marker: structuredClone(marker) });
        const failure = failures.shift();
        if (failure) return { status: 'failed', code: failure };
        let result;
        if (payload.kind === 'create_issue') {
          const project = projects.get(payload.projectId);
          seq += 1;
          const issueId = `NEW-${seq}`;
          const issue = addIssue(issueId, { key: `${payload.projectId}-${900 + seq}`, projectId: payload.projectId });
          issue.fields = { ...issue.fields, ...payload.fields };
          issue.createdBy = user.accountId;
          project.created.push(issueId);
          project.dispatches.set(marker.dispatchId, { resultId: issueId, resultKey: issue.key });
          result = { status: 'succeeded', resultId: issueId, resultKey: issue.key };
        } else {
          const issue = issues.get(payload.issueId);
          let resultId = payload.issueId;
          if (payload.kind === 'comment') {
            seq += 1;
            resultId = `${payload.issueId}-c${seq}`;
            issue.comments.push({ id: resultId, authorId: user.accountId, body: payload.body, dispatchId: marker.dispatchId });
          } else if (payload.kind === 'assignee') issue.fields.assignee = payload.accountId;
          else if (payload.kind === 'priority') issue.fields.priority = payload.priorityId;
          else if (payload.kind === 'due_date') issue.fields.dueDate = payload.dueDate;
          else if (payload.kind === 'transition') issue.fields.status = payload.transitionId;
          issue.version += 1;
          issue.dispatches.set(marker.dispatchId, { resultId });
          result = { status: 'succeeded', resultId };
        }
        if (lose > 0) {
          lose -= 1;
          throw new Error('socket hang up after commit');
        }
        return result;
      },
      async findDispatch(target, dispatchId) {
        await tick();
        if (!canSee(target)) return null;
        const holder = target.type === 'issue' ? issues.get(target.issueId) : projects.get(target.projectId);
        if (!holder) return null;
        const found = holder.dispatches.get(dispatchId);
        return found ? { found: true, ...found } : { found: false };
      }
    };
  }

  return {
    writes, issues, projects,
    contextCalls,
    addIssue, addProject,
    gateway: {
      asUser(user) {
        contextCalls.push(user.accountId);
        return noContext.has(user.accountId) ? null : client(user);
      }
    },
    setPermission(accountId, kind, target, value) { permissions.set(`${accountId}|${kind}|${targetKey(target)}`, value); },
    hide(accountId, target) { hidden.add(`${accountId}|${targetKey(target)}`); },
    loseNextResponses(count = 1) { lose = count; },
    failNext(code = 'rejected') { failures.push(code); },
    /** Simulates someone else changing the issue outside the app. */
    touch(issueId) { issues.get(issueId).version += 1; }
  };
}

/** Versioned CAS store, the same contract as a single-row conditional UPDATE. */
export function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async read(key) {
      await tick();
      const row = rows.get(key);
      return row ? { version: row.version, record: structuredClone(row.record) } : null;
    },
    async write(key, expectedVersion, record) {
      await tick();
      const current = rows.get(key)?.version ?? 0;
      if (current !== expectedVersion) return false;
      rows.set(key, { version: current + 1, record: structuredClone(record) });
      return true;
    },
    async byDispatchId(dispatchId) {
      await tick();
      for (const row of rows.values()) if (row.record.dispatchId === dispatchId) return structuredClone(row.record);
      return null;
    }
  };
}

/** Approvals keyed by `${actionId}@${draftVersion}`; each binds a payload hash and an expiry. */
export function fakeApprovals() {
  const grants = new Map();
  const calls = [];
  return {
    calls,
    grant(actionId, draftVersion, payloadHash, expiresAt = '2026-12-18T00:00:00.000Z') {
      grants.set(`${actionId}@${draftVersion}`, { payloadHash, expiresAt });
    },
    revoke(actionId, draftVersion) { grants.delete(`${actionId}@${draftVersion}`); },
    async verify(input) {
      calls.push(input);
      const grant = grants.get(`${input.actionId}@${input.draftVersion}`);
      if (!grant) return { valid: false, reason: 'missing' };
      if (grant.payloadHash !== input.payloadHash) return { valid: false, reason: 'hash_mismatch' };
      if (grant.expiresAt <= input.at) return { valid: false, reason: 'expired' };
      return { valid: true, approvalId: `approval-${input.actionId}` };
    }
  };
}

export function fakePolicy(modes = {}, fallback = 'require_approval') {
  const calls = [];
  return {
    calls,
    modes,
    async decide(input) {
      calls.push(input);
      return modes[input.kind] ?? fallback;
    }
  };
}

export function fakeSafety(options = {}) {
  const admitted = [];
  const state = { stopped: options.stopped ?? false, limit: options.limit ?? Infinity };
  return {
    admitted, state,
    async admit(input) {
      if (state.stopped) return { ok: false, code: 'STOPPED' };
      if (admitted.length >= state.limit) return { ok: false, code: 'LIMIT_REACHED' };
      admitted.push(input);
      return { ok: true };
    }
  };
}

export function fakeClock(iso = '2026-12-17T01:00:00.000Z') {
  let current = Date.parse(iso);
  return {
    now: () => new Date(current).toISOString(),
    advance(ms) { current += ms; }
  };
}

export const USER = 'm';
export const OTHER = 'a';

export function caller(accountId = USER, extra = {}) {
  return { installationId: 'install-1', accountId, actor: 'user', ...extra };
}

/** Converts fake Jira comments to request-engine sources, as the evidence adapter would. */
export function sourcesFromJira(jira, issueId, createdAt) {
  return jira.issues.get(issueId).comments.map(c => ({
    id: c.id, issueId, kind: 'comment', revision: '1', authorId: c.authorId, createdAt,
    visibility: 'public', blocks: [{ kind: 'text', text: c.body }], mentions: [], references: [],
    ...(c.dispatchId ? { appAuthored: { dispatchId: c.dispatchId } } : {})
  }));
}
