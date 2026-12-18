import React, { useEffect, useState } from "react";
import {
  ALL_ROLES,
  RELEASE_REVIEW_TEAM_PRESET,
  TEAM_TEMPLATES
} from "../../src/domain/library/catalog";
import type {
  LeaderMode,
  LeaderPermissionPreset,
  StoredDefinition
} from "../../src/domain/library/types";
import type { TeamDeployment } from "../../src/domain/deployments/types";
import type { PlaygroundPreviewResult } from "../../src/domain/playground/types";
import {
  AccessError,
  Confirmation,
  ItemList,
  StatusNote,
  type Density
} from "../components/Workspace";
import { StudioView } from "./StudioView";
import type { TrackCBridgeClient } from "./trackCClient";

export interface ConnectedStudioProps {
  readonly scope: "personal" | "shared";
  readonly density: Density;
  readonly client: TrackCBridgeClient;
  readonly initialDefinitions?: readonly StoredDefinition[];
  readonly initialDeployments?: readonly TeamDeployment[];
}

/**
 * Live connected Studio view turning deployment, leadership, consent, revocation,
 * PM/QA Release Review preset compatibility, and Playground sandbox into active flows.
 */
export function ConnectedStudio({
  scope,
  density,
  client,
  initialDefinitions,
  initialDeployments
}: ConnectedStudioProps) {
  const [definitions, setDefinitions] = useState<readonly StoredDefinition[]>(initialDefinitions ?? []);
  const [repair, setRepair] = useState(false);
  async function checkChannels(reconcile=false) {
    setRepair(false);
    setStatus("busy");
    try {
      const result = reconcile ? await client.reconcileChannelDirectory!(scope) :
        await client.getChannelRecoveryStatus!(scope);
      setRepair(!result.inSync);
      setNotice(result.inSync ? "Channels match saved deployments." :
        "Channels differ from saved deployments. Recovery republishes the last saved permissions. Retry any interrupted revocation first.");
    } catch { setNotice("Channel status unavailable. Check your access and refresh."); }
    finally { setStatus("ready"); }
  }
  const [deployments, setDeployments] = useState<readonly TeamDeployment[]>(initialDeployments ?? []);
  const [selectedId, setSelectedId] = useState<string>(initialDefinitions?.[0]?.definitionId ?? "");
  const [preview, setPreview] = useState<PlaygroundPreviewResult | null>(null);
  const [projectIdsInput, setProjectIdsInput] = useState<string>("");
  const [leaderMode, setLeaderMode] = useState<LeaderMode>("ai_leader");
  const [leaderPreset, setLeaderPreset] = useState<LeaderPermissionPreset>("Manager");
  const [status, setStatus] = useState<"loading" | "ready" | "busy" | "error">(
    initialDefinitions ? "ready" : "loading"
  );
  const [notice, setNotice] = useState<string>("");

  const allTemplates = [...TEAM_TEMPLATES, RELEASE_REVIEW_TEAM_PRESET];
  const selectedDef = definitions.find((d) => d.definitionId === selectedId);

  async function refresh() {
    setStatus("loading");
    try {
      const [defs, deps] = await Promise.all([
        client.listDefinitions(scope),
        client.listDeployments(scope)
      ]);
      setDefinitions(defs);
      setDeployments(deps);
      if (!selectedId && defs[0]) setSelectedId(defs[0].definitionId);
      setStatus("ready");
    } catch {
      setDefinitions([]);
      setDeployments([]);
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialDefinitions) {
      void refresh();
    }
  }, [scope]);

  if (status === "loading") return <p role="status">Loading Studio workspace…</p>;
  if (status === "error") return <AccessError onRetry={() => void refresh()} />;

  return (
    <div className="studio-connected" aria-busy={status === "busy"}>
      {notice && (
        <StatusNote title="Studio status">
          {notice}
        </StatusNote>
      )}

      <div className="docket-fields">
        <label htmlFor="connected-saved-def">Saved definition</label>
        <select
          id="connected-saved-def"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.currentTarget.value);
            setPreview(null);
          }}
        >
          <option value="">{definitions.length ? "Select a saved definition" : "No saved definitions"}</option>
          {definitions.map((d) => (
            <option key={d.definitionId} value={d.definitionId}>
              {d.name} · {d.kind} · v{d.version} · {d.status}
            </option>
          ))}
        </select>
        <label htmlFor="connected-projects">Projects (comma-separated, optional for personal)</label>
        <input
          id="connected-projects"
          type="text"
          value={projectIdsInput}
          placeholder="10000, 10001"
          onChange={(e) => setProjectIdsInput(e.currentTarget.value)}
        />
      </div>

      <StudioView
        scopeLabel={scope === "personal" ? "Personal · My AI Studio" : "Project · Shared AI Studio"}
        density={density}
        enableDeploy={true}
        enableAdvanced={true}
        roles={ALL_ROLES}
        teamTemplates={allTemplates}
        playgroundPreview={preview}
        onSaveDraft={async (payload) => {
          setStatus("busy");
          try {
            const saved = await client.saveDefinition(scope, payload);
            setDefinitions((prev) => [saved, ...prev.filter((i) => i.definitionId !== saved.definitionId)]);
            setSelectedId(saved.definitionId);
            setNotice(`Saved draft "${saved.name}" (v${saved.version}).`);
            setStatus("ready");
          } catch {
            setStatus("error");
          }
        }}
        onPublish={async () => {
          if (!selectedDef) return setNotice("Select a saved definition before publishing.");
          setStatus("busy");
          try {
            const pub = await client.publishDefinition(scope, selectedDef.definitionId, selectedDef.version);
            setDefinitions((prev) => [pub, ...prev.filter((i) => i.definitionId !== pub.definitionId)]);
            setNotice(`Published "${pub.name}" v${pub.version}.`);
            setStatus("ready");
          } catch {
            setStatus("error");
          }
        }}
        onDeploy={async () => {
          if (!selectedDef || selectedDef.kind !== "team") {
            return setNotice("Select a published team definition to deploy.");
          }
          setStatus("busy");
          try {
            const projectIds = projectIdsInput
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            const dep = await client.deployTeam(scope, {
              teamDefinitionId: selectedDef.definitionId,
              projectIds
            });
            setDeployments((prev) => [dep, ...prev.filter((d) => d.deploymentId !== dep.deploymentId)]);
            setNotice(`Deployed "${dep.name}" (${dep.aiMemberCount}/15 AI members) and synced channels.`);
            setStatus("ready");
          } catch {
            setStatus("error");
          }
        }}
        onRunPreview={async (prompt) => {
          if (!selectedDef) return setNotice("Select a saved definition to preview.");
          setStatus("busy");
          try {
            const res = await client.previewDefinition(scope, selectedDef.definitionId, prompt);
            setPreview(res);
            setNotice("Playground sandbox preview completed with 0 live writes.");
            setStatus("ready");
          } catch {
            setStatus("error");
          }
        }}
      />

      <section className="studio-panel" aria-label="Active team deployments and leadership">
        <h3>Deployed Teams &amp; Leadership ({deployments.length})</h3>
        {client.getChannelRecoveryStatus && (
          <div className="docket-fields">
            <button type="button" disabled={status==="busy"} onClick={()=>void checkChannels()}>Check channels</button>
            {repair && client.reconcileChannelDirectory && (
              <button type="button" disabled={status==="busy"} onClick={()=>void checkChannels(true)}>Restore saved channels</button>
            )}
          </div>
        )}
        {deployments.length === 0 ? (
          <StatusNote title="No teams deployed">
            Publish a team definition and deploy it to publish scoped Messenger channels.
          </StatusNote>
        ) : (
          <ItemList label="Deployed AI teams">
            {deployments.map((dep) => (
              <li key={dep.deploymentId} className="studio-item">
                <div className="studio-item-head">
                  <strong>{dep.name}</strong>
                  <span className="docket-scope">
                    {dep.status} · {dep.aiMemberCount}/15 AI · {dep.leaderMode} ({dep.leaderPreset})
                  </span>
                </div>
                {scope==="shared" && dep.status==="Active" && client.listParticipants && client.updateParticipants &&
                  <ParticipantEditor key={dep.deploymentVersion} client={client} dep={dep} refresh={refresh}/>}
                <p className="studio-muted">
                  Projects: {dep.connectedProjectIds.length ? dep.connectedProjectIds.join(", ") : "None (personal)"}
                </p>
                <div className="studio-actions">
                  <select
                    aria-label={`Leader mode for ${dep.name}`}
                    value={leaderMode}
                    onChange={(e) => setLeaderMode(e.currentTarget.value as LeaderMode)}
                  >
                    <option value="user_leader">User leader</option>
                    <option value="ai_leader">AI leader</option>
                    <option value="leaderless">Leaderless</option>
                  </select>
                  <select
                    aria-label={`Leader preset for ${dep.name}`}
                    value={leaderPreset}
                    onChange={(e) => setLeaderPreset(e.currentTarget.value as LeaderPermissionPreset)}
                  >
                    <option value="Coordinator">Coordinator</option>
                    <option value="Advisor">Advisor</option>
                    <option value="Manager">Manager</option>
                    <option value="Director">Director</option>
                    <option value="Custom">Custom</option>
                  </select>
                  <button
                    type="button"
                    onClick={async () => {
                      const updated = await client.updateLeadership(
                        scope,
                        dep.deploymentId,
                        dep.deploymentVersion,
                        { leaderMode, leaderPreset }
                      );
                      setDeployments((prev) =>
                        prev.map((d) => (d.deploymentId === updated.deploymentId ? updated : d))
                      );
                      setNotice(`Updated leadership for "${updated.name}" without inheriting pending approvals.`);
                    }}
                  >
                    Save leadership
                  </button>
                  {dep.members
                    .filter((m) => m.requiresConsent)
                    .map((m) => (
                      <button
                        key={m.agentId}
                        type="button"
                        onClick={async () => {
                          const updated = await client.setAgentConsent(
                            scope,
                            dep.deploymentId,
                            m.agentId,
                            true,
                            dep.deploymentVersion
                          );
                          setDeployments((prev) =>
                            prev.map((d) => (d.deploymentId === updated.deploymentId ? updated : d))
                          );
                          setNotice(`Granted consent for ${m.roleId} and republished team channels.`);
                        }}
                      >
                        Grant {m.roleId} consent
                      </button>
                    ))}
                  <Confirmation
                    title={`Revoke "${dep.name}" deployment?`}
                    trigger="Revoke deployment"
                    confirm="Revoke now"
                    onConfirm={async () => {
                      const revoked = await client.revokeDeployment(scope, dep.deploymentId, dep.deploymentVersion);
                      setDeployments((prev) =>
                        prev.map((d) => (d.deploymentId === revoked.deploymentId ? revoked : d))
                      );
                      setNotice(`Revoked "${revoked.name}" and withdrew channels without deleting history.`);
                    }}
                  >
                    Stopping this deployment withdraws its channels and halts active schedules and runs.
                  </Confirmation>
                </div>
              </li>
            ))}
          </ItemList>
        )}
      </section>
    </div>
  );
}

function ParticipantEditor({client,dep,refresh}:{
  client:TrackCBridgeClient;dep:TeamDeployment;refresh:()=>Promise<void>
}) {
  type Human=Awaited<ReturnType<NonNullable<TrackCBridgeClient["listParticipants"]>>>[number];
  const [people,setPeople]=useState<readonly Human[]>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  async function manage(save:boolean) {
    setBusy(true);
    setNotice("");
    try {
      if(save && people) {
        await client.updateParticipants!("shared",dep.deploymentId,dep.deploymentVersion,people);
        setPeople(undefined);
        await refresh();
      } else setPeople(await client.listParticipants!("shared",dep.deploymentId,dep.deploymentVersion));
    } catch {
      setPeople(undefined);
      setNotice("Check project admin access and refresh the deployment.");
    } finally { setBusy(false); }
  }
  return <div className="docket-fields">
    {notice && <span role="alert">{notice}</span>}
    {!people ? <button type="button" disabled={busy} onClick={()=>void manage(false)}>Manage participants</button> :
      <fieldset disabled={busy}>
        <legend>Channel access for {dep.name}</legend>
        {people.map((person,i)=>{
          const change=(patch:Partial<Human>)=>setPeople(rows=>rows?.map((row,j)=>i===j?{...row,...patch}:row));
          return <div key={i} className="docket-fields">
            <label>Account ID<input value={person.id} onChange={e=>change({id:e.currentTarget.value})}/></label>
            <label>Display name<input value={person.name} onChange={e=>change({name:e.currentTarget.value})}/></label>
            <label><input type="checkbox" checked={person.canSend} onChange={e=>change({canSend:e.currentTarget.checked})}/>Send</label>
            <label><input type="checkbox" checked={person.canPin} onChange={e=>change({canPin:e.currentTarget.checked})}/>Pin</label>
            <button type="button" onClick={()=>setPeople(people.filter((_,j)=>i!==j))}>Remove</button>
          </div>;
        })}
        <button type="button" onClick={()=>setPeople([...people,{id:"",name:"",canSend:false,canPin:false}])}>Add participant</button>
        <button type="button" disabled={!people.length || people.some(p=>!p.id.trim() || !p.name.trim())}
          onClick={()=>void manage(true)}>Save participants</button>
        <button type="button" onClick={()=>setPeople(undefined)}>Cancel</button>
      </fieldset>}
  </div>;
}
