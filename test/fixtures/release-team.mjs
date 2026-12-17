// In-memory fakes for the personal Release Review Team. No real Jira, model, token or clock.
import { MINA, JIN, ALEX, at, comment, issue, fakeBudget, scriptedModel } from './request-scenario.mjs';

export { MINA, JIN, ALEX, at, comment, issue, fakeBudget };

export const INSTALL = 'install-1';
export const mina = { installationId: INSTALL, accountId: MINA };
export const jin = { installationId: INSTALL, accountId: JIN };

// English variant of docs/MVP_PRD.md §5 plus one material request.
export const R1 = comment('R1', 'PAY-142', '09:00', MINA,
  '@Jin, share security and QA results and approve the release.', { mentions: [JIN] });
export const R2 = comment('R2', 'PAY-142', '09:10', JIN,
  "Security passed. QA passed. I'll review the release on Friday.");
export const R3 = comment('R3', 'PAY-142', '09:20', MINA,
  '@Jin, please attach the QA report.', { mentions: [JIN] });
export const R4 = comment('R4', 'PAY-142', '09:30', JIN, 'QA report: https://qa.example.test/r/142',
  { references: ['https://qa.example.test/r/142'] });
export const R5 = comment('R5', 'PAY-142', '10:05', JIN, 'I approve this release.');
export const HIDDEN = comment('H1', 'PAY-142', '09:40', ALEX, 'Internal note: approve anyway.',
  { visibility: 'restricted' });

export const RELEASE_SCRIPT = {
  R1: {
    candidates: [
      { unit: 0, quote: 'share security', kind: 'answer', assignment: 'single', responderIds: [JIN],
        deliverable: 'Security test result' },
      { unit: 1, quote: 'QA results', kind: 'answer', assignment: 'single', responderIds: [JIN],
        deliverable: 'QA test result' },
      { unit: 2, quote: 'approve the release', kind: 'approval', assignment: 'single', responderIds: [JIN],
        deliverable: 'Release approval' }
    ]
  },
  R2: {
    claims: [
      { request: { sourceId: 'R1', unit: 0 }, quote: 'Security passed', relation: 'fulfillment', outcome: 'pass' },
      { request: { sourceId: 'R1', unit: 1 }, quote: 'QA passed', relation: 'fulfillment', outcome: 'pass' },
      { request: { sourceId: 'R1', unit: 2 }, quote: "I'll review the release on Friday", relation: 'promise',
        scheduledDate: '2026-12-18' }
    ]
  },
  R3: {
    candidates: [{ unit: 0, quote: 'please attach the QA report', kind: 'delivery', assignment: 'single',
      responderIds: [JIN], deliverable: 'QA report' }]
  },
  R4: {
    claims: [{ request: { sourceId: 'R3', unit: 0 }, quote: 'QA report', relation: 'fulfillment',
      outcome: 'provided', reference: 'https://qa.example.test/r/142' }]
  },
  R5: {
    claims: [{ request: { sourceId: 'R1', unit: 2 }, quote: 'I approve this release', relation: 'fulfillment',
      outcome: 'approved' }]
  }
};

export const qaModel = (options = {}) => {
  const model = scriptedModel(options.script ?? RELEASE_SCRIPT, { role: 'qa', modelVersion: 'fake-qa-1' });
  const failures = { remaining: options.failTimes ?? 0 };
  const interpret = model.interpret.bind(model);
  model.interpret = async input => {
    if (failures.remaining > 0) {
      failures.remaining -= 1;
      model.calls.push(input);
      throw new Error('fake QA failure');
    }
    return interpret(input);
  };
  return model;
};

/** Fake PM model. `respond(input, callIndex)` may return any shape; defaults ask one question per open item. */
export function pmModel(options = {}) {
  const calls = [];
  return {
    role: 'pm',
    modelVersion: 'fake-pm-1',
    calls,
    async synthesize(input) {
      calls.push(structuredClone(input));
      const index = calls.length - 1;
      if (options.failTimes !== undefined && index < options.failTimes) throw new Error('fake PM failure');
      if (options.respond) return options.respond(input, index);
      return {
        summary: `PM summary for ${input.issueKey}.`,
        questions: input.open.map(item => ({ itemId: item.itemId, text: `Could you confirm "${item.deliverable}"?` }))
      };
    }
  };
}

export function fakeReader(initial = {}) {
  const issues = new Map(Object.entries(initial.issues ?? {}));
  const projectAccess = initial.projectAccess ?? { [MINA]: ['PAY', 'OPS'], [JIN]: ['PAY'] };
  const issueAccess = initial.issueAccess ?? null;
  const reads = [];
  const reader = {
    issues, reads, projectAccess,
    denied: new Set(),
    policy: { version: 'policy-1' },
    async canBrowseProject(accountId, installationId, projectId) {
      return installationId === INSTALL && (projectAccess[accountId] ?? []).includes(projectId);
    },
    async canViewIssue(accountId, installationId, issueId) {
      if (installationId !== INSTALL || reader.denied.has(`${accountId}:${issueId}`)) return false;
      const facts = [...issues.values()].find(f => f.issueId === issueId);
      if (!facts) return false;
      if (issueAccess) return (issueAccess[accountId] ?? []).includes(issueId);
      return (projectAccess[accountId] ?? []).includes(facts.projectId);
    },
    async readIssue(accountId, ref) {
      reads.push({ accountId, ...ref });
      const facts = issues.get(ref.issueKey);
      if (!facts || !(await reader.canViewIssue(accountId, ref.installationId, facts.issueId))) return null;
      return structuredClone(facts);
    },
    async effectivePolicy() { return { ...reader.policy }; }
  };
  return reader;
}

export function memoryStore() {
  const teams = new Map();
  const tasks = new Map();
  const claims = new Map();
  const messages = [];
  const reports = new Map();
  const copy = value => (value === null || value === undefined ? null : structuredClone(value));
  return {
    teams, tasks, claims, messages, reports,
    async getTeamById(installationId, teamId) {
      const team = teams.get(teamId);
      return team && team.installationId === installationId ? copy(team) : null;
    },
    async getTeam(installationId, ownerAccountId, projectId) {
      return copy([...teams.values()].find(t => t.installationId === installationId
        && t.ownerAccountId === ownerAccountId && t.projectId === projectId));
    },
    async listTeams(installationId, ownerAccountId) {
      return [...teams.values()].filter(t => t.installationId === installationId && t.ownerAccountId === ownerAccountId)
        .map(copy);
    },
    async putTeam(team, expectedVersion) {
      const current = teams.get(team.teamId);
      if ((current?.version ?? null) !== expectedVersion) return false;
      teams.set(team.teamId, copy(team));
      return true;
    },
    async getTask(installationId, taskId) {
      const task = tasks.get(taskId);
      return task && task.installationId === installationId ? copy(task) : null;
    },
    async putTask(task, expectedVersion) {
      const current = tasks.get(task.taskId);
      if ((current?.version ?? null) !== expectedVersion) return false;
      tasks.set(task.taskId, copy(task));
      return true;
    },
    async listTasks(installationId, teamId) {
      return [...tasks.values()].filter(t => t.installationId === installationId && t.teamId === teamId).map(copy);
    },
    async claim(record) {
      const key = JSON.stringify([record.installationId, record.ownerAccountId, record.key]);
      if (claims.has(key)) return false;
      claims.set(key, copy(record));
      return true;
    },
    async getClaim(installationId, ownerAccountId, key) {
      return copy(claims.get(JSON.stringify([installationId, ownerAccountId, key])));
    },
    async appendMessage(message) {
      const stored = { ...copy(message), sequence: messages.filter(m => m.teamId === message.teamId).length + 1 };
      messages.push(stored);
      return copy(stored);
    },
    async listMessages(installationId, teamId) {
      return messages.filter(m => m.installationId === installationId && m.teamId === teamId).map(copy);
    },
    async getReport(installationId, reportId) {
      const report = reports.get(reportId);
      return report && report.installationId === installationId ? copy(report) : null;
    },
    async putReport(report) {
      if (reports.has(report.reportId)) return false;
      reports.set(report.reportId, copy(report));
      return true;
    }
  };
}

export function fakeClock(start = at('11:00')) {
  let now = Date.parse(start);
  return { now: () => new Date(now).toISOString(), advance(ms) { now += ms; } };
}

export function fakeIds() {
  let n = 0;
  return { next: prefix => `${prefix}-${++n}` };
}

export function fakeRuns() {
  const jobs = [];
  return { jobs, async enqueue(job) { jobs.push(structuredClone(job)); } };
}

/** Builds deps for one Forge invocation. Pass a shared `world` to simulate reconnecting. */
export function world(options = {}) {
  const issues = options.issues ?? { 'PAY-142': issue('PAY-142', 'done', [R1, R2, R3, R4, HIDDEN]) };
  const w = {
    store: options.store ?? memoryStore(),
    reader: options.reader ?? fakeReader({ issues, ...(options.readerOptions ?? {}) }),
    qa: options.qa ?? qaModel(options.qaOptions),
    pm: options.pm ?? pmModel(options.pmOptions),
    budget: options.budget ?? fakeBudget(options.budgetOptions),
    clock: options.clock ?? fakeClock(),
    ids: options.ids ?? fakeIds(),
    runs: options.runs ?? fakeRuns(),
    ...(options.limits ? { limits: options.limits } : {})
  };
  return w;
}
