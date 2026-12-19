import React, { useState } from "react";
import type { StoredDefinition } from "../../src/domain/library/types";
import type { DefinitionVersionView } from "../../src/forge/studio-definition-journeys";
import { Confirmation, ItemList, StatusNote } from "../components/Workspace";
import type { TrackCBridgeClient } from "./trackCClient";

export interface DefinitionJourneysProps {
  readonly scope: "personal" | "shared";
  readonly client: TrackCBridgeClient;
  readonly definition: StoredDefinition;
  readonly definitions: readonly StoredDefinition[];
  /** Called with the saved definition, or null after it was removed. */
  readonly onChanged: (saved: StoredDefinition | null, message: string) => void;
  readonly initialVersions?: readonly DefinitionVersionView[];
}

const REPORT_FORMATS = ["Brief", "Detailed", "Summary"] as const;

/** Edit, place, compare, restore, duplicate and remove for one saved agent or team. */
export function DefinitionJourneys({ scope, client, definition, definitions, onChanged, initialVersions }: DefinitionJourneysProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [versions, setVersions] = useState<readonly DefinitionVersionView[] | undefined>(initialVersions);
  const [copyName, setCopyName] = useState("");
  const [agentToPlace, setAgentToPlace] = useState("");
  const def = definition;
  const placeable = def.kind === "team" ? definitions.filter(d => d.kind === "agent" && d.publishedVersion !== null &&
    !def.members.some(m => m.agentId === d.definitionId)) : [];
  const label = (agentId: string) => definitions.find(d => d.kind === "agent" && d.definitionId === agentId)?.name;

  async function run(action: () => Promise<StoredDefinition | null>, message: (saved: StoredDefinition | null) => string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const saved = await action();
      setVersions(undefined);
      onChanged(saved, message(saved));
    } catch {
      setError("Not saved. Refresh and check the name, version and your access.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="studio-panel" aria-label={`Manage ${def.name}`} aria-busy={busy}>
      <h3>Manage “{def.name}”</h3>
      <p className="studio-muted">
        {def.kind === "agent" ? "Agent" : "Team"} · v{def.version} · {def.status}
        {def.publishedVersion !== null && def.publishedVersion !== def.version ? ` · v${def.publishedVersion} is published` : ""}
      </p>
      {error && <p role="alert" className="docket-error">{error}</p>}

      {client.updateDefinition && (
        <form key={`${def.definitionId}:${def.version}`} className="docket-fields" aria-label="Edit definition"
          onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const text = (field: string) => String(form.get(field) ?? "").trim();
            const patch: Record<string, string> = {};
            if (text("name") && text("name") !== def.name) patch.name = text("name");
            if (def.kind === "agent") {
              if (text("goal") !== def.goal) patch.goal = text("goal");
              if (text("instructions") !== def.instructions) patch.instructions = text("instructions");
              if (text("reportFormat") !== def.reportFormat) patch.reportFormat = text("reportFormat");
            } else if (text("purpose") !== def.purpose) patch.purpose = text("purpose");
            if (!Object.keys(patch).length) return setError("Nothing changed.");
            void run(() => client.updateDefinition!(scope, def.definitionId, def.version, patch),
              saved => `Saved "${saved!.name}" as draft v${saved!.version}. Publish it to use it.`);
          }}>
          <label htmlFor="def-name">Name</label>
          <input id="def-name" name="name" defaultValue={def.name} required maxLength={255} />
          {def.kind === "agent" ? <>
            <label htmlFor="def-goal">Goal</label>
            <input id="def-goal" name="goal" defaultValue={def.goal} maxLength={4000} />
            <label htmlFor="def-instructions">Instructions</label>
            <textarea id="def-instructions" name="instructions" defaultValue={def.instructions} rows={4} maxLength={8000} />
            <label htmlFor="def-report">Report format</label>
            <select id="def-report" name="reportFormat" defaultValue={def.reportFormat}>
              {REPORT_FORMATS.map(format => <option key={format} value={format}>{format}</option>)}
            </select>
          </> : <>
            <label htmlFor="def-purpose">Purpose</label>
            <textarea id="def-purpose" name="purpose" defaultValue={def.purpose} rows={3} maxLength={4000} />
          </>}
          <button type="submit" className="docket-primary" disabled={busy}>Save as draft v{def.version + 1}</button>
          <span className="studio-muted">Permissions and autonomy do not change when you edit.</span>
        </form>
      )}

      {def.kind === "team" && client.setTeamMembers && (
        <div aria-label="Team members">
          <h4>Members ({def.members.length})</h4>
          <ItemList label="Team members">
            {def.members.map(member => (
              <li key={member.agentId} className="studio-item">
                <span>
                  {label(member.agentId) ?? member.roleId}
                  {def.leaderMode === "ai_leader" && def.leaderAgentId === member.agentId ? " · AI leader" : ""}
                </span>
                <Confirmation
                  title={`Remove ${label(member.agentId) ?? member.roleId} from "${def.name}"?`}
                  trigger="Remove" confirm="Remove member"
                  onConfirm={() => void run(() => client.setTeamMembers!(scope, def.definitionId, def.version, { remove: [member.agentId] }),
                    saved => saved && saved.kind === "team" && saved.leaderMode !== def.leaderMode
                      ? "Member removed. The AI leader left, so you lead this team until you name a new leader."
                      : "Member removed. Publish and redeploy to apply it.")}>
                  {def.leaderMode === "ai_leader" && def.leaderAgentId === member.agentId
                    ? "This member is the AI leader. You will lead the team until you name another leader."
                    : "The change is saved as a new draft version. Running teams keep their current members until you redeploy."}
                </Confirmation>
              </li>
            ))}
          </ItemList>
          {placeable.length === 0 ? (
            <p className="studio-muted">Publish an agent to place it in this team.</p>
          ) : (
            <div className="docket-fields">
              <label htmlFor="def-place">Add a published agent</label>
              <select id="def-place" value={agentToPlace} onChange={e => setAgentToPlace(e.currentTarget.value)}>
                <option value="">Select an agent</option>
                {placeable.map(agent => <option key={agent.definitionId} value={agent.definitionId}>{agent.name}</option>)}
              </select>
              <button type="button" disabled={busy || !agentToPlace}
                onClick={() => void run(async () => {
                  const saved = await client.setTeamMembers!(scope, def.definitionId, def.version, { add: [agentToPlace] });
                  setAgentToPlace("");
                  return saved;
                }, () => "Agent placed. Publish and redeploy to apply it.")}>
                Place in team
              </button>
            </div>
          )}
        </div>
      )}

      {client.listDefinitionVersions && (
        <div aria-label="Version history">
          <h4>Versions</h4>
          {!versions ? (
            <button type="button" disabled={busy} onClick={async () => {
              setBusy(true);
              try { setVersions((await client.listDefinitionVersions!(scope, def.definitionId)).versions); }
              catch { setError("Version history unavailable. Check your access."); }
              finally { setBusy(false); }
            }}>Compare versions</button>
          ) : (
            <ItemList label="Definition versions">
              {versions.map(version => (
                <li key={version.version} className="studio-item">
                  <span>
                    v{version.version} · {version.status}
                    {version.restoredFromVersion ? ` · restored from v${version.restoredFromVersion}` : ""}
                    {version.changedFields.length ? ` · changed: ${version.changedFields.join(", ")}` : ""}
                  </span>
                  {client.restoreDefinition && version.version !== def.version && (
                    <button type="button" disabled={busy}
                      onClick={() => void run(() => client.restoreDefinition!(scope, def.definitionId, def.version, version.version),
                        saved => `Restored v${version.version} as draft v${saved!.version}.`)}>
                      Restore v{version.version}
                    </button>
                  )}
                </li>
              ))}
            </ItemList>
          )}
        </div>
      )}

      <div className="docket-fields">
        {client.duplicateDefinition && !(scope === "shared" && def.kind === "team") && <>
          <label htmlFor="def-copy">Name for a copy</label>
          <input id="def-copy" value={copyName} maxLength={255} onChange={e => setCopyName(e.currentTarget.value)} />
          <button type="button" disabled={busy || !copyName.trim()}
            onClick={() => void run(async () => {
              const copy = await client.duplicateDefinition!(scope, def.definitionId, copyName.trim());
              setCopyName("");
              return copy;
            }, saved => `Created "${saved!.name}" as an unpublished copy.`)}>
            Duplicate
          </button>
        </>}
        {client.removeDefinition && (
          <Confirmation title={`Remove "${def.name}"?`} trigger={`Remove ${def.kind}`} confirm="Remove permanently"
            onConfirm={() => void run(async () => { await client.removeDefinition!(scope, def.definitionId, def.version); return null; },
              () => `Removed "${def.name}" and its versions.`)}>
            {def.kind === "agent"
              ? "The agent, its versions and its saved memory are deleted. An agent that is placed in a team cannot be removed."
              : "The team and its versions are deleted. Revoke its deployments first."}
          </Confirmation>
        )}
      </div>
      {!client.updateDefinition && !client.removeDefinition && (
        <StatusNote title="Read only">Editing is not available in this view.</StatusNote>
      )}
    </section>
  );
}
