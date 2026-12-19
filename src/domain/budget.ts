// Monetary values and per-token prices use integer micro-units of one ledger currency.
export interface BudgetLimit {
  scope: string;
  period: 'day' | 'week' | 'month' | 'lifetime';
  calls?: number;
  cost?: number;
}
export interface BudgetRequest {
  quotedModel?:string;
  rootTaskId: string;
  callId: string;
  now: number;
  limits: BudgetLimit[];
  maxCost: number | null;
  guardian?: boolean;
  lowPriority?: boolean;
}
export interface Meter {
  model: string;
  inputTokens: number;
  outputTokens: number;
}
export function rootCeilings(limits:BudgetLimit[],rootTaskId:string) {
  return limits.filter(l=>l.scope==="root:"+rootTaskId || l.scope==="installation")
    .map(l=>({...l}));
}

interface Reservation {
  quotedModel?:string;
  initialLimits?:BudgetLimit[];
  threshold?:0|70|90|100;
  meter?: Meter;
  confirmedCost?: number;
  evidence?: {receiptHash:string; statementHash:string; currency:string};
  id: string;
  scopes: string[];
  at: number;
  maxCost: number;
  status: 'reserved' | 'unknown' | 'settled';
  actualCost?: number;
  endedAt?: number;
}
export interface BudgetState { calls: Reservation[] }
export const initialBudget = (): BudgetState => ({calls: []});
interface Result {
  state: BudgetState;
  ok: boolean;
  reason?: string;
  threshold?: 0 | 70 | 90 | 100;
}
const valid = (n: number | null): n is number => n !== null && Number.isSafeInteger(n) && n >= 0;

export function quoteCost(inputTokens: number, maxOutputTokens: number, inputRate: number | null,
                          outputRate: number | null): number | null {
  if (!valid(inputRate) || !valid(outputRate) || !valid(inputTokens) || !valid(maxOutputTokens))
    return null;
  const amount = inputTokens * inputRate + maxOutputTokens * outputRate;
  return valid(amount) ? amount : null;
}

function windowStart(period: BudgetLimit['period'], now: number) {
  const date = new Date(now);
  switch (period) {
    case 'lifetime': return 0;
    case 'day': return date.setUTCHours(0,0,0,0);
    case 'week':
      date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
      return date.setUTCHours(0,0,0,0);
    case 'month':
      date.setUTCDate(1);
      return date.setUTCHours(0,0,0,0);
  }
}

export function usageFor(state: BudgetState, limit: BudgetLimit, now: number) {
  const start = windowStart(limit.period, now);
  const totals = {calls: 0, reserved: 0, charged: 0, unknown: 0};
  for (const call of state.calls) {
    if (call.at < start || call.at > now || !call.scopes.includes(limit.scope)) continue;
    totals.calls++;
    if (call.status === 'settled') totals.charged += call.confirmedCost ?? call.actualCost!;
    else {
      totals.reserved += call.maxCost;
      if (call.status === 'unknown') totals.unknown += call.maxCost;
    }
  }
  return totals;
}

// The caller derives all applicable scope limits server-side and must atomically
// compare-and-swap the returned state before issuing any external request.
export function reserveCall(state: BudgetState, request: BudgetRequest): Result {
  const {now, maxCost, rootTaskId, callId, limits} = request;
  const deny = (reason: string) => ({state, ok: false, reason});
  if (!valid(maxCost)) return deny('UNPRICED');
  if (!callId.trim() || !rootTaskId.trim() || !valid(now) || !Number.isFinite(new Date(now).getTime()))
    return deny('INVALID_REQUEST');
  if (state.calls.some(c => c.id === callId)) return deny('DUPLICATE_CALL');
  if (state.calls.some(c => c.at > now)) return deny('STALE_CLOCK');
  const scopes = [...new Set(limits.map(l => l.scope))];
  if (!scopes.includes('installation') || !scopes.includes('root:' + rootTaskId) ||
      (request.guardian && !scopes.includes('guardian'))) return deny('MISSING_SCOPE');
  let ratio = 0;
  // Keep the original ceilings even if a later child receives a more generous grant.
  const original=state.calls.find(c=>c.scopes.includes("root:"+rootTaskId) && c.initialLimits)?.initialLimits;
  for (const limit of [...limits,...(original??[])]) {
    if (!limit.scope.trim() || !Number.isFinite(windowStart(limit.period, now)) ||
        (limit.cost === undefined && limit.calls === undefined)) return deny('INVALID_LIMIT');
    const used = usageFor(state, limit, now);
    for (const [ceiling, current, extra] of [
      [limit.calls, used.calls, 1],
      [limit.cost, used.reserved + used.charged, maxCost]
    ] as const) {
      if (ceiling === undefined) continue;
      if (!valid(ceiling)) return deny('INVALID_LIMIT');
      if (current + extra > ceiling) return deny('BUDGET_EXHAUSTED');
      if (ceiling > 0) ratio = Math.max(ratio, (current + extra) / ceiling);
    }
  }
  if (request.lowPriority && ratio >= 0.9) return deny('LOW_PRIORITY_HELD');
  const threshold = ratio >= 1 ? 100 : ratio >= 0.9 ? 90 : ratio >= 0.7 ? 70 : 0;
  const entry: Reservation = {threshold,
    ...(request.quotedModel ? {quotedModel:request.quotedModel} : {}),
    ...(original?{}:{initialLimits:rootCeilings(limits,rootTaskId)}),id: callId, at: now, scopes, maxCost, status: 'reserved'};
  return {ok: true, state: {calls: [...state.calls, entry]},
    threshold};
}

export function settleCall(state: BudgetState, callId: string, actualCost: number | null, endedAt?:number): Result {
  const entry = state.calls.find(c => c.id === callId);
  if (!entry || (actualCost !== null && !valid(actualCost)))
    return {ok: false, state, reason: 'INVALID_SETTLEMENT'};
  if (entry.status === 'settled') {
    return actualCost === entry.actualCost ? {ok: true, state}
      : {ok: false, state, reason: 'ALREADY_SETTLED'};
  }
  const updated: Reservation = actualCost === null ? {...entry, status: 'unknown'}
    : {...entry, status: 'settled', actualCost};
  if (updated.endedAt===undefined && endedAt!==undefined && valid(endedAt) && endedAt>=entry.at)
    updated.endedAt=endedAt;
  return {ok: true, state: {calls: state.calls.map(c => c === entry ? updated : c)}};
}
