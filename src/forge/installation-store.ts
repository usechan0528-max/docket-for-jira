import { initialLedger, type Ledger } from "../domain/runs";
import { initialControlState, scopeKey } from "../domain/safety-center/controls";
import type { ControlState } from "../domain/safety-center/types";
import { RevisionStore, type Database, type Scope } from "./storage";

type Unified = Ledger & { unifiedExecution?: true };

function importControls(installationId:string, state:Ledger, skills:Ledger|null, old:ControlState|null) {
  const controls=structuredClone(state.controls ?? initialControlState(installationId));
  const rank={active:0, paused:1, terminated:2};
  if (old) {
    if (old.installationId!==installationId) throw Error("INVALID_SCOPE");
    for (const [key,item] of Object.entries(old.scopes)) {
      if (key!==scopeKey(item.target)) throw Error("INVALID_RECORD");
      const active=controls.scopes[key];
      if (!active) controls.scopes[key]=item;
      else {
        const stoppedAt=Math.max(active.stoppedAt ?? -1,item.stoppedAt ?? -1);
        controls.scopes[key]={...(rank[active.state]>=rank[item.state]?active:item),
          stoppedAt:stoppedAt<0?null:stoppedAt,version:Math.max(active.version,item.version)+1};
      }
    }
    controls.revision=Math.max(controls.revision,old.revision)+1;
    controls.stopEpoch=Math.max(controls.stopEpoch,old.stopEpoch)+1;
  }
  const target={kind:"installation"} as const;
  const key=scopeKey(target);
  const prior=controls.scopes[key];
  if ((state.safety.stopped || skills?.safety.stopped) && (!prior || prior.state==="active")) {
    const now=Date.now();
    controls.scopes[key]={target,state:"paused",version:(prior?.version ?? 0)+1,stoppedAt:now,
      changedAt:now,changedBy:"execution-migration"};
    controls.revision++;
    controls.stopEpoch++;
  }
  return controls;
}

/** Migrate lazily on the first ledger read, including reads made by CAS transitions.
 * Legacy writers must be retired before deployment. Leave old rows untouched for
 * reconciliation. Never silently collapse overlapping call IDs or root budgets. */
export class InstallationStore extends RevisionStore {
  private readonly raw:RevisionStore;
  constructor(db:Database) {
    super(db);
    this.raw=new RevisionStore(db);
  }

  override async read<T>(scope:Scope, resource:string) {
    const row=await super.read<T>(scope,resource);
    if (scope.area!=="execution" || resource!=="ledger" || (row?.value as Unified)?.unifiedExecution) return row;
    const old=(await this.raw.read<ControlState>(scope,"safety-controls"))?.value ?? null;
    const skills=(await this.raw.read<Ledger>(scope,"studio:skills:run-ledger:v1"))?.value ?? null;
    await this.raw.transition<Unified,void>(scope,resource,initialLedger(),state=>{
      if (state.unifiedExecution) return {state,result:undefined};
      const controls=importControls(scope.installationId,state,skills,old);
      const next:Unified={...state,unifiedExecution:true,controls};
      if (skills) {
        const ids=new Set([...state.jobs.map(j=>j.callId),...state.budget.calls.map(c=>c.id),...state.safety.calls.map(c=>c.id)]);
        const roots=new Set(state.jobs.map(j=>j.rootTaskId));
        if (skills.jobs.some(j=>ids.has(j.callId)||roots.has(j.rootTaskId)) ||
            skills.budget.calls.some(c=>ids.has(c.id)) || skills.safety.calls.some(c=>ids.has(c.id)))
          throw Error("LEDGER_RECONCILIATION_REQUIRED");
        next.budget={calls:[...state.budget.calls,...skills.budget.calls]};
        next.jobs=[...state.jobs,...skills.jobs];
        next.admissions=[...(state.admissions ?? []),...(skills.admissions ?? [])];
      }
      if (old || skills || state.safety.stopped) {
        // Neither queue may resume work accepted under the other control plane.
        const installation=controls.scopes[scopeKey({kind:"installation"})];
        next.safety={calls:[...state.safety.calls,...(skills?.safety.calls ?? [])],
          stopped:!!installation && installation.state!=="active",
          stopEpoch:Math.max(state.safety.stopEpoch,skills?.safety.stopEpoch ?? 0)+1};
      }
      return {state:next,result:undefined};
    });
    return super.read<T>(scope,resource);
  }
}
