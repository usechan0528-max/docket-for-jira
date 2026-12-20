/** Server-assembled references only. Persist transitions with compare-and-swap before dispatch. */
export interface CollaborationContext {
  taskId: string;
  rootTaskId: string;
  teamId: string;
  path: string[];
  deadline: number;
}
export interface CollaborationPolicy {
  actor: string;
  now: number;
  rootTaskId: string;
  teamId: string;
  deadline: number;
  enabled: boolean;
  /** Validate deployment, task, consent, channel and current source grants. */
  permitted: (target: string, sourceRefs: string[]) => boolean;
}
export interface CollaborationPlan extends CollaborationContext {
  target: string;
  sourceRefs: string[];
  action: 'analyze' | 'review' | 'discuss' | 'report-draft';
  inputVersion: string;
}

export function validateContext(context: CollaborationContext, policy: CollaborationPolicy) {
  if (!policy.enabled || !policy.actor.trim() || !context.taskId.trim() || !context.teamId.trim() ||
      !context.rootTaskId.trim() || policy.rootTaskId !== context.rootTaskId ||
      policy.teamId !== context.teamId || ![policy.now, context.deadline, policy.deadline]
        .every(t => Number.isSafeInteger(t) && t >= 0) ||
      context.deadline > policy.deadline || context.deadline <= policy.now ||
      context.path.length > 3 || context.path.some(a => !a.trim()) ||
      new Set(context.path).size !== context.path.length) throw Error('UNAVAILABLE');
}

export function validateParticipants(context: CollaborationContext, members: string[],
  refs: string[], policy: CollaborationPolicy) {
  if (!members.length || members.length > 15 || new Set(members).size !== members.length ||
      refs.some(r => !r.trim()) || members.some(m => !m.trim() || context.path.includes(m)
        || policy.permitted(m, refs) !== true)) throw Error('INVALID_PARTICIPANTS');
}

export function planFor(context: CollaborationContext, target: string, sourceRefs: string[],
  action: CollaborationPlan['action'], inputVersion: string): CollaborationPlan {
  return {taskId: context.taskId, rootTaskId: context.rootTaskId, teamId: context.teamId,
    path: [...context.path, target], deadline: context.deadline, action, target,
    sourceRefs: [...new Set(sourceRefs)], inputVersion};
}

type Strategy = 'relay' | 'sequential' | 'parallel' | 'review' | 'discussion' | 'reactive';
export interface DelegationRequest extends CollaborationContext {
  parentTaskId?: string;
  origin: 'tasks' | 'messenger';
  requester: string;
  mode: 'assist' | 'partial' | 'full' | 'monitor';
  strategy: Strategy | 'auto';
  goal: string;
  completion: string;
  reportTo: string;
  weekly?: {target:string; schedule:string; threadId:string};
  recurrence: 'once' | 'daily' | 'weekly' | 'monthly';
  sourceRefs: string[];
  needsReview?: boolean;
  dependencies?: boolean;
  conflicting?: boolean;
}

export interface DelegationPolicy extends CollaborationPolicy {
  confirmed?: boolean;
  /** A server-verifiable rule chosen in advance, independent of Jira status. */
  verifiedCompletion?: (refs: string[]) => boolean;
}
export interface DelegationState extends DelegationRequest {
  strategy: Strategy;
  members: string[];
  status: 'running' | 'paused' | 'partial' | 'failed' | 'review-required' |
    'human-review' | 'accepted' | 'cancelled';
  outputs: {member: string; ref: string}[];
  failed: string[];
  version: number;
  revisions: number;
  changes: {source: string; version: number}[];
}
export type DelegationEvent =
  | {type:'pause' | 'resume' | 'cancel' | 'accept' | 'rework'}
  | {type:'result'; member:string; ref:string}
  | {type:'failed' | 'changes' | 'retry'; member:string}
  | {type:'reassign'; from:string; to:string}
  | {type:'changed'; source:string; version:number};

function active(state: DelegationState) {
  const ready = state.members.filter(member =>
    !state.failed.includes(member) && !state.outputs.some(r => r.member === member));
  if (state.strategy === 'parallel' || state.strategy === 'discussion') return ready;
  return state.failed.length ? [] : ready.slice(0, 1);
}

function issue(state: DelegationState, members: string[], policy: DelegationPolicy) {
  const prior = state.outputs.map(r => r.ref);
  const refs = ['relay','sequential','review'].includes(state.strategy)
    ? [...state.sourceRefs, ...prior] : state.sourceRefs;
  validateParticipants(state, state.members, state.sourceRefs, policy);
  if (members.length) validateParticipants(state, members, refs, policy);
  if (!policy.permitted(state.reportTo, [...state.sourceRefs, ...prior])) throw Error('NO_CHANNEL');
  // Only settled participants extend the route. Pauses and retries never add a hop.
  const route = state.strategy === 'relay'
    ? {...state,path:[...state.path,...state.outputs.map(output=>output.member)]} : state;
  const plans = members.map(member => planFor(route, member, refs,
    state.strategy === 'review' && member === state.members[1] ? 'review'
      : state.strategy === 'discussion' ? 'discuss' : 'analyze',
    JSON.stringify([state.taskId,state.version])));
  return {state, plans};
}

export function delegateTask(task: DelegationRequest, members: string[], policy: DelegationPolicy) {
  validateContext(task, policy);
  const strategy = task.strategy !== 'auto' ? task.strategy :
    task.mode === 'monitor' ? 'reactive' : task.needsReview ? 'review' :
    task.conflicting ? 'discussion' : task.dependencies ? 'sequential' : 'parallel';
  if (task.requester !== policy.actor || !task.goal.trim() || !task.completion.trim() ||
      !task.reportTo.trim() || task.parentTaskId === task.taskId ||
      (task.taskId !== task.rootTaskId && !task.parentTaskId?.trim()) ||
      (task.recurrence !== 'once' && policy.confirmed !== true) ||
      (strategy === 'relay' && (task.mode !== 'full' || members.length < 2 ||
        task.path.length + members.length > 4)) ||
      (strategy === 'review' && members.length !== 2) ||
      (strategy === 'discussion' && members.length < 2)) throw Error('INVALID_DELEGATION');
  const state: DelegationState = {...task, members: [...members], strategy, status:'running',
    version:1, revisions:0, outputs:[], failed:[], changes:[]};
  return issue(state,active(state),policy);
}

/** Worker events must come from the run engine with its original inputVersion verified. */
export function advanceDelegation(previous: DelegationState, event: DelegationEvent,
                                  policy: DelegationPolicy) {
  if (policy.actor !== previous.requester || previous.status === 'cancelled' ||
      previous.status === 'accepted' || previous.teamId !== policy.teamId ||
      previous.rootTaskId !== policy.rootTaskId) throw Error('UNAVAILABLE');
  const state = {...previous,version:previous.version+1};
  if (event.type === 'cancel') {
    state.status = 'cancelled';
    return {state,plans:[]};
  }
  validateContext(state,policy);
  const ready = active(previous);
  const running = previous.status === 'running';
  const pending = previous.status === 'review-required' || previous.status === 'human-review';
  let targets: string[] = [];
  if (event.type === 'pause' && running) state.status = 'paused';
  else if (event.type === 'resume' && previous.status === 'paused') {
    state.status = 'running';
    targets = ready;
  } else if (event.type === 'reassign' && previous.status === 'paused' && ready.includes(event.from)) {
    if (previous.strategy === 'relay' && previous.members[0] === event.from) throw Error('INVALID_TRANSITION');
    state.members = previous.members.map(m => m === event.from ? event.to : m);
    state.status = 'running';
    targets = active(state);
  } else if (event.type === 'accept' && pending) state.status = 'accepted';
  else if (event.type === 'changed' && previous.strategy === 'reactive' && pending &&
           previous.sourceRefs.includes(event.source) && Number.isSafeInteger(event.version) &&
           event.version > (previous.changes.find(c => c.source === event.source)?.version ?? 0)) {
    state.changes = [...previous.changes.filter(c => c.source !== event.source),
      {source:event.source,version:event.version}];
    state.outputs = [];
    state.status = 'running';
    targets = active(state);
  } else if ((event.type === 'rework' && pending) ||
      (event.type === 'changes' && running && previous.strategy === 'review' &&
       previous.members[1] === event.member && ready.includes(event.member))) {
    if (state.revisions >= 2) state.status = 'human-review';
    else {
      state.revisions++;
      state.outputs = [];
      state.status = 'running';
      targets = active(state);
    }
  } else if (event.type === 'retry' && ['partial','failed'].includes(previous.status) &&
             previous.failed.includes(event.member)) {
    state.failed = previous.failed.filter(m => m !== event.member);
    state.status = 'running';
    targets = [event.member];
  } else if ((event.type === 'failed' || event.type === 'result') &&
             running && ready.includes(event.member)) {
    if (event.type === 'failed') state.failed = [...state.failed,event.member];
    else if (event.type === 'result') {
      if (!event.ref.trim() || !policy.permitted(event.member,[event.ref])) throw Error('INVALID_OUTPUT');
      state.outputs = [...state.outputs,{member:event.member,ref:event.ref}];
    }
    const next = active(state);
    targets = next.filter(m => !ready.includes(m));
    if (!next.length) {
      if (state.failed.length) state.status = state.outputs.length ? 'partial' : 'failed';
      else state.status = policy.verifiedCompletion?.(state.outputs.map(o => o.ref)) === true
        ? 'accepted' : 'review-required';
    }
  } else throw Error('INVALID_TRANSITION');
  return issue(state,targets,policy);
}
