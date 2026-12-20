import { SaveButton } from "./SaveDock";
import { TeamPreview } from "./TeamPreview";
import { SkillPicker } from "./SkillPicker";
import React, { useState } from "react";
import type { StoredDefinition } from "../../src/domain/library/types";
import type { DefinitionVersionView } from "../../src/forge/studio-definition-journeys";
import { Confirmation, ItemList, StatusNote } from "../components/Workspace";
import { failureText } from "./errors";
import type { TrackCBridgeClient } from "./trackCClient";

export interface DefinitionJourneysProps {
  readonly scope: "personal" | "shared";
  readonly client: TrackCBridgeClient;
  readonly definition: StoredDefinition;
  readonly definitions: readonly StoredDefinition[];
  /** Called with the saved definition, or null after it was removed. */
  readonly onChanged: (saved: StoredDefinition | null, message: string) => void;
  readonly onEditing?:(editing:boolean)=>void;
  readonly initialVersions?: readonly DefinitionVersionView[];
}

const REPORT_FORMATS = ["Brief", "Detailed", "Summary"] as const;
const REPORT_TARGETS = [["owner_dm", "Me (direct message)"], ["team_leader", "Team leader"], ["team_channel", "Team channel"],
  ["activity_log_only", "Activity record only"], ["conditional", "By condition"]] as const;

/** Paste an exported definition to add it to this library as a draft. */
export function DefinitionImport({ scope, client, onImported }: {
  readonly scope: "personal" | "shared";
  readonly client: TrackCBridgeClient;
  readonly onImported: (saved: StoredDefinition, message: string) => void;
}) {
  const [content, setContent] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState("");
  const accept = (value:string, description:string) => {
    const valid = value.trim() && value.length <= 40000;
    setContent(valid ? value : "");
    setSource(valid ? description : "");
    setError(valid ? "" : "Choose a non-empty Docket export up to 40,000 characters.");
  };
  if (!client.importDefinition) return null;
  return (
    <form className="studio-panel docket-fields" aria-label="Import a definition" aria-busy={busy}
      onSubmit={async e => {
        e.preventDefault();
        if (busy || !content.trim()) return;
        setBusy(true);
        setError("");
        try {
          const saved = await client.importDefinition!(scope, content, name.trim() || undefined);
          setContent(""); setSource("");
          setName("");
          onImported(saved, `Imported "${saved.name}" as an unpublished draft. Review it before you publish.`);
        } catch (cause) { setError(failureText(cause)); }
        finally { setBusy(false); }
      }}>
      <h3>Import a definition</h3>
      <p className="studio-muted">
        Choose a Docket export or paste it below. It is saved as an unpublished draft with the role's default permissions.
        Nothing in the file can grant access, publish itself or attach to your existing agents.
        {scope === "shared" ? " A project keeps one shared team, so only agents can be imported here." : ""}
      </p>
      {error && <p role="alert" className="docket-error">{error}</p>}
      <div className="studio-actions">
        <label className="file-choice">Choose file
          <input type="file" title="Choose file" aria-label="Definition file" accept=".json,application/json" disabled={busy}
            onChange={async e=>{
              const file=e.currentTarget.files?.[0];
              e.currentTarget.value="";
              if (!file) return;
              setBusy(true);
              try { accept(file.size<=160000 ? await file.text() : "", file.name); }
              catch { setSource(""); setContent(""); setError("Could not read the file."); }
              finally { setBusy(false); }
            }}/>
        </label>
        <input readOnly disabled={busy} aria-label="Paste a definition" placeholder="Paste here" value={source}
          onPaste={e=>{e.preventDefault(); accept(e.clipboardData.getData("text/plain"),"Definition pasted");}}/>
        {source && <button type="button" disabled={busy} onClick={()=>{setSource("");setContent("");setError("");}}>Clear</button>}
      </div>
      <label htmlFor="def-import-name">Name (optional, replaces the name in the file)</label>
      <input id="def-import-name" maxLength={255} value={name} onChange={e => setName(e.currentTarget.value)} />
      <button type="submit" disabled={busy || !content.trim()}>Import as draft</button>
    </form>
  );
}

/** Edit, place, compare, restore, duplicate and remove for one saved agent or team. */
export function DefinitionJourneys({ scope, client, definition, definitions, onChanged, initialVersions, onEditing }: DefinitionJourneysProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [versions, setVersions] = useState<readonly DefinitionVersionView[] | undefined>(initialVersions);
  const [copyName, setCopyName] = useState("");
  const [agentToPlace, setAgentToPlace] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupNote, setGroupNote] = useState("");
  const [groupMembers, setGroupMembers] = useState<readonly string[]>([]);
  const [exported, setExported] = useState<{ fileName: string; content: string }>();
  const [dirty, setDirty] = useState(false);
  const def = definition;
  React.useEffect(()=>{onEditing?.(dirty || busy);return ()=>onEditing?.(false);},[dirty,busy,onEditing]);
  const original=def.kind==="agent"?def.skills:[];
  const [skills,setSkills]=useState<readonly string[]>(original);
  React.useEffect(()=>{setDirty(false);setSkills(original);},[def.version,def.definitionId]);
  const placeable = def.kind === "team" ? definitions.filter(d => d.kind === "agent" && d.publishedVersion !== null &&
    !def.members.some(m => m.agentId === d.definitionId)) : [];
  const label = (agentId: string) => definitions.find(d => d.kind === "agent" && d.definitionId === agentId)?.name;

  async function run(action: () => Promise<StoredDefinition | null>, message: (saved: StoredDefinition | null) => string, editing=false) {
    if (dirty && !editing) return setError("Save or discard your edits first.");
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const saved = await action();
      setVersions(undefined);
      onChanged(saved, message(saved));
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="studio-panel definition-editor" aria-label={`Manage ${def.name}`} aria-busy={busy}>
      <h3>Manage “{def.name}”</h3>
      <p className="studio-muted">
        {def.kind === "agent" ? "Agent" : "Team"} · v{def.version} · {def.status}
        {def.publishedVersion !== null && def.publishedVersion !== def.version ? ` · v${def.publishedVersion} is published` : ""}
      </p>
      {error && <p role="alert" className="docket-error">{error}</p>}

      <div className={def.kind==="team"?"team-edit-layout":""}>
      {client.updateDefinition && (
        <form key={`${def.definitionId}:${def.version}`} className="definition-fields" aria-label="Edit definition"
          onChange={()=>setDirty(true)} onReset={()=>{setSkills(original);setDirty(false);setError("");}}
          onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const text = (field: string) => String(form.get(field) ?? "").trim();
            const patch: Record<string, string | readonly string[]> = {};
            if (text("name") && text("name") !== def.name) patch.name = text("name");
            if (def.kind === "agent") {
              if (JSON.stringify(skills)!==JSON.stringify(original)) patch.skills=skills;
              if (text("goal") !== def.goal) patch.goal = text("goal");
              if (text("instructions") !== def.instructions) patch.instructions = text("instructions");
              if (text("reportFormat") !== def.reportFormat) patch.reportFormat = text("reportFormat");
              if (text("reportTarget") !== def.reportTarget) patch.reportTarget = text("reportTarget");
            } else if (text("purpose") !== def.purpose) patch.purpose = text("purpose");
            if (!Object.keys(patch).length) return setError("Nothing changed.");
            void run(() => client.updateDefinition!(scope, def.definitionId, def.version, patch),
              saved => `Saved "${saved!.name}" as draft v${saved!.version}. Publish it to use it.`, true);
          }}>
          <label htmlFor="def-name">Name</label>
          <input id="def-name" name="name" defaultValue={def.name} required maxLength={255} />
          {def.kind === "agent" ? <>
            <label htmlFor="def-goal">Goal</label>
            <input id="def-goal" name="goal" defaultValue={def.goal} maxLength={4000} />
            <label htmlFor="def-instructions">Instructions</label>
            <textarea id="def-instructions" name="instructions" defaultValue={def.instructions} rows={4} maxLength={8000} />
            <SkillPicker skills={skills} onChange={setSkills}/>
            <label htmlFor="def-report">Report format</label>
            <select id="def-report" name="reportFormat" defaultValue={def.reportFormat}>
              {REPORT_FORMATS.map(format => <option key={format} value={format}>{format}</option>)}
            </select>
            <label htmlFor="def-report-target">Report to</label>
            <select id="def-report-target" name="reportTarget" defaultValue={def.reportTarget}>
              {REPORT_TARGETS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </> : <>
            <label htmlFor="def-purpose">Purpose</label>
            <textarea id="def-purpose" name="purpose" defaultValue={def.purpose} rows={3} maxLength={4000} />
          </>}
          <div className="studio-actions">
            <SaveButton label={"Save changes to "+def.name} active={dirty} disabled={busy || !dirty}>Save as draft v{def.version + 1}</SaveButton>
            {dirty && <button type="reset" disabled={busy}>Discard changes</button>}
          </div>
          <span className="studio-muted">Permissions and autonomy do not change when you edit.</span>
        </form>
      )}
      {def.kind==="team" && <TeamPreview team={def} memberName={label}/>}
      </div>

      {def.kind === "team" && client.setTeamMembers && (
        <div className="team-members" aria-label="Team members">
          <h4>Members ({def.members.length})</h4>
          <ItemList label="Team members">
            {def.members.map(member => (
              <li key={member.agentId} className="studio-item">
                <span>
                  {member.profile?.name ?? label(member.agentId) ?? member.roleId}
                  {def.leaderMode === "ai_leader" && def.leaderAgentId === member.agentId ? " · AI leader" : ""}
                </span>
                <Confirmation
                  title={`Remove ${member.profile?.name ?? label(member.agentId) ?? member.roleId} from "${def.name}"?`}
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
              <div className="select-field"><label htmlFor="def-place">Add a published agent</label>
              <select id="def-place" value={agentToPlace} onChange={e => setAgentToPlace(e.currentTarget.value)}>
                <option value="">Select an agent</option>
                {placeable.map(agent => <option key={agent.definitionId} value={agent.definitionId}>{agent.name}</option>)}
              </select></div>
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

      {def.kind === "team" && client.setTeamGroups && (() => {
        const current = def.groups.map(group => ({ name: group.name, roleDescription: group.roleDescription,
          members: def.members.filter(member => member.groups.includes(group.groupId)).map(member => member.agentId) }));
        const save = (groups: typeof current, message: string) =>
          void run(() => client.setTeamGroups!(scope, def.definitionId, def.version, groups), () => message);
        return (
          <details className="team-groups"><summary><h4>Groups ({def.groups.length})</h4></summary>
            <p className="studio-muted">Groups have one level: no group inside a group and no group leader. A member can be in several groups and still counts once.</p>
            <ItemList label="Team groups">
              {current.map((group, index) => (
                <li key={def.groups[index]!.groupId} className="studio-item">
                  <span>
                    <strong>{group.name}</strong>
                    {group.roleDescription ? ` · ${group.roleDescription}` : ""}
                    {` · ${group.members.length ? group.members.map(agentId => label(agentId) ??
                      def.members.find(member => member.agentId === agentId)?.roleId).join(", ") : "no members"}`}
                  </span>
                  <button type="button" disabled={busy} aria-label={`Remove group ${group.name}`}
                    onClick={() => save(current.filter((_, i) => i !== index), `Group "${group.name}" removed. Publish and redeploy to apply it.`)}>
                    Remove
                  </button>
                </li>
              ))}
            </ItemList>
            <div className="definition-fields">
              <label htmlFor="def-group-name">Group name</label>
              <input id="def-group-name" value={groupName} maxLength={255} onChange={e => setGroupName(e.currentTarget.value)} />
              <label htmlFor="def-group-note">What the group does (optional)</label>
              <input id="def-group-note" value={groupNote} maxLength={1000} onChange={e => setGroupNote(e.currentTarget.value)} />
              <fieldset>
                <legend>Members</legend>
                {def.members.map(member => (
                  <label key={member.agentId}>
                    <input type="checkbox" checked={groupMembers.includes(member.agentId)}
                      onChange={e => setGroupMembers(e.currentTarget.checked ? [...groupMembers, member.agentId]
                        : groupMembers.filter(agentId => agentId !== member.agentId))} />
                    {member.profile?.name ?? label(member.agentId) ?? member.roleId}
                  </label>
                ))}
              </fieldset>
              <button type="button" disabled={busy || !groupName.trim() || def.groups.length >= 15}
                onClick={() => {
                  const added = { name: groupName.trim(), roleDescription: groupNote.trim() || undefined, members: [...groupMembers] };
                  setGroupName(""); setGroupNote(""); setGroupMembers([]);
                  save([...current, added], `Group "${added.name}" added. Publish and redeploy to apply it.`);
                }}>
                Add group
              </button>
            </div>
          </details>
        );
      })()}

      {(client.exportDefinition || client.listDefinitionVersions) && <details className="definition-history"><summary>Export and version history</summary>
      {client.exportDefinition && (
        <div aria-label="Export definition">
          <button type="button" disabled={busy} onClick={async () => {
            setBusy(true);
            setError("");
            try { setExported(await client.exportDefinition!(scope, def.definitionId)); }
            catch { setError("Not exported. Remove any password, key or token from the text and check your access."); }
            finally { setBusy(false); }
          }}>Export definition</button>
          <span className="studio-muted"> No memory, conversation, permission grant or Jira content is included.
            {def.kind === "team" ? " Linked agents, custom box settings and reporting lines are omitted. Review roles after import." : ""}</span>
          {exported && <>
            <label htmlFor="def-exported">{exported.fileName}</label>
            <textarea id="def-exported" readOnly rows={6} value={exported.content} onFocus={e => e.currentTarget.select()} />
          </>}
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

      </details>}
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
