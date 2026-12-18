import type { RoomGrant, Stored } from "./chat";
import type { RevisionStore, Scope } from "./storage";

export type Ticket = {
  scope:Exclude<Scope,{area:"execution"}>; accountId:string; roomId:string; scopeKey:string;
  retryAt?:number; due:number; epoch:string; id:string;
};
export const index = "messenger:scheduled";
export const queue = (installationId:string) => ({area:"execution",installationId} as const);

// Only a wake-up index. Content and delivery state stay in the guarded room row.
const unchanged = Symbol("unchanged");
async function insertMissing(store:RevisionStore,installationId:string,tickets:Ticket[],now:number) {
  if (!tickets.length) return;
  try {
    await store.transition<Ticket[],void>(queue(installationId),index,[],items=>{
      const state=items.filter(item=>item.due>now-86400000);
      const seen=new Set(state.map(t=>t.id));
      const additions=tickets.filter(t=>!seen.has(t.id));
      if (!additions.length) throw unchanged;
      return {state:[...state,...additions],result:undefined};
    });
  } catch (error) {
    if (error!==unchanged) throw error;
  }
}

export async function wake(store:RevisionStore,ticket:Ticket) {
  // A lost acknowledgement is safe to retry because an existing ticket retains its backoff.
  const insert=()=>insertMissing(store,ticket.scope.installationId,[ticket],Date.now());
  await insert().catch(insert);
}

// A room commit and the wake-up index are separate CAS operations. Recover only the
// original sender's upcoming schedules, bound to the original audience and stop epoch.
export async function repairUpcoming(store:RevisionStore,grant:RoomGrant,accountId:string,state:Stored,now:number) {
  const {scope,scopeKey,room:{id:roomId}}=grant;
  const tickets:Ticket[]=[];
  for (const m of state.messages) {
    const binding=state.schedules?.[m.id];
    if (m.sender!==accountId || !m.sendAt || m.sendAt<=now || binding?.scopeKey!==scopeKey) continue;
    tickets.push({scope,scopeKey,roomId,accountId,id:roomId+":"+m.id,due:m.sendAt,epoch:binding.epoch});
  }
  await insertMissing(store,scope.installationId,tickets,now);
}
