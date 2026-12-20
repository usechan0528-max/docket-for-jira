import { z } from "zod";
import { MAX_AI_MEMBERS_PER_TEAM, ROLES_BY_ID } from "../domain/library/catalog";
import type { RoleId, StoredDefinition, TeamDefinition, TeamDefinitionMember, TeamPlan } from "../domain/library/types";
import { agentSkills } from "./studio-base-skills";

const id=z.string().trim().min(1).max(255);
export const teamPlan=z.strictObject({
  parents:z.array(z.union([z.number().int().nonnegative(),z.literal("none"),z.null()])).max(MAX_AI_MEMBERS_PER_TEAM).optional(),
  leader:z.union([z.literal("me"),z.literal("none"),z.number().int().nonnegative()]),
  slots:z.array(z.union([
    z.strictObject({agentId:id}),
    z.strictObject({memberId:id.optional(),roleId:z.custom<RoleId>(v=>ROLES_BY_ID.has(v as RoleId)),
      instructions:z.string().trim().max(2000).optional(),name:id.max(80),goal:z.string().trim().max(1000),skills:agentSkills})
  ])).min(1).max(MAX_AI_MEMBERS_PER_TEAM)
}).refine(plan=>typeof plan.leader!=="number" || plan.leader<plan.slots.length)
  .refine(({parents,slots,leader})=>!parents || (parents.length===slots.length && parents.every((parent,i)=>
    parent===null || (leader!==i && (parent==="none" || (parent<slots.length && parent!==i))))));

export function buildRoster(input:TeamPlan,items:readonly StoredDefinition[],teamId:string,current?:TeamDefinition) {
  const {slots,leader,parents}=teamPlan.parse(input);
  const members=slots.map((slot,i):TeamDefinitionMember=>{
    if ("agentId" in slot) {
      const agent=items.find(d=>d.definitionId===slot.agentId);
      if(agent?.kind!=="agent" || agent.publishedVersion===null) throw Error("INVALID_INPUT");
      const old=current?.members.find(m=>m.agentId===agent.definitionId);
      return old ?? {agentId:agent.definitionId,roleId:agent.roleId,isHuman:false,groups:[],teamRole:"member",requiresConsent:agent.roleId==="Work Coach"};
    }
    const old=current?.members.find(m=>m.agentId===slot.memberId);
    if(slot.memberId && !old?.profile && !old?.agentId.startsWith("tpl-")) throw Error("INVALID_INPUT");
    const same=old?.roleId===slot.roleId;
    return {agentId:same ? old.agentId : "slot-"+teamId+"-"+((current?.version ?? 0)+1)+"-"+i,
      roleId:slot.roleId,profile:{...(slot.instructions?{instructions:slot.instructions}:{}),name:slot.name,goal:slot.goal,skills:slot.skills},
      isHuman:false,groups:old?.groups ?? [],teamRole:"member",requiresConsent:slot.roleId==="Work Coach"};
  });
  const leaderMode:TeamDefinition["leaderMode"]=leader==="me"?"user_leader":leader==="none"?"leaderless":"ai_leader";
  const linked=members.map(({reportsTo:_previous,...member},i)=>{
    const parent=parents?.[i];
    if(parent==null || parent===leader)return member;
    return {...member,reportsTo:parent==="none"?null:members[parent]!.agentId};
  });
  return {members:linked,leaderMode,leaderAgentId:typeof leader==="number"?members[leader]!.agentId:null};
}
