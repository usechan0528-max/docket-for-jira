import type {Ledger} from "../domain/runs.js";
import {buildUsageView,type UsageInput} from "../domain/safety-center/usage.js";
import type {UsageEntry} from "../domain/safety-center/types.js";

/** Server-only installation aggregate. Resolve each call against its original area.
 * Reject an incomplete mapping rather than reporting partial totals or guessing ownership. */
export function usageSnapshot(installationId:string,ledger:Ledger,
  config:Pick<UsageInput,"currency"|"prices"|"limits"|"now">,
  lookup:(callId:string)=>UsageEntry["area"]|null,
  canViewInstallationUsage:(installationId:string)=>boolean) {
  const denied=()=>Error("NOT_AVAILABLE");
  if(!installationId.trim() || !canViewInstallationUsage(installationId)) throw denied();
  const jobs=new Map(ledger.jobs.map(j=>[j.callId,j]));
  const entries=ledger.budget.calls.map((call):UsageEntry=>{
    const job=jobs.get(call.id);
    const area=lookup(call.id);
    if (!job || !area || area.installationId!==installationId ||
        !call.scopes.includes("root:"+job.rootTaskId) || call.at>config.now ||
        (call.status==="settled" && call.endedAt===undefined)) throw denied();
    return {area,callId:call.id,rootTaskId:job.rootTaskId,kind:job.kind,
      startedAt:call.at,endedAt:call.endedAt??null,model:call.meter?.model??null,
      inputTokens:call.meter?.inputTokens??null,outputTokens:call.meter?.outputTokens??null,
      status:call.status,reservedCost:call.maxCost,settledCost:call.actualCost??null,confirmedCost:call.confirmedCost??null};
  });
  const view=buildUsageView({...config,entries,byArea:true});
  if (!canViewInstallationUsage(installationId)) throw denied();
  return view;
}
