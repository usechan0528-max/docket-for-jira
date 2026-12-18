import { index, queue, type Ticket } from "./schedule-index";
import type { RevisionStore } from "./storage";
import { channelSnapshot } from "./channels";

type Subject = {installationId:string;accountId:string;projectId:string};
export async function dispatchDue(store:RevisionStore,installationId:string,
  access:(subject:Subject)=>Promise<boolean>,
  accountAccess:(subject:Omit<Subject,"projectId">)=>Promise<boolean>=async()=>false) {
  const scope=queue(installationId);
  const items=(await store.read<Ticket[]>(scope,index))?.value ?? [];
  const done=new Set<string>();
  const retry=new Set<string>();
  let count=0;
  const now=Date.now();
  for (const ticket of items.filter(t=>(t.retryAt ?? t.due)<=now).sort((a,b)=>(a.retryAt ?? a.due)-(b.retryAt ?? b.due)).slice(0,10)) {
    if (ticket.scope.installationId!==installationId || ticket.due<=now-86400000) {
      done.add(ticket.id);
      continue;
    }
    retry.add(ticket.id);
    const {accountId,roomId,scopeKey,epoch}=ticket;
    try {
      const result=await channelSnapshot(store,ticket.scope,{installationId,accountId},
        async()=>ticket.scope.area==="project" || accountAccess({installationId,accountId}),{roomId,scopeKey,epoch,access});
      if (result) {
        count+=result.delivered;
        done.add(ticket.id);
      }
    } catch { /* Leave uncertain deliveries pending for a fresh permission check. */ }
  }
  if (done.size || retry.size) await store.transition<Ticket[],void>(scope,index,[],items=>({
    state:items.filter(t=>!done.has(t.id)).map(t=>retry.has(t.id)?{...t,retryAt:now+300000}:t),result:undefined
  }));
  return count;
}
