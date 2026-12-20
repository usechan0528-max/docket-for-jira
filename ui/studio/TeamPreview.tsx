import React from "react";
import type {TeamTemplateSpec,TeamDefinition} from "../../src/domain/library/types";

export const teamGoals: Record<string,string> = {
  "TEAM-07":"Check a release",
  "TEAM-02":"Keep a project on track",
  "TEAM-03":"Plan a development sprint",
  "TEAM-01":"Organize my day",
  "TEAM-09":"Run a sprint review"
};

const duties:Record<string,string>={
  "PM":"Coordinates owners and next steps",
  "QA Engineer":"Checks tests and acceptance criteria",
  "Tech Lead":"Reviews technical impact",
  "Risk Analyst":"Flags risks and blockers",
  "Release Manager":"Checks readiness and approvals",
  "Follow-up Manager":"Tracks unanswered requests",
  "Schedule Manager":"Tracks deadlines and conflicts",
  "Scrum Master":"Coordinates sprint work",
  "Reporter":"Summarizes progress",
  "Personal Assistant":"Organizes your priorities",
  "Work Coach":"Suggests improvements with consent"
};

export function TeamPreview({team,memberName}:{team:TeamTemplateSpec|TeamDefinition;memberName?:(id:string)=>string|undefined}) {
  const saved="definitionId" in team;
  const members=team.members.map((m,i)=>({
    name:("profile" in m && m.profile?.name) || ("agentId" in m && memberName?.(m.agentId)) || m.roleId,
    duty:duties[m.roleId] ?? m.roleId,
    leads:team.leaderMode==="ai_leader" && (saved ? "agentId" in m && m.agentId===team.leaderAgentId : m.roleId===team.leaderRoleId),
    id:"agentId" in m?m.agentId:String(i),
    parent:"reportsTo" in m?m.reportsTo:undefined,
    key:i
  }));
  const lead=members.find(m=>m.leads);
  function children(parent:string|null|undefined):React.ReactNode {
    const rows=members.filter(m=>m!==lead && m.parent===parent);
    if(!rows.length)return null;
    return <ul className={parent===null || (parent===undefined && team.leaderMode==="leaderless")?"independent":"reports-up"}>
      {rows.map(m=><li key={m.key}><strong>{m.name}</strong><small>{m.duty}</small>{children(m.id)}</li>)}
    </ul>;
  }
  return <aside className="team-chart" aria-label={saved?"Team structure":"Team preview"} aria-live="polite">
    <h4>{saved?"Team structure":"Team preview"} · {members.length} {members.length===1?"member":"members"}</h4>
    <div className="chart-lead">
      <strong>{lead?.name ?? (team.leaderMode==="user_leader"?"You":"No assigned leader")}</strong>
      <small>{lead ? "Team lead · "+lead.duty : team.leaderMode==="user_leader"?"You direct the team":"No default reporting line"}</small>
    </div>
    {children(undefined)}
    {lead && children(lead.id)}
    {members.some(m=>m.parent===null) && <><small>Not reporting</small>{children(null)}</>}
  </aside>;
}
