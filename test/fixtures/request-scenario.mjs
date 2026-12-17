// Synthetic Jira facts and a scripted fake model for request-engine tests.
// No real Jira site, token, customer data or model key is used here.

export const KST = 'Asia/Seoul';
export const MINA = 'm';
export const ALEX = 'a';
export const JIN = 'j';

/** Converts a KST wall-clock time on 2026-12-17 (or another day) to an ISO instant. */
export const at = (hhmm, day = '2026-12-17') => new Date(`${day}T${hhmm}:00+09:00`).toISOString();

export function comment(id, issueId, time, authorId, text, options = {}) {
  return {
    id,
    issueId,
    kind: 'comment',
    revision: options.revision ?? '1',
    authorId,
    createdAt: options.createdAt ?? at(time, options.day),
    visibility: options.visibility ?? 'public',
    blocks: options.blocks ?? [{ kind: 'text', text }],
    mentions: options.mentions ?? [],
    references: options.references ?? [],
    ...(options.appAuthored ? { appAuthored: options.appAuthored } : {})
  };
}

export function issue(key, category, sources, options = {}) {
  return {
    installationId: 'install-1',
    projectId: 'PAY',
    issueId: key,
    issueKey: key,
    status: { name: category === 'done' ? 'Done' : 'In Progress', category },
    sources,
    complete: options.complete ?? true,
    ...(options.failedStage ? { failedStage: options.failedStage } : {})
  };
}

// Common case from docs/ACCEPTANCE.md §1. Mentions resolve to account IDs.
export const C1 = comment('C1', 'PAY-142', '09:00', MINA,
  '@Alex, 보안 검토 결과와 QA 결과를 알려 주세요. @Jin, 배포를 승인해 주세요.', { mentions: [ALEX, JIN] });
export const C2 = comment('C2', 'PAY-142', '09:10', ALEX, '보안 검토 통과, QA 결과 PASS입니다.');
export const C3 = comment('C3', 'PAY-142', '09:15', JIN, '금요일 오전에 검토할게요.');
export const C4 = comment('C4', 'PAY-151', '09:20', MINA,
  '@Jin, 2026-12-17까지 롤백 여부를 알려 주세요.', { mentions: [JIN] });
export const C5 = comment('C5', 'PAY-142', '10:05', JIN, 'PAY-142 배포를 승인합니다.');
export const C6 = comment('C6', 'PAY-142', '10:10', JIN, '방금 한 PAY-142 배포 승인을 철회합니다.');

export const SCRIPT = {
  C1: {
    candidates: [
      { unit: 0, quote: '보안 검토 결과', kind: 'answer', assignment: 'single', responderIds: [ALEX],
        deliverable: 'Security review result' },
      { unit: 1, quote: 'QA 결과를 알려 주세요', kind: 'answer', assignment: 'single', responderIds: [ALEX],
        deliverable: 'QA result' },
      { unit: 2, quote: '배포를 승인해 주세요', kind: 'approval', assignment: 'single', responderIds: [JIN],
        deliverable: 'Release approval', target: { subject: 'PAY-142 release' } }
    ]
  },
  C2: {
    claims: [
      { request: { sourceId: 'C1', unit: 0 }, quote: '보안 검토 통과', relation: 'fulfillment', outcome: 'pass' },
      { request: { sourceId: 'C1', unit: 1 }, quote: 'QA 결과 PASS', relation: 'fulfillment', outcome: 'pass' }
    ]
  },
  C3: {
    claims: [{ request: { sourceId: 'C1', unit: 2 }, quote: '금요일 오전에 검토할게요', relation: 'promise',
      scheduledDate: '2026-12-18' }]
  },
  C4: {
    candidates: [{ unit: 0, quote: '2026-12-17까지 롤백 여부를 알려 주세요', kind: 'answer', assignment: 'single',
      responderIds: [JIN], deliverable: 'Rollback decision', dueDate: '2026-12-17' }]
  },
  C5: {
    claims: [{ request: { sourceId: 'C1', unit: 2 }, quote: 'PAY-142 배포를 승인합니다', relation: 'fulfillment',
      outcome: 'approved' }]
  },
  C6: {
    claims: [{ request: { sourceId: 'C1', unit: 2 }, quote: '배포 승인을 철회합니다', relation: 'withdrawal' }]
  }
};

/**
 * Fake model: returns scripted interpretations only for sources it actually received,
 * filling in the source ID and revision it was given. Records every call.
 */
export function scriptedModel(script = SCRIPT, options = {}) {
  const calls = [];
  return {
    role: options.role ?? 'request-analyst',
    modelVersion: options.modelVersion ?? 'fake-1',
    calls,
    async interpret(input) {
      calls.push(input);
      if (options.fail) throw new Error('fake model failure');
      const candidates = [];
      const claims = [];
      for (const source of input.sources) {
        const entry = script[source.id];
        if (!entry) continue;
        for (const c of entry.candidates ?? []) candidates.push({ sourceId: source.id, revision: source.revision, ...c });
        for (const c of entry.claims ?? []) claims.push({ sourceId: source.id, revision: source.revision, ...c });
      }
      for (const extra of options.extraCandidates ?? []) candidates.push(extra);
      for (const extra of options.extraClaims ?? []) claims.push(extra);
      return { candidates, claims };
    }
  };
}

/** Fake budget port: optional call limit, records reservations per role. */
export function fakeBudget(options = {}) {
  const reservations = [];
  const settled = [];
  const released = [];
  return {
    reservations, settled, released,
    reserve(request) {
      if (options.limitCalls !== undefined && reservations.length >= options.limitCalls) {
        return { ok: false, reason: 'limit_reached' };
      }
      const reservationId = 'res-' + (reservations.length + 1);
      reservations.push({ reservationId, ...request });
      return { ok: true, reservationId };
    },
    settle(reservationId, actualUnits) { settled.push({ reservationId, actualUnits }); },
    release(reservationId) { released.push(reservationId); }
  };
}

export const POLICY = { version: 'policy-1' };

export function deps(model, budget = fakeBudget(), extra = {}) {
  return { interpreter: model, budget, rootTaskId: 'root-task-1', ...extra };
}
