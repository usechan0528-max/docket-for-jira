import { AUTONOMY_LEVELS } from "./policies.js";
import type { RoutableMember, TaskRoutingInput, TaskRoutingResult, TaskTriggerType } from "./types.js";

function isTriggerPermitted(member: RoutableMember, triggerType: TaskTriggerType): boolean {
  const spec = AUTONOMY_LEVELS[member.autonomyLevel];
  return spec.allowedTriggers.includes(triggerType);
}

function isMemberEligible(
  member: RoutableMember,
  task: TaskRoutingInput
): { ok: true } | { ok: false; reason: string } {
  if (member.deploymentId !== task.teamDeploymentId || member.teamScopeKey !== task.teamScopeKey) {
    return { ok: false, reason: "CROSS_TEAM_DELEGATION_FORBIDDEN" };
  }
  if (member.lifecycleStatus !== "Active") {
    return { ok: false, reason: `Member lifecycle status is '${member.lifecycleStatus}'.` };
  }
  if (member.runtimeStatus === "Error") {
    return { ok: false, reason: "Member runtime status is 'Error'." };
  }
  if (!isTriggerPermitted(member, task.triggerType)) {
    return {
      ok: false,
      reason: `Autonomy level '${member.autonomyLevel}' does not allow '${task.triggerType}'.`
    };
  }
  return { ok: true };
}

/**
 * Routes a task within a single deployed team (P04, P07):
 * Priority: explicit nominee -> user routing rules -> AI leader -> eligible role -> ask user.
 * Strictly blocks cross-team auto-delegation and unauthorized backup substitution.
 */
export function routeTask(
  task: TaskRoutingInput,
  members: readonly RoutableMember[]
): TaskRoutingResult {
  const sameTeamMembers = members.filter(
    (m) => m.deploymentId === task.teamDeploymentId && m.teamScopeKey === task.teamScopeKey
  );
  const eligibleSameTeam = sameTeamMembers.filter((m) => isMemberEligible(m, task).ok);

  // 1. Explicit nominee
  if (task.explicitNomineeId) {
    const nominee = members.find((m) => m.agentId === task.explicitNomineeId);
    if (!nominee) {
      return {
        outcome: "ineligible_nominee",
        code: "NOMINEE_NOT_FOUND",
        reason: `Nominee '${task.explicitNomineeId}' was not found.`,
        alternativeCandidateIds: eligibleSameTeam.map((m) => m.agentId)
      };
    }

    if (nominee.deploymentId !== task.teamDeploymentId || nominee.teamScopeKey !== task.teamScopeKey) {
      return {
        outcome: "rejected",
        code: "CROSS_TEAM_DELEGATION_FORBIDDEN",
        reason: "Automatic delegation across personal/shared or separate team boundaries is forbidden."
      };
    }

    const check = isMemberEligible(nominee, task);
    if (check.ok) {
      return {
        outcome: "assigned",
        assigneeId: nominee.agentId,
        matchedBy: "explicit_nominee",
        usedBackup: false,
        inheritedApprovalAuthority: false
      };
    }

    // Only pre-authorized backup within the same team may auto-substitute
    if (task.allowPreAuthorizedBackup === true && nominee.authorizedBackupAgentId) {
      const backup = sameTeamMembers.find((m) => m.agentId === nominee.authorizedBackupAgentId);
      if (backup && isMemberEligible(backup, task).ok) {
        return {
          outcome: "assigned",
          assigneeId: backup.agentId,
          matchedBy: "pre_authorized_backup",
          usedBackup: true,
          inheritedApprovalAuthority: false
        };
      }
    }

    const alternatives = eligibleSameTeam
      .filter((m) => m.roleId === nominee.roleId || m.agentId !== nominee.agentId)
      .map((m) => m.agentId);
    return {
      outcome: "ineligible_nominee",
      code: "NOMINEE_INELIGIBLE",
      reason: check.reason,
      alternativeCandidateIds: alternatives
    };
  }

  // 2. User-defined routing rules
  if (task.routingRules && task.routingRules.length > 0) {
    for (const rule of task.routingRules) {
      const tagMatch = !rule.matchTag || (task.tags ?? []).includes(rule.matchTag);
      const groupMatch = !rule.matchGroup || task.requiredGroup === rule.matchGroup;
      const roleMatch = !rule.matchRoleId || task.requiredRoleId === rule.matchRoleId;
      if (tagMatch && groupMatch && roleMatch) {
        const target = sameTeamMembers.find((m) => m.agentId === rule.targetAgentId);
        if (target && isMemberEligible(target, task).ok) {
          return {
            outcome: "assigned",
            assigneeId: target.agentId,
            matchedBy: "user_routing_rule",
            usedBackup: false,
            inheritedApprovalAuthority: false
          };
        }
      }
    }
  }

  // 3. AI leader (when team has an active AI leader)
  if (task.leaderMode === "ai_leader" && task.leaderAgentId) {
    const leader = sameTeamMembers.find((m) => m.agentId === task.leaderAgentId);
    if (leader && isMemberEligible(leader, task).ok) {
      return {
        outcome: "assigned",
        assigneeId: leader.agentId,
        matchedBy: "leader",
        usedBackup: false,
        inheritedApprovalAuthority: false
      };
    }
  }

  // 4. Eligible role or group member (advisors/reviewers excluded from primary execution unless explicitly matched by role)
  if (task.requiredRoleId || task.requiredGroup) {
    const matched = eligibleSameTeam.find((m) => {
      const roleOk = !task.requiredRoleId || m.roleId === task.requiredRoleId;
      const groupOk = !task.requiredGroup || m.groups.includes(task.requiredGroup);
      return roleOk && groupOk;
    });
    if (matched) {
      return {
        outcome: "assigned",
        assigneeId: matched.agentId,
        matchedBy: "eligible_role",
        usedBackup: false,
        inheritedApprovalAuthority: false
      };
    }
  }

  // 5. Fallback: ask user
  return {
    outcome: "ask_user",
    reason: "No explicit nominee, routing rule, active AI leader, or matching role could be resolved.",
    alternativeCandidateIds: eligibleSameTeam.map((m) => m.agentId)
  };
}
