import { scopeKey } from "../domain/safety-center/controls";
import type { ControlTarget } from "../domain/safety-center/types";
import type { Ledger } from "../domain/runs";
import type { RoomGrant } from "./chat";

// Include only controls enclosing this audience. Resuming a different team must
// not invalidate pending messages or active workflows in this room.
export function channelGeneration(ledger:Ledger|undefined,{scope,room}:RoomGrant,taskId?:string) {
  if (ledger?.safety.stopped) return null;
  const {installationId}=scope;
  const targets:ControlTarget[]=[
    {kind:"installation"},{kind:"team",teamId:room.teamId},
    {kind:"area",area:scope.area==="project" ? {kind:"project",installationId,projectId:scope.projectId}
      : {kind:"personal",installationId,ownerAccountId:scope.ownerId}}
  ];
  if (taskId) targets.push({kind:"task",taskId});
  for (const m of room.members) if (m.kind==="agent") targets.push({kind:"agent",agentId:m.id});
  const controls=targets.map(t=>ledger?.controls?.scopes[scopeKey(t)]);
  if (controls.some(c=>c && c.state!=="active")) return null;
  return JSON.stringify([ledger?.safety.stopEpoch ?? 0,...controls.map(c=>c?.version ?? 0)]);
}
