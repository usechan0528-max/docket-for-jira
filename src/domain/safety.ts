// One ledger per protected scope, persisted with a version check before dispatch.
const defaults = {
  maxDelegationDepth: 3, perUser: 8, models: 12, tools: 40, messages: 40, concurrent: 8, concurrentModels: 2,
  startsPerMinute: 120, writesPerMinute: 20, noticesPerMinute: 20
};
export interface SafetyInput {
  userId?: string;
  rootTaskId: string;
  callId: string;
  action: string;
  target: string;
  inputVersion: string;
  path: string[];
  checkpoint: 'enqueue' | 'start' | 'commit';
  now: number;
  deadline: number;
  stopEpoch: number;
  authorized: boolean;
  approvalValid: boolean;
  kind: 'model' | 'tool' | 'write' | 'notify' | 'guardian';
  retryOf?: string;
  appEvent?: boolean;
  ambiguous?: boolean;
  resultFingerprint?: string;
  limits?: Partial<typeof defaults>;
}
type Failure = 'transient' | 'permanent' | 'unknown' | 'cancelled';
interface Call {
  limits?: SafetyInput["limits"];
  id: string;
  root: string;
  userId?: string;
  perUser?: number;
  concurrentModels?: number;
  operation: string;
  action: string;
  kind: SafetyInput['kind'];
  route: string;
  attempt: number;
  epoch: number;
  at: number;
  started?: number;
  status: 'queued' | 'running' | 'done' | Failure;
  fingerprint?: string;
}
export interface SafetyState { stopped: boolean; stopEpoch: number; calls: Call[] }
export const initialSafety = (): SafetyState => ({ stopped: false, stopEpoch: 0, calls: [] });
export function setStopped(state: SafetyState, stopped: boolean): SafetyState {
  if (state.stopped === stopped) return state;
  return { ...state, stopped, stopEpoch: state.stopEpoch + 1 };
}
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const model = (call: Call) => call.kind === 'model' || call.kind === 'guardian';
const open = (call: Call) => call.status === 'running' || call.status === 'queued';

export function failExecution(state: SafetyState, callId: string, now: number, failure: Failure): SafetyState {
  return { ...state, calls: state.calls.map(call =>
    call.id === callId && open(call) && time(now) && now >= call.at
      ? { ...call, status: failure, at: now }
      : call) };
}

export function checkExecution(state: SafetyState, input: SafetyInput):
    {ok: boolean; state: SafetyState; reason?: string} {
  const deny = (reason: string) => ({ok: false, state, reason});
  const {rootTaskId, callId, path, deadline, now, kind, action, target, inputVersion, retryOf} = input;
  if (state.stopped || state.stopEpoch !== input.stopEpoch) return deny('STOPPED');
  if (input.authorized !== true || input.approvalValid !== true) return deny('ACCESS_DENIED');
  if (!time(now) || !time(deadline) || now >= deadline) return deny('EXPIRED');
  if (input.appEvent) return deny('SELF_EVENT');
  if (input.ambiguous && (kind === 'write' || kind === 'notify')) return deny('REVIEW_REQUIRED');
  if (!Array.isArray(path) || path.length > 4 || new Set(path).size !== path.length)
    return deny('INVALID_ROUTE');
  if (![rootTaskId, callId, action, target, inputVersion, ...path].every(s => typeof s === 'string' && s.trim()))
    return deny('INVALID_INPUT');


  const route = JSON.stringify([path, deadline]);
  const operation = JSON.stringify([action, target, inputVersion]);
  const root = state.calls.filter(c => c.root === rootTaskId);
  const {userId} = input;
  if ((input.limits?.perUser !== undefined && !userId) ||
      (userId !== undefined && (typeof userId !== 'string' || !userId || userId.trim() !== userId)) ||
      (root.length && root[0]!.userId !== userId)) return deny('INVALID_PRINCIPAL');
  const previous = state.calls.find(c => c.id === callId);
  const cap = (key: keyof typeof defaults) => {
    const limits = [input.limits, root[0]?.limits, previous?.limits].map(l=>l?.[key] ?? defaults[key]);
    return limits.every(time) ? Math.min(defaults[key], ...limits) : 0;
  };
  const save = (record: Call) => ({
    ok: true, state: {...state, calls: previous
      ? state.calls.map(c => c === previous ? record : c) : [...state.calls, record]}
  });

  if (input.checkpoint === 'enqueue') {
    if (previous) return deny('DUPLICATE_CALL');
    const attempts = root.filter(c => c.operation === operation);
    const last = attempts.at(-1);
    if (last || retryOf !== undefined) {
      if (!last || last.id !== retryOf || last.route !== route || last.kind !== kind ||
          last.epoch !== state.stopEpoch || last.status !== 'transient' || last.attempt >= 2)
        return deny('DUPLICATE_OPERATION');
      if (now < last.at + 1000 * 2 ** last.attempt) return deny('BACKOFF');
    }
    if ((kind === 'write' || kind === 'notify') && state.calls.some(c =>
        c.operation === operation && (open(c) || c.status === 'unknown' || c.status === 'done')))
      return deny('DUPLICATE_EFFECT');
    const recent = state.calls.filter(c => c.action === action && c.at > now - 60000 && !open(c));
    if (recent.length >= 3 && recent.slice(-3).every(c => c.status !== 'done' && c.status !== 'cancelled'))
      return deny('ISOLATED');
    const call: Call = {id: callId, userId, ...(input.limits ? {limits:{...input.limits}} : {}),
      perUser: Math.min(cap('perUser'), root[0]?.perUser ?? defaults.perUser),
      concurrentModels: Math.min(cap('concurrentModels'), root[0]?.concurrentModels ?? defaults.concurrentModels), root: rootTaskId, action, operation, route, kind, at: now,
      epoch: state.stopEpoch, status: 'queued', attempt: attempts.length};
    if (model(call) && root.filter(model).length >= cap('models')) return deny('MODEL_LIMIT');
    if (!model(call) && root.filter(c => !model(c)).length >= cap('tools')) return deny('TOOL_LIMIT');
    if (kind === 'notify' && root.filter(c => c.kind === kind).length >= cap('messages'))
      return deny('MESSAGE_LIMIT');
    return save(call);
  }

  if (!previous || previous.operation !== operation || previous.root !== rootTaskId ||
      previous.epoch !== state.stopEpoch || previous.route !== route || previous.kind !== kind ||
      previous.at > now) return deny('STALE_CALL');
  if (input.checkpoint === 'start' && previous.status === 'queued') {
    const running = state.calls.filter(c => c.status === 'running' && c.epoch === state.stopEpoch);
    // A later grant can tighten an admission, never relax it or spend another user's slot.
    const personal = running.filter(c => c.userId === userId);
    const models = running.filter(model);
    const personalLimit = Math.min(cap('perUser'), previous.perUser ?? defaults.perUser,
      ...personal.map(c => c.perUser ?? defaults.perUser));
    const modelLimit = Math.min(cap('concurrentModels'), previous.concurrentModels ?? defaults.concurrentModels,
      ...models.map(c => c.concurrentModels ?? defaults.concurrentModels));
    if (running.length >= cap('concurrent') || personal.length >= personalLimit ||
        (model(previous) && models.length >= modelLimit))
      return deny('CONCURRENCY');
    const window = state.calls.filter(c => c.started !== undefined && c.started > now - 60000);
    if (window.length >= cap('startsPerMinute') ||
        (kind === 'write' && window.filter(c => c.kind === kind).length >= cap('writesPerMinute')) ||
        (kind === 'notify' && window.filter(c => c.kind === kind).length >= cap('noticesPerMinute')))
      return deny('RATE_LIMIT');
    return save({...previous, at: now, started: now, status: 'running'});
  }
  if (input.checkpoint === 'commit' && previous.status === 'running') {
    const fingerprint = input.resultFingerprint;
    if (fingerprint && root.filter(c => c.action === action && c.fingerprint === fingerprint).length >= 2)
      return deny('NO_PROGRESS');
    return save({...previous, at: now, status: 'done', ...(fingerprint ? {fingerprint} : {})});
  }
  return deny('INVALID_TRANSITION');
}
