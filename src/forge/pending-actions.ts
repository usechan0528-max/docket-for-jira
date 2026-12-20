export type PendingAction = {actionId:string;draftVersion:number;payloadHash:string};

// Owner-private references only. No draft content or Jira result is cached here.
export function trackPending(items:PendingAction[], draft:PendingAction, remove=false):PendingAction[] {
  const {actionId,draftVersion,payloadHash}=draft;
  const rest=items.filter(i=>i.actionId!==actionId || i.draftVersion!==draftVersion);
  if(remove) return rest;
  if(rest.some(i=>i.payloadHash===payloadHash)) throw Error("RESULT_UNKNOWN");
  if(rest.length>=20) throw Error("BUDGET_HELD");
  return [...rest,{actionId,draftVersion,payloadHash}];
}
