// In-memory fake Jira project for project-runtime tests. No network access.

export function fakeProjectJira(projectId, { pageSize = 10 } = {}) {
  const issues = new Map();
  const reads = [];
  const jira = {
    issues,
    reads,
    add(issueId, { category = 'indeterminate', updatedAt, sources = [], labels = [] } = {}) {
      const latest = sources.reduce((max, s) => (s.createdAt > max ? s.createdAt : max), '1970-01-01T00:00:00.000Z');
      issues.set(issueId, { issueId, projectId, category, labels: [...labels], sources: [...sources],
        updatedAt: updatedAt ?? latest, state: 'present' });
      return jira;
    },
    addSource(issueId, source) {
      const issue = issues.get(issueId);
      issue.sources.push(source);
      if (source.createdAt > issue.updatedAt) issue.updatedAt = source.createdAt;
      else issue.updatedAt = new Date(Date.parse(issue.updatedAt) + 1).toISOString();
      return jira;
    },
    touch(issueId, changes) {
      const issue = issues.get(issueId);
      Object.assign(issue, changes);
      issue.updatedAt = new Date(Date.parse(issue.updatedAt) + 1000).toISOString();
      return jira;
    },
    async listIssues(project, cursor) {
      const visible = [...issues.values()]
        .filter(i => i.state === 'present' && i.projectId === project)
        .sort((a, b) => (a.issueId < b.issueId ? -1 : 1));
      const start = cursor ? Number(cursor) : 0;
      const page = visible.slice(start, start + pageSize).map(i => ({
        issueId: i.issueId, issueKey: i.issueId, projectId: i.projectId,
        statusCategory: i.category, updatedAt: i.updatedAt, labels: [...i.labels]
      }));
      const next = start + pageSize < visible.length ? String(start + pageSize) : null;
      return { issues: page, next };
    },
    async getIssue(issueId) {
      reads.push(issueId);
      const issue = issues.get(issueId);
      if (!issue || issue.state !== 'present') return { kind: 'unavailable' };
      if (issue.projectId !== projectId) return { kind: 'moved', projectId: issue.projectId };
      return {
        kind: 'facts',
        labels: [...issue.labels],
        facts: {
          installationId: 'install-1', projectId, issueId, issueKey: issueId,
          status: { name: issue.category === 'done' ? 'Done' : 'In Progress', category: issue.category },
          sources: issue.sources.map(s => ({ ...s, issueId })),
          complete: true,
          sourceVersion: Date.parse(issue.updatedAt)
        }
      };
    }
  };
  return jira;
}

/** A clock the test moves by hand. */
export function fakeClock(start) {
  let now = start;
  return { now: () => now, set(value) { now = value; } };
}

/** Wraps a model so each call waits for the test to release it. */
export function gatedModel(inner) {
  const gates = [];
  return {
    role: inner.role, modelVersion: inner.modelVersion, calls: inner.calls, gates,
    interpret(input) {
      return new Promise((resolve, reject) => {
        gates.push({ release: () => inner.interpret(input).then(resolve, reject) });
      });
    }
  };
}

export const tick = () => new Promise(resolve => setImmediate(resolve));
