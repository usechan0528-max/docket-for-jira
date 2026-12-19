import React, { useState } from "react";
import type { TeamDeployment } from "../../src/domain/deployments/types";
import type { LeaderMode, LeaderPermissionPreset } from "../../src/domain/library/types";

export interface LeadershipPatch {
  readonly leaderMode: LeaderMode;
  readonly leaderPreset: LeaderPermissionPreset;
  readonly leaderAgentId?: string;
}

// An AI leader must be named explicitly. Other modes never carry an agent.
export function leadershipPatch(
  leaderMode: LeaderMode,
  leaderPreset: LeaderPermissionPreset,
  leaderAgentId: string
): LeadershipPatch {
  return leaderMode === "ai_leader" ? { leaderMode, leaderPreset, leaderAgentId } : { leaderMode, leaderPreset };
}

export function LeadershipControls({ dep, onSave }: {
  readonly dep: TeamDeployment;
  readonly onSave: (patch: LeadershipPatch) => void | Promise<void>;
}) {
  const aiMembers = dep.members.filter(member => !member.isHuman);
  // Start from the saved leadership so saving without changes is a no-op, not a silent switch.
  const [leaderMode, setLeaderMode] = useState<LeaderMode>(dep.leaderMode);
  const [leaderPreset, setLeaderPreset] = useState<LeaderPermissionPreset>(dep.leaderPreset);
  const [leaderAgentId, setLeaderAgentId] = useState(dep.leaderAgentId ?? aiMembers[0]?.agentId ?? "");
  return (
    <>
      <select aria-label={`Leader mode for ${dep.name}`} value={leaderMode}
        onChange={e => setLeaderMode(e.currentTarget.value as LeaderMode)}>
        <option value="user_leader">User leader</option>
        <option value="ai_leader" disabled={aiMembers.length === 0}>AI leader</option>
        <option value="leaderless">Leaderless</option>
      </select>
      {leaderMode === "ai_leader" && (
        <select aria-label={`AI leader for ${dep.name}`} value={leaderAgentId}
          onChange={e => setLeaderAgentId(e.currentTarget.value)}>
          {aiMembers.map(member => <option key={member.agentId} value={member.agentId}>{member.roleId}</option>)}
        </select>
      )}
      <select aria-label={`Leader preset for ${dep.name}`} value={leaderPreset}
        onChange={e => setLeaderPreset(e.currentTarget.value as LeaderPermissionPreset)}>
        <option value="Coordinator">Coordinator</option>
        <option value="Advisor">Advisor</option>
        <option value="Manager">Manager</option>
        <option value="Director">Director</option>
        <option value="Custom">Custom</option>
      </select>
      <button type="button" disabled={leaderMode === "ai_leader" && !leaderAgentId}
        onClick={() => void onSave(leadershipPatch(leaderMode, leaderPreset, leaderAgentId))}>
        Save leadership
      </button>
    </>
  );
}
