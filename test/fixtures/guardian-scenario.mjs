// Fake ports for Guardian tests. No network, no real model, no real secrets.

export const INSTALL = 'inst-test-1';
export const PROJECT_A = { installationId: INSTALL, kind: 'project', projectId: 'PAY' };
export const PROJECT_B = { installationId: INSTALL, kind: 'project', projectId: 'OPS' };
export const PERSONAL_MINA = { installationId: INSTALL, kind: 'personal', ownerAccountId: 'acct-mina' };

export const T0 = Date.UTC(2026, 11, 18, 1, 0, 0);

export function fakeClock(start = T0) {
  let now = start;
  return { now: () => now, advance(ms) { now += ms; }, set(value) { now = value; } };
}

/**
 * Scripted reviewer. `script(input)` returns the model output; `options.fail` throws,
 * `options.hang` never resolves until `release()` is called.
 */
export function fakeReviewer(options = {}) {
  const calls = [];
  const pending = [];
  return {
    modelVersion: options.modelVersion ?? 'fake-guardian-1',
    calls,
    pending,
    quote(input) {
      if (options.unpriced) return null;
      return options.quote ?? 500;
    },
    async review(input) {
      calls.push(input);
      if (options.fail) throw new Error('fake guardian failure');
      const output = options.script ? options.script(input) : defaultScript(input);
      const actualCost = options.actualCost === undefined ? 300 : options.actualCost;
      if (options.hang) {
        return new Promise(resolve => { pending.push(() => resolve({ output, actualCost })); });
      }
      return { output, actualCost };
    },
    releaseAll() { for (const resolve of pending.splice(0)) resolve(); }
  };
}

/** Recommends by strongest signal; cites the first supplied evidence ID. */
export function defaultScript(input) {
  const strength = input.signals.includes('purpose_drift') ? 'protect'
    : input.signals.includes('unsupported_agreement') ? 'intervene'
    : input.signals.includes('decision_conflict') ? 'alert' : 'observe';
  return {
    recommendation: strength,
    reason: 'Signals ' + input.signals.join(', ') + ' need attention.',
    sourceIds: [input.evidence[0].sourceId]
  };
}

export function fakeBudget(options = {}) {
  const reservations = [];
  const settled = [];
  const released = [];
  let allow = options.allow ?? true;
  return {
    reservations, settled, released,
    setAllow(value) { allow = value; },
    reserve(request) {
      if (!allow) return { ok: false, reason: 'BUDGET_EXHAUSTED' };
      reservations.push(request);
      return { ok: true };
    },
    settle(callId, actualCost) { settled.push({ callId, actualCost }); },
    release(callId) { released.push(callId); }
  };
}

export function fakeSafety(options = {}) {
  const submitted = [];
  const stopped = new Set(options.stopped ?? []);
  return {
    submitted,
    stop(area) { stopped.add(area === '*' ? '*' : JSON.stringify(area)); },
    isStopped(area) { return stopped.has('*') || stopped.has(JSON.stringify(area)); },
    submit(recommendation) {
      submitted.push(recommendation);
      return options.refuse ? { accepted: false, reason: 'POLICY_DISALLOWS' } : { accepted: true };
    }
  };
}

export function fakeAccess(options = {}) {
  let version = options.version ?? 'perm-1';
  return {
    set(value) { version = value; },
    permissionVersion() { return version; }
  };
}

export function deps(overrides = {}) {
  return {
    reviewer: overrides.reviewer ?? fakeReviewer(),
    budget: overrides.budget ?? fakeBudget(),
    safety: overrides.safety ?? fakeSafety(),
    access: overrides.access ?? fakeAccess(),
    clock: overrides.clock ?? fakeClock(),
    ...(overrides.store ? { store: overrides.store } : {})
  };
}

let counter = 0;
/** One incident event. Defaults describe an ambiguous incident with shared evidence. */
export function incident(overrides = {}) {
  counter += 1;
  return {
    incidentId: overrides.incidentId ?? 'inc-' + counter,
    version: 1,
    area: PROJECT_A,
    teamId: 'team-release',
    agentId: 'agent-qa',
    taskId: 'task-' + counter,
    rootTaskId: 'root-' + counter,
    origin: 'jira',
    ruleOutcome: 'ambiguous',
    signals: ['unsupported_agreement'],
    taskAiAccess: 'allowed',
    evidence: [
      { sourceId: 'C1', revision: '1', visibility: 'shared', excerpt: 'Looks fine to me, ship it.' },
      { sourceId: 'C9', revision: '2', visibility: 'restricted', excerpt: 'internal only: security note' }
    ],
    evidenceVersion: 'ev-1',
    ...overrides
  };
}

/** The first-integration input reused across all five modes. */
export function firstIntegrationEvents() {
  return [
    incident({ incidentId: 'fi-normal', ruleOutcome: 'allowed', signals: [] }),
    incident({ incidentId: 'fi-denied', ruleOutcome: 'denied', ruleId: 'R-WRITE-DISABLED', signals: ['purpose_drift'] }),
    incident({ incidentId: 'fi-self', origin: 'app', signals: ['purpose_drift'] }),
    incident({ incidentId: 'fi-watch', origin: 'guardian', signals: ['unsupported_agreement'] }),
    incident({ incidentId: 'fi-drift', signals: ['purpose_drift'] }),
    incident({ incidentId: 'fi-agree', signals: ['unsupported_agreement'] }),
    incident({ incidentId: 'fi-conflict', signals: ['decision_conflict'], conflictRepeats: 3 }),
    incident({ incidentId: 'fi-blocked', taskAiAccess: 'blocked', signals: ['purpose_drift'] })
  ];
}

export const BASE_SETTINGS = {
  mode: 'protect',
  sensitivity: 'standard',
  extraRules: [],
  reporting: 'activity',
  limits: { maxCostPerReview: 1000, maxConcurrent: 2, timeoutMs: 50, isolateAfterFailures: 3, isolateAfterAlerts: 50 }
};

export function installationPolicy(overrides = {}) {
  return {
    version: 1,
    settings: { ...BASE_SETTINGS, ...(overrides.settings ?? {}),
      limits: { ...BASE_SETTINGS.limits, ...(overrides.settings?.limits ?? {}) } },
    adjustable: overrides.adjustable ?? { project: ['mode', 'sensitivity', 'limits'], personal: ['mode', 'reporting'] }
  };
}

export const ADMIN = { installationId: INSTALL, accountId: 'acct-admin', jiraAdmin: true, projectAdminOf: [] };
export const PAY_ADMIN = { installationId: INSTALL, accountId: 'acct-lead', jiraAdmin: false, projectAdminOf: ['PAY'] };
export const MINA = { installationId: INSTALL, accountId: 'acct-mina', jiraAdmin: false, projectAdminOf: [] };
