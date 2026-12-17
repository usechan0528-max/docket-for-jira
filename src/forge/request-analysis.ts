import { createHash } from 'node:crypto';
import { analyzeIssue, modelSources, shareableSources,
  type AnalysisResult, type BudgetPort, type Interpreter, type Interpretation,
  type IssueFacts, type RoleDirectory, type RequestPolicy } from '../domain/requests/index.js';
import { advanceRun, initialLedger, type Gate, type Job, type Ledger } from '../domain/runs.js';
import { RevisionStore } from './storage.js';

/** Fresh, server-authorized shared facts and all applicable limits for this invocation. */
export interface RequestGrant extends Omit<Gate,'inputVersion'> {
  actorId:string;
  teamId:string;
  visibilityKey:string;
  accessVersion:number;
  facts:IssueFacts;
  policy:RequestPolicy;
  roles?:RoleDirectory;
}
interface AnalysisTask {
  rootTaskId:string;
  runId:string;
  callId:string;
  deadline:number;
  stopEpoch:number;
  timeoutMs?:number;
  retryOf?:string;
}

const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const unavailable=()=>Error('NOT_AVAILABLE');

function snapshot(grant:RequestGrant, interpreter:Interpreter, task:AnalysisTask) {
  const {actorId,teamId,visibilityKey,accessVersion}=grant;
  const facts=structuredClone(grant.facts);
  const policy=structuredClone(grant.policy);
  const {role,modelVersion}=interpreter;
  if (!grant.authorized || !grant.approvalValid || grant.appEvent ||
      !Number.isSafeInteger(accessVersion) || accessVersion < 0 ||
      !Number.isSafeInteger(grant.now) || grant.now < 0 || !Number.isSafeInteger(task.deadline) ||
      grant.now >= task.deadline ||
      ![actorId,teamId,visibilityKey,facts.installationId,facts.projectId,facts.issueId,
        policy.version,role,modelVersion].every(v=>v.trim())) throw unavailable();
  const sources=modelSources(shareableSources(facts));
  const inputVersion=digest([actorId,teamId,visibilityKey,accessVersion,facts.installationId,
    facts.projectId,facts.issueId,facts.issueKey,facts.complete,policy.version,role,modelVersion,sources]);
  const revision=digest([inputVersion,facts.status,grant.maxCost,grant.limits,grant.safetyLimits]);
  const scope={installationId:facts.installationId,area:'execution' as const};
  const gate:Gate={...grant,inputVersion};
  return {facts,policy,scope,gate,inputVersion,revision,role,modelVersion,teamId,sources};
}

// The B port is synchronous. Probe the no-call path, then expose only an existing
// SQL reservation to the interpreter. Never equate estimated units with billed cost.
const probe: BudgetPort = {
  reserve:()=>({ok:false,reason:'requires_reservation'}),
  settle:()=>{throw unavailable();},release:()=>{throw unavailable();}
};

export class RequestAnalysis {
  private readonly cache=new Map<string,Interpretation>();
  constructor(private readonly store:RevisionStore,
    private readonly loadGrant:()=>Promise<RequestGrant>,
    private readonly model:Interpreter,
    private readonly meteredCost?:(callId:string)=>number|null) {}

  async analyze(input:AnalysisTask):Promise<AnalysisResult> {
    const task={...input};
    const {rootTaskId,runId,callId,deadline,stopEpoch}=task;
    const first=await this.loadGrant();
    const original=snapshot(first,this.model,task);
    const {scope,gate,revision,inputVersion,facts,policy,role,modelVersion,sources,teamId}=original;
    const refresh=async()=>{
      const live=snapshot(await this.loadGrant(),this.model,task);
      if (live.revision!==revision) throw unavailable();
      return live.gate;
    };
    const verify=async()=>{
      const ledger=await this.store.read<Ledger>(scope,'ledger');
      if (ledger?.value.safety.stopped || (ledger?.value.safety.stopEpoch ?? 0)!==stopEpoch)
        throw unavailable();
      return refresh();
    };
    const temporary=new Map<string,Interpretation>();
    const preflight=await analyzeIssue(facts,policy,{interpreter:this.model,budget:probe,
      roles:first.roles,rootTaskId});
    const key=preflight.assessment.fingerprint;
    const cached=this.cache.get(inputVersion);
    if (preflight.assessment.heldReason!=='budget_unavailable' || cached) {
      if (cached) temporary.set(key,cached);
      const result=cached ? await analyzeIssue(facts,policy,{interpreter:this.model,budget:probe,
        roles:first.roles,rootTaskId,cache:temporary}) : preflight;
      await verify();
      return result;
    }

    // Only digests enter the shared ledger. Quotes and model output remain scoped.
    const job:Job={rootTaskId,taskId:rootTaskId,runId,callId,teamId,deadline,stopEpoch,
      agentRunId:digest([runId,role]),skillRunId:digest([runId,inputVersion]),
      target:role,path:[role],kind:'model',action:'interpret-requests',inputVersion,
      sourceRefs:[digest(sources)],retryOf:task.retryOf};
    const before=await refresh();
    try {
      await this.store.transition(scope,'ledger',initialLedger(),state=>{
        const queued=advanceRun(state,{type:'enqueue',job},before);
        return {state:advanceRun(queued,{type:'start',callId},before),result:true};
      });
    } catch (error) {
      if (error instanceof Error && ['UNPRICED','MISSING_SCOPE','BUDGET_EXHAUSTED',
        'LOW_PRIORITY_HELD','INVALID_LIMIT'].includes(error.message)) {
        await verify();
        return preflight;
      }
      throw unavailable();
    }

    let reserved=false,invoked=false,answered=false;
    const budget:BudgetPort={
      reserve:req=>{
        if (reserved || req.rootTaskId!==rootTaskId || req.role!==role)
          return {ok:false,reason:'invalid_reservation'};
        reserved=true;
        return {ok:true,reservationId:callId};
      },
      settle:id=>{if (id!==callId || !invoked) throw unavailable(); answered=true;},
      // A transport failure may already be billable. Keep the reservation.
      release:id=>{if (id!==callId) throw unavailable();}
    };
    const interpreter:Interpreter={role,modelVersion,interpret:request=>{
      if (!reserved || invoked) throw unavailable();
      invoked=true;
      return this.model.interpret(request);
    }};
    let result:AnalysisResult|undefined;
    let commitGate:Gate={...gate,authorized:false};
    try {
      const live=await verify();
      const timeoutMs=Math.min(60000,deadline-live.now,task.timeoutMs??60000);
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs<1) throw unavailable();
      result=await analyzeIssue(facts,policy,{rootTaskId,interpreter,budget,roles:first.roles,
        cache:temporary,timeoutMs});
      commitGate=await refresh();
    } finally {
      let cost:number|null=invoked ? null : 0;
      if (answered) {
        try {
          const measured=this.meteredCost?.(callId);
          if (typeof measured==='number' && Number.isSafeInteger(measured) && measured>=0) cost=measured;
        } catch { cost=null; }
      }
      const valid=answered && result?.assessment.status==='current' && commitGate.authorized;
      const completed=await this.store.transition(scope,'ledger',initialLedger(),state=>{
        const next=advanceRun(state,valid
          ? {type:'finish',callId,cost,result:{
            conclusion:'Request interpretation validated.',uncertainty:'No independent approval implied.',
            nextAction:'Apply project rules.',sourceIds:job.sourceRefs}}
          : {type:'fail',callId,cost,reason:cost===null?'unknown':'permanent'},commitGate);
        return {state:next,result:next.jobs.some(j=>j.callId===callId && j.phase==='completed')};
      });
      if (valid && !completed) throw unavailable();
    }
    await verify();
    const validated=temporary.get(key);
    if (validated && result.assessment.status==='current') {
      if (this.cache.size>=100) this.cache.clear();
      this.cache.set(inputVersion,validated);
    }
    return result;
  }
}
