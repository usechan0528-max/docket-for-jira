import type {ApprovalHandlers} from '../domain/approvals/index.js';
import { createHash } from 'node:crypto';
import { RevisionStore, scopeKey, type Scope } from './storage.js';
import { delegateTask, advanceDelegation, type DelegationState, type DelegationEvent,
  type DelegationPolicy, type DelegationRequest, type CollaborationPlan } from '../domain/delegation.js';
import { createMeeting, advanceMeeting, type MeetingPolicy, type MeetingRequest,
  type Intervention, type MeetingState } from '../domain/meetings.js';
import { initialReports, currentReportDraft, routeReport, type ReportPolicy, type ReportState,
  type ReportEvent } from '../domain/reports.js';

export interface CollaborationGrant extends DelegationPolicy, MeetingPolicy, ReportPolicy {
  scope: Exclude<Scope,{area:'execution'}>;
  taskId: string;
  approvalValid: boolean;
  approvalVersion: number;
  accessVersion: number;
  stopEpoch: number;
  guard?: {resource:string;version:number;executionVersion?:number};
}

type Workflow =
  | {type:'delegate'; value:DelegationState}
  | {type:'meeting'; value:MeetingState}
  | {type:'report'; value:ReportState; status:string};

type Command = {idempotencyKey:string; expectedVersion:number} & (
  | {type:'delegate'; task:DelegationRequest; members:readonly string[]}
  | {type:'delegate-event'; event:DelegationEvent; intentId?:string}
  | {type:'meeting'; meeting:MeetingRequest}
  | {type:'meeting-event'; event:Intervention; intentId?:string}
  | {type:'cancel-report'}
  | {type:'report'; event:ReportEvent|null}
);
interface Intent {id:string; plan:CollaborationPlan; claimed:boolean}
interface RecordState {
  version:number;
  binding:string;
  workflow:Workflow;
  receipts:{key:string; signature:string}[];
  intents:Intent[];
}

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

function identity(grant: CollaborationGrant) {
  const {scope,actor,owner,rootTaskId,teamId,taskId,deadline,now,stopEpoch,approvalVersion,accessVersion}=grant;
  if ((scope.area !== 'personal' && scope.area !== 'project') ||
      (scope.area === 'personal' && actor !== scope.ownerId) ||
      actor !== owner || !actor.trim() || !taskId.trim() || !teamId.trim() || !rootTaskId.trim() ||
      grant.enabled !== true || grant.approvalValid !== true || now >= deadline ||
      ![approvalVersion,accessVersion,stopEpoch,now,deadline].every(n=>Number.isSafeInteger(n) && n>=0))
    throw Error('NOT_AVAILABLE');
  const resource = 'collaboration:'+hash([teamId,taskId]);
  return {resource,binding:hash([scopeKey(scope,resource),actor,rootTaskId,deadline,approvalVersion,
    accessVersion,stopEpoch])};
}

function recheck(record: RecordState, grant: CollaborationGrant) {
  if (identity(grant).binding !== record.binding) throw Error('NOT_AVAILABLE');
  const check = (target:string, refs:string[]) => {
    if (grant.permitted(target,refs) !== true) throw Error('NOT_AVAILABLE');
  };
  const w = record.workflow;
  if (w.type === 'report') {
    for (const item of w.value.pending) check(grant.actor,item.event.sourceRefs);
  } else {
    const refs=[...w.value.sourceRefs];
    if (w.type === 'delegate') refs.push(...w.value.outputs.map(o=>o.ref));
    else {
      for (const o of w.value.opinions) {
        refs.push(o.ref);
        if (o.proposal) refs.push(o.proposal.ref);
      }
      if (refs.some(r=>grant.shareable(r)!==true)) throw Error('NOT_AVAILABLE');
      for (const member of w.value.members) check(member,refs);
    }
    check(grant.actor,refs);
    check(w.value.reportTo,refs);
    if (w.value.deadline <= grant.now) throw Error('EXPIRED');
  }
  for (const {plan} of record.intents) {
    if (plan.deadline <= grant.now) throw Error('EXPIRED');
    check(grant.actor,plan.sourceRefs);
    check(plan.target,plan.sourceRefs);
  }
}

function advance(previous: RecordState|null, command: Command, grant: CollaborationGrant) {
  const current=previous?.workflow;
  const pending=previous?.intents ?? [];
  const worker = (id:string|undefined, member:string) => {
    if (!pending.some(i=>i.id===id && i.claimed && i.plan.target===member)) throw Error('STALE_INTENT');
    return pending.filter(i=>i.id!==id);
  };
  const next = (workflow:Workflow, plans:CollaborationPlan[], retained:Intent[] = []) =>
    ({workflow,plans,retained});

  if (command.type === 'delegate' && !current && command.task.taskId===grant.taskId) {
    const step=delegateTask(command.task,[...command.members],grant);
    return next({type:'delegate',value:step.state},step.plans);
  }
  if (command.type === 'meeting' && !current && command.meeting.taskId===grant.taskId) {
    const step=createMeeting(command.meeting,grant);
    return next({type:'meeting',value:step.state},step.plans);
  }
  if (command.type === 'delegate-event' && current?.type === 'delegate') {
    const ev=command.event;
    const retained=ev.type==='failed' || ev.type==='result' || ev.type==='changes'
      ? worker(command.intentId,ev.member) : [];
    const step=advanceDelegation(current.value,ev,grant);
    return next({type:'delegate',value:step.state},step.plans,retained);
  }
  if (command.type === 'meeting-event' && current?.type === 'meeting') {
    const ev=command.event;
    const retained=ev.type==='opinion' ? worker(command.intentId,ev.member) : [];
    const step=advanceMeeting(current.value,ev,grant);
    return next({type:'meeting',value:step.state},step.plans,retained);
  }
  if (current?.type==='report' && current.status==='cancelled') throw Error('INVALID_TRANSITION');
  if (command.type==='cancel-report' && current?.type==='report')
    return next({type:'report',value:{...current.value,pending:[]},status:'cancelled'},[]);
  if (command.type === 'report' && (!current || current.type==='report') &&
      (command.event ? command.event.taskId===grant.taskId : !!current)) {
    const step=routeReport(current?.value ?? initialReports(),command.event,grant);
    // Workers and settled draft reads both require the original claim. Only
    // unclaimed intents appear in receipts, so retaining a claim cannot requeue it.
    const retained=pending.filter(i=>currentReportDraft(i.plan,step.state));
    const status=step.status==='idle' && retained.length ? 'draft' : step.status;
    return next({type:'report',value:step.state,status},step.plans,retained);
  }
  throw Error('INVALID_TRANSITION');
}

function receipt(record:RecordState) {
  const workflow=record.workflow;
  const task=workflow.type==='delegate'?workflow.value:null;
  const assignment=task?.weekly?{...task.weekly,members:task.members,deadline:task.deadline,
    recurrence:task.recurrence,completion:task.completion}:undefined;
  return {...(assignment?{assignment}:{}),version:record.version,status:workflow.type==='report' ? workflow.status : workflow.value.status,
    pending:record.intents.filter(i=>!i.claimed).map(i=>i.id)};
}

/** Internal adapter. Supply trusted server commands and fresh grants, never raw browser payloads.
 * A claimed plan is not authorization to send: the run engine must recheck safety and budget. */
export class CollaborationService {
  constructor(private readonly store:RevisionStore, private readonly refresh:()=>CollaborationGrant) {}

  async transition(input:Command) {
    const command=structuredClone(input);
    const {idempotencyKey:key,expectedVersion}=command;
    if (!key.trim() || key.length>255 || !Number.isSafeInteger(expectedVersion) || expectedVersion<0)
      throw Error('INVALID_INPUT');
    const initial=this.refresh();
    const {resource,binding}=identity(initial);
    const signature=hash(command);
    const record=await this.store.transition<RecordState|null,RecordState>(initial.scope,resource,null,old=>{
      const grant=this.refresh();
      if (identity(grant).binding!==binding) throw Error('NOT_AVAILABLE');
      if (old) {
        recheck(old,grant);
        const seen=old.receipts.find(r=>r.key===key);
        if (seen) {
          if (seen.signature!==signature) throw Error('IDEMPOTENCY_CONFLICT');
          return {state:old,result:old};
        }
      }
      if ((old?.version ?? 0)!==expectedVersion) throw Error('VERSION_CONFLICT');
      const {workflow,plans,retained}=advance(old,command,grant);
      const version=expectedVersion+1;
      const intents=[...retained,...plans.map((plan,n)=>({
        id:hash([binding,version,n,plan]),plan,claimed:false
      }))];
      const state={version,workflow,intents,binding,receipts:[...(old?.receipts??[]),{key,signature}]};
      recheck(state,grant);
      return {state,result:state};
    },initial.guard);
    recheck(record,this.refresh());
    return receipt(record);
  }

  async claim(id:string) {
    const grant=this.refresh();
    const {resource,binding}=identity(grant);
    const record=await this.store.transition<RecordState|null,RecordState>(grant.scope,resource,null,old=>{
      if (!old || old.binding!==binding) throw Error('NOT_AVAILABLE');
      const current=this.refresh();
      recheck(old,current);
      const item=old.intents.find(i=>i.id===id);
      if (!item || item.claimed) throw Error('STALE_INTENT');
      if (!current.budgetAvailable || (item.plan.action==='report-draft' && !current.allowDraft))
        throw Error('HELD');
      const state={...old,intents:old.intents.map(i=>i===item?{...i,claimed:true}:i)};
      return {state,result:state};
    },grant.guard);
    recheck(record,this.refresh());
    return record.intents.find(i=>i.id===id)!.plan;
  }

  /** A cancelled, superseded or revoked claim must not reach a worker. */
  async claimedPlan(id:string) {
    const grant=this.refresh();
    const {resource,binding}=identity(grant);
    const found=await this.store.read<RecordState>(grant.scope,resource);
    const item=found?.value.intents.find(intent=>intent.id===id && intent.claimed);
    if (!found || !item || found.value.binding!==binding) throw Error('STALE_INTENT');
    const current=this.refresh();
    recheck(found.value,current);
    const {workflow,version}=found.value;
    if (item.plan.action==='report-draft' && !current.allowDraft) throw Error('HELD');
    const parentTaskId=workflow.type==='delegate' ? workflow.value.parentTaskId : undefined;
    return {plan:item.plan,version,type:workflow.type,stopEpoch:current.stopEpoch,parentTaskId};
  }

  /** Only request permission to share the specific proposal. Never approve or publish it here. */
  async requestProposalReview(inbox:Pick<ApprovalHandlers,'create'>,version:number,index:number) {
    const grant=this.refresh();
    const {scope,actor}=grant;
    const {resource,binding}=identity(grant);
    if (scope.area!=='project' || !Number.isSafeInteger(index) || index<0) throw Error('NOT_AVAILABLE');
    const state=(await this.store.read<RecordState>(scope,resource))?.value;
    if (!state || state.binding!==binding || version!==state.version || state.workflow.type!=='meeting')
      throw Error('NOT_AVAILABLE');
    const meeting=state.workflow.value;
    const proposal=meeting.minutes?.pendingApproval[index];
    const current=this.refresh();
    recheck(state,current);
    if (meeting.status!=='closed' || !proposal || proposal.due<=current.now ||
        !current.permitted(proposal.owner,[proposal.ref])) throw Error('NOT_AVAILABLE');
    const key=hash([binding,version,index,proposal,meeting.reportTo]);
    const result=await inbox.create({installationId:scope.installationId,accountId:actor,agentId:proposal.owner},{
      action:'share',target:{projectId:scope.projectId},visibility:'team',risk:'medium',
      reason:'Review the proposed meeting action before sharing it with the team.',
      before:{},after:{proposalDigest:key,due:proposal.due,owner:proposal.owner},
      links:{taskId:meeting.taskId,conversationId:meeting.reportTo},idempotencyKey:key
    });
    recheck(state,this.refresh());
    if (!result.ok) throw Error(result.code);
    return {id:result.value.id,status:result.value.status};
  }

  async snapshot() {
    const grant=this.refresh();
    const found=await this.store.read<RecordState>(grant.scope,identity(grant).resource);
    if (!found) return null;
    recheck(found.value,this.refresh());
    return {...receipt(found.value),workflow:found.value.workflow};
  }
}
