import type { AiAccess, AiDecision, AiPrincipal, AiTaskView, PersonalTask, TeamInfo } from "./types.js";

/** A team may hold personal task access only if it is an active personal team of the task owner. */
export function isOwnersPersonalTeam(team: TeamInfo | null, task: Pick<PersonalTask, "ownerId" | "installationId">): team is TeamInfo {
  return !!team && team.active === true && team.scope === "personal" &&
    team.ownerId === task.ownerId && team.installationId === task.installationId;
}

/**
 * Decides whether one agent may use one personal task (P13). Leaders get no bypass:
 * the same membership, grant and consent checks apply to every role. Unknown means deny.
 */
export function decideAiAccess(
  task: Pick<PersonalTask, "ownerId" | "installationId" | "status" | "access">,
  principal: AiPrincipal,
  team: TeamInfo | null,
  field?: "notes" | "attachments"
): AiDecision {
  const deny = (reason: Exclude<AiDecision, { allowed: true }>["reason"]): AiDecision => ({ allowed: false, reason });
  if (task.status === "deleted") return deny("task_unavailable");
  const access = task.access;
  if (access.mode === "none") return deny("no_ai_access");
  if (!isOwnersPersonalTeam(team, task) || team.teamId !== principal.teamId) return deny("team_unavailable");
  const member = team.members.find(m => m.agentId === principal.agentId);
  if (!member) return deny("not_a_member");
  if (access.mode === "agents") {
    if (!access.agentIds.includes(principal.agentId)) return deny("agent_not_allowed");
  } else {
    if (!access.teamIds.includes(team.teamId)) return deny("team_not_allowed");
    const grantedAt = access.grantedAt[team.teamId];
    const joinedLater = !grantedAt || Date.parse(member.joinedAt) > Date.parse(grantedAt);
    if (joinedLater && !access.consents.includes(`${team.teamId}/${principal.agentId}`)) return deny("consent_required");
  }
  if (field && !access.fields[field]) return deny("field_protected");
  return { allowed: true, reason: "allowed" };
}

/** Team-level check for derived results that are not tied to one agent. */
export function teamMayUse(task: Pick<PersonalTask, "ownerId" | "installationId" | "status" | "access">, team: TeamInfo | null): boolean {
  if (task.status === "deleted" || !isOwnersPersonalTeam(team, task)) return false;
  const access = task.access;
  if (access.mode === "default_team" || access.mode === "teams") return access.teamIds.includes(team.teamId);
  if (access.mode === "agents") return team.members.some(m => access.agentIds.includes(m.agentId));
  return false;
}

/** Projection for an allowed agent. Notes and attachments only when the owner allowed them. */
export function aiTaskView(task: PersonalTask): AiTaskView {
  const view: AiTaskView = {
    taskId: task.id,
    accessVersion: task.accessVersion,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    startDate: task.startDate,
    dueDate: task.dueDate,
    tags: [...task.tags],
    checklist: task.checklist.map(i => ({ text: i.text, done: i.done })),
    estimateMinutes: task.estimateMinutes,
    recurrence: task.recurrence
  };
  if (task.access.fields.notes) view.notes = task.notes;
  if (task.access.fields.attachments) view.attachments = task.attachments.map(a => ({ id: a.id, name: a.name }));
  return view;
}

/** True when any consumer or field loses access; in-flight work must stop. */
export function isNarrowing(before: AiAccess, after: AiAccess): boolean {
  if (before.mode === "none") return false;
  if (after.mode === "none") return true;
  if ((before.fields.notes && !after.fields.notes) || (before.fields.attachments && !after.fields.attachments)) return true;
  const teamsBefore = before.mode === "agents" ? [] : before.teamIds;
  const teamsAfter = after.mode === "agents" ? [] : after.teamIds;
  const agentsBefore = before.mode === "agents" ? before.agentIds : [];
  const agentsAfter = after.mode === "agents" ? after.agentIds : [];
  return teamsBefore.some(t => !teamsAfter.includes(t)) || agentsBefore.some(a => !agentsAfter.includes(a));
}
