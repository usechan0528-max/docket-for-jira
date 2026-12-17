import { planFor, validateContext, validateParticipants,
  type CollaborationContext, type CollaborationPolicy } from './delegation.js';

export const meetingTypes = ['general','brainstorming','decision','project-review','release-review',
  'sprint-planning','retrospective','problem-solving','custom'] as const;

export interface MeetingRequest extends CollaborationContext {
  agenda: string;
  type: typeof meetingTypes[number];
  members: string[];
  facilitator: string;
  sourceRefs: string[];
  reportTo: string;
  mode?: 'independent' | 'structured' | 'moderated';
  automatic: boolean;
}
export interface MeetingPolicy extends CollaborationPolicy {
  /** Reject private messages, unverified sources and unsupported reference types. */
  shareable: (ref: string) => boolean;
}
interface Proposal {owner: string; due: number; ref: string}
interface Opinion {
  member: string;
  ref: string;
  stance: 'agree' | 'dissent' | 'open';
  proposal?: Proposal;
}
export interface MeetingState extends MeetingRequest {
  status: 'running' | 'paused' | 'closed';
  round: 1 | 2;
  version: number;
  opinions: (Opinion & {round: 1 | 2})[];
  minutes?: {
    agreement: string[];
    dissent: string[];
    open: string[];
    evidence: string[];
    pendingApproval: Proposal[];
  };
}
export type Intervention =
  | {type:'pause'|'resume'}
  | {type:'opinion'} & Opinion
  | {type:'agenda';agenda:string}
  | {type:'question'|'counterargument'|'add-source';ref:string}
  | {type:'add-member';member:string};

function authorize(state: MeetingState, policy: MeetingPolicy) {
  validateContext(state,policy);
  if (!meetingTypes.includes(state.type) || !state.agenda.trim() || !state.reportTo.trim() ||
      policy.actor !== state.facilitator || (state.automatic && state.members.length > 3))
    throw Error('INVALID_MEETING');
  const refs = [...state.sourceRefs,...state.opinions.flatMap(o =>
    o.proposal ? [o.ref,o.proposal.ref] : [o.ref])];
  if (!refs.every(ref => policy.shareable(ref) === true) ||
      !policy.permitted(state.reportTo,refs) ||
      !policy.permitted(state.facilitator,refs)) throw Error('UNAVAILABLE');
  validateParticipants(state,state.members,refs,policy);
}

function speakers(state: MeetingState) {
  const remaining = state.members.filter(member =>
    !state.opinions.some(o => o.round === state.round && o.member === member));
  return state.mode === 'moderated' ? remaining.slice(0,1) : remaining;
}

function dispatch(state: MeetingState, targets: string[]) {
  const plans = targets.map(member => {
    const prior = state.round === 2
      ? state.opinions.filter(o => o.round === 1 && o.member !== member).map(o => o.ref)
      : [];
    return planFor(state,member,[...state.sourceRefs,...prior],'discuss',
      JSON.stringify([state.taskId,state.version,state.round]));
  });
  return {state,plans};
}

export function createMeeting(request: MeetingRequest, policy: MeetingPolicy) {
  const state: MeetingState = {...request,mode:request.mode ?? 'structured',
    round:1,version:1,status:'running',opinions:[]};
  authorize(state,policy);
  return dispatch(state,speakers(state));
}

/** Only the authenticated facilitator or its server-side run may submit interventions. */
export function advanceMeeting(previous: MeetingState, event: Intervention, policy: MeetingPolicy) {
  if (previous.status === 'closed') throw Error('CLOSED');
  authorize(previous,policy);
  const state: MeetingState = {...previous,version:previous.version+1};
  const running = state.status === 'running';
  if (event.type === 'pause' && running) {
    state.status = 'paused';
    return dispatch(state,[]);
  }
  if (event.type === 'resume' && !running) {
    state.status = 'running';
    return dispatch(state,speakers(state));
  }
  if (event.type === 'opinion') {
    const before = speakers(previous);
    const {member,ref,stance,proposal} = event;
    if (!running || !before.includes(member) || !['agree','dissent','open'].includes(stance))
      throw Error('INVALID_OPINION');
    const opinion: Opinion = {member,ref,stance};
    if (proposal) {
      if (!state.members.includes(proposal.owner) || !Number.isSafeInteger(proposal.due) ||
          proposal.due <= policy.now) throw Error('INVALID_PROPOSAL');
      opinion.proposal = {owner:proposal.owner,due:proposal.due,ref:proposal.ref};
    }
    state.opinions = [...previous.opinions,{...opinion,round:state.round}];
    authorize(state,policy);
    const remaining = speakers(state);
    if (remaining.length) return dispatch(state,remaining.filter(m => !before.includes(m)));
    if (state.mode === 'structured' && state.round === 1) {
      state.round = 2;
      return dispatch(state,speakers(state));
    }
    const group = (stance: Opinion['stance']) =>
      state.opinions.filter(o => o.stance === stance).map(o => o.ref);
    state.status = 'closed';
    state.minutes = {agreement:group('agree'), dissent:group('dissent'), open:group('open'),
      evidence:[...state.sourceRefs],
      pendingApproval:state.opinions.flatMap(o => o.proposal ? [o.proposal] : [])};
    return dispatch(state,[]);
  }

  if (event.type === 'agenda') state.agenda = event.agenda;
  else if (event.type === 'add-member') {
    if (state.round !== 1) throw Error('ROUND_LOCKED');
    state.members = [...state.members,event.member];
  } else if ('ref' in event && !state.sourceRefs.includes(event.ref)) {
    state.sourceRefs = [...state.sourceRefs,event.ref];
  } else throw Error('INVALID_TRANSITION');
  // Replan only the open round. The root deadline and ledger are unchanged.
  state.opinions = state.opinions.filter(o => o.round < state.round);
  authorize(state,policy);
  return dispatch(state,running ? speakers(state) : []);
}
