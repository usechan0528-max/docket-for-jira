import type { RevisionStore, Scope } from "./storage";

export type Ticket = {
  scope:Exclude<Scope,{area:"execution"}>; accountId:string; roomId:string; scopeKey:string;
  retryAt?:number; due:number; epoch:string; id:string;
};
export const index = "messenger:scheduled";
export const queue = (installationId:string) => ({area:"execution",installationId} as const);

// Only a wake-up index. Content and delivery state stay in the guarded room row.
export async function wake(store:RevisionStore,ticket:Ticket) {
  await store.transition<Ticket[],void>(queue(ticket.scope.installationId),index,[],items=>{
    const state = items.filter(item=>item.due > Date.now()-86400000 && item.id!==ticket.id);
    return {state:[...state,ticket],result:undefined};
  });
}
