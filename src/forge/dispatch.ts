import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Job, Ledger } from "../domain/runs.js";
import { CollaborationService, type CollaborationGrant } from "./collaboration.js";
import { RevisionStore, scopeKey } from "./storage.js";
import { RunService, type Authority } from "./worker.js";

type Claim = Awaited<ReturnType<CollaborationService["claimedPlan"]>>;
const digest = (...items: unknown[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

function buildJob(intentId: string, claim: Claim): Job {
  const {plan, stopEpoch, parentTaskId} = claim;
  const {rootTaskId, taskId, teamId, path, target, action, sourceRefs, deadline} = plan;
  const runId = digest(teamId, rootTaskId, taskId);
  const job: Job = {
    callId: intentId, rootTaskId, taskId, teamId, path, target, action, sourceRefs, deadline,
    stopEpoch, kind: "model", runId, agentRunId: digest(runId, target),
    skillRunId: digest(runId, action, intentId), inputVersion: digest(taskId, plan.inputVersion)
  };
  if (taskId !== rootTaskId) job.parentTaskId = parentTaskId ?? rootTaskId;
  return job;
}

/** Internal handoff only. The authority must resolve read-only model work from the
 * trusted job and current permissions; neither a client nor a model may supply it.
 * Claim and queue are separate CAS operations. A lost reply requires reconciliation
 * using the original intent id, never a new claim or an automatic replacement. */
export class CollaborationDispatcher {
  readonly collaboration: CollaborationService;
  private readonly runs: RunService;
  private readonly installationId: string;

  constructor(private readonly store: RevisionStore, refresh: () => CollaborationGrant,
              publish: (callId:string) => Promise<void>, authority: Authority) {
    this.installationId = refresh().scope.installationId;
    const bound = () => {
      const current = refresh();
      if (current.scope.installationId !== this.installationId) throw Error("NOT_AVAILABLE");
      return current;
    };
    this.collaboration = new CollaborationService(store, bound);
    this.runs = new RunService(store, this.installationId, publish, async job => {
      const claim = await this.collaboration.claimedPlan(job.callId).catch(()=>null);
      if (!claim || !isDeepStrictEqual(buildJob(job.callId, claim), job)) return null;
      const grant = {...bound()};
      const scope = scopeKey(grant.scope, grant.taskId);
      const permission = await authority(structuredClone(job));
      if (!permission?.approvalValid || !permission.authorized ||
          permission.inputVersion !== job.inputVersion || !permission.current()) return null;
      if (!await this.collaboration.claimedPlan(job.callId).catch(()=>null)) return null;
      const current = () => {
        const fresh = bound();
        return fresh.enabled && fresh.approvalValid && fresh.accessVersion === grant.accessVersion &&
          fresh.actor === grant.actor && scopeKey(fresh.scope, fresh.taskId) === scope &&
          fresh.approvalVersion === grant.approvalVersion && fresh.stopEpoch === job.stopEpoch &&
          fresh.teamId === job.teamId && fresh.rootTaskId === job.rootTaskId && fresh.taskId === job.taskId &&
          fresh.now < job.deadline && fresh.permitted(job.target,job.sourceRefs) &&
          fresh.permitted(fresh.actor,job.sourceRefs) && permission.current();
      };
      if (permission.userId!==undefined && permission.userId!==grant.actor) return null;
      // Legacy unscoped jobs retain their original identity. A scoped limit must
      // always use the current room actor, never a member supplied by the plan.
      const userId=permission.safetyLimits?.perUser===undefined ? permission.userId : grant.actor;
      const {installationId}=grant.scope;
      const area=grant.scope.area==="personal"
        ? {kind:"personal" as const,installationId,ownerAccountId:grant.scope.ownerId}
        : {kind:"project" as const,installationId,projectId:grant.scope.projectId};
      if(permission.area && !isDeepStrictEqual(permission.area,area)) return null;
      const ledger=(await store.read<Ledger>({area:"execution",installationId},"ledger"))?.value;
      const root=ledger?.jobs.find(j=>j.rootTaskId===job.rootTaskId);
      const legacy=root && !ledger?.admissions?.find(a=>a.callId===root.callId)?.area;
      // Never infer a new owner for legacy work. Scoped controls require a new root.
      if(legacy && (permission.area || ledger?.controls || Object.keys(ledger?.localLimits??{}).length)) return null;
      return {...permission,area:legacy?undefined:area,userId,current,execute:async(signal,record)=>{
        // The task may have been paused or reassigned while its budget was being reserved.
        await this.collaboration.claimedPlan(job.callId);
        if (!current()) throw Error("NOT_AVAILABLE");
        return permission.execute(signal,record);
      }};
    },()=>bound().now);
  }

  async enqueue(intentId: string) {
    await this.collaboration.claim(intentId);
    const claim = await this.collaboration.claimedPlan(intentId);
    await this.runs.enqueue(buildJob(intentId,claim));
    return {status:"queued" as const,callId:intentId};
  }

  async consume(intentId: string) {
    // Never park a job belonging to another workflow when given an unrelated queue id.
    if (!await this.collaboration.claimedPlan(intentId).catch(()=>null)) return;
    try {
      await this.runs.consume(intentId);
    } catch (error) {
      if (error instanceof Error && ["BUDGET_EXHAUSTED", "LOW_PRIORITY_HELD"].includes(error.message)) {
        // A transport retry cannot authorize extra spend. Resume through the checked control path.
        await this.runs.control(intentId, "waiting-input");
      }
      throw error;
    }
  }

  async collect(intentId: string) {
    const item = await this.runs.read(intentId);
    if (!item || (item.phase !== "completed" && item.phase !== "failed")) throw Error("NOT_READY");
    const record = await this.store.read<Ledger>(
      {installationId:this.installationId,area:"execution"},"ledger");
    if (!record || record.value.safety.stopped || record.value.safety.stopEpoch !== item.job.stopEpoch)
      throw Error("STOPPED");
    const bill = record.value.budget.calls.find(c=>c.id===intentId);
    if (bill?.status !== "settled") throw Error("UNSETTLED");

    const claim = await this.collaboration.claimedPlan(intentId);
    const member = claim.plan.target;
    const ref = "run:"+intentId;
    const callback = {intentId,expectedVersion:claim.version,idempotencyKey:"collect:"+intentId};
    const success = item.phase === "completed" && !!item.result;
    if (claim.type === "delegate") {
      return this.collaboration.transition({...callback,type:"delegate-event",
        event:success ? {type:"result",member,ref} : {type:"failed",member}});
    }
    if (!success) throw Error("REVIEW_REQUIRED");
    if (claim.type === "meeting") {
      // A model summary is not a vote or a human decision.
      return this.collaboration.transition({...callback,type:"meeting-event",
        event:{type:"opinion",member,ref,stance:"open"}});
    }
    // Reference only; no external delivery, control changes or publication API.
    return {status:"draft" as const,ref};
  }
}
