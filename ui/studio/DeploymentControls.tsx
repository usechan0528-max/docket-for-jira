import React, { useState } from "react";
import { effectiveLeader, type TeamDeployment } from "../../src/domain/deployments/types";
import { Confirmation } from "../components/Workspace";
import { failureText } from "./errors";
import type { TrackCBridgeClient } from "./trackCClient";

/** Who leads this running team right now, in words. */
export function leaderSummary(dep: TeamDeployment): string {
  const role = dep.members.find(member => member.agentId === dep.leaderAgentId)?.roleId ?? "member";
  const leads = dep.effectiveLeader ?? effectiveLeader(dep);
  if (leads === "none") return "No leader · conflicts come to you";
  if (leads === "ai") return `AI leader: ${role}`;
  return dep.leaderMode === "ai_leader" && dep.leaderSuspended ? `You lead · AI leader ${role} is paused` : "You lead";
}

/** Pause or resume the AI leader and change which projects a personal team reads. */
export function DeploymentControls({ scope, client, dep, onChanged }: {
  readonly scope: "personal" | "shared";
  readonly client: TrackCBridgeClient;
  readonly dep: TeamDeployment;
  readonly onChanged: (updated: TeamDeployment, message: string) => void;
}) {
  const [projects, setProjects] = useState(dep.connectedProjectIds.join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (dep.status !== "Active") return null;
  const paused = dep.leaderSuspended === true;
  const canPause = dep.leaderMode === "ai_leader" && !!dep.leaderAgentId && !!client.setLeaderSuspended;

  async function run(action: () => Promise<TeamDeployment>, message: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { onChanged(await action(), message); }
    catch (cause) { setError(failureText(cause)); }
    finally { setBusy(false); }
  }

  return (
    <div className="docket-fields" aria-label={`Leadership and projects for ${dep.name}`} aria-busy={busy}>
      <p className="studio-muted">{leaderSummary(dep)}</p>
      {paused && <p className="studio-muted">Approvals requested before the pause must be confirmed again. None are carried over or run.</p>}
      {error && <p role="alert" className="docket-error">{error}</p>}
      {canPause && (paused ? (
        <button type="button" disabled={busy}
          onClick={() => void run(() => client.setLeaderSuspended!(scope, dep.deploymentId, dep.deploymentVersion, false),
            `The AI leader of "${dep.name}" leads again. Earlier approvals still need your confirmation.`)}>
          Resume AI leader
        </button>
      ) : (
        <Confirmation title={`Pause the AI leader of "${dep.name}"?`} trigger="Pause AI leader" confirm="Pause leader"
          onConfirm={() => void run(() => client.setLeaderSuspended!(scope, dep.deploymentId, dep.deploymentVersion, true),
            `You lead "${dep.name}" while its AI leader is paused.`)}>
          You lead the team until you resume it. No other AI member is promoted. Approvals that are waiting stay pending and
          must be confirmed again; none are approved or run for you.
        </Confirmation>
      ))}
      {scope === "personal" && client.setDeploymentProjects && <>
        <label htmlFor={`projects-${dep.deploymentId}`}>Linked projects (numeric IDs, comma-separated)</label>
        <input id={`projects-${dep.deploymentId}`} value={projects} maxLength={400} inputMode="numeric"
          onChange={e => setProjects(e.currentTarget.value)} />
        <button type="button" disabled={busy}
          onClick={() => {
            const ids = [...new Set(projects.split(",").map(part => part.trim()).filter(Boolean))];
            if (ids.some(projectId => !/^[1-9]\d*$/.test(projectId))) return setError("Use numeric project IDs separated by commas.");
            void run(() => client.setDeploymentProjects!(scope, dep.deploymentId, dep.deploymentVersion, ids),
              ids.length ? `"${dep.name}" now reads ${ids.length} project${ids.length === 1 ? "" : "s"}.`
                : `"${dep.name}" is no longer linked to any project.`);
          }}>
          Save project links
        </button>
        <span className="studio-muted">Only projects you can open are accepted. Removing a link stops the team reading that project.</span>
      </>}
    </div>
  );
}
