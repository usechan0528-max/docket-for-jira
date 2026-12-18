import React, { useState } from "react";
import {
  AiBadge,
  Confirmation,
  DetailPanel,
  ItemList,
  StatusNote,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { RoleSpec, TeamTemplateSpec } from "../../src/domain/library/types";
import type { BuilderMode, PlaygroundPreviewResult } from "../../src/domain/playground/types";
import "./studio.css";

export interface StudioViewProps {
  readonly scopeLabel: string;
  readonly density: Density;
  readonly enableDeploy?: boolean;
  readonly enableAdvanced?: boolean;
  readonly builderMode?: BuilderMode;
  readonly activeTab?: "agents" | "teams";
  readonly roles: readonly RoleSpec[];
  readonly teamTemplates: readonly TeamTemplateSpec[];
  readonly playgroundPreview?: PlaygroundPreviewResult | null;
  readonly onSaveDraft: (payload: { kind: "agent" | "team"; name: string; roleOrTemplateId: string; goal: string }) => void;
  readonly onPublish: () => void;
  readonly onDeploy: () => void;
  readonly onRunPreview: (prompt: string) => void;
}

export function StudioView({
  scopeLabel,
  density,
  enableDeploy = true,
  enableAdvanced = true,
  builderMode: initialMode = "Quick",
  activeTab: initialTab = "agents",
  roles,
  teamTemplates,
  playgroundPreview = null,
  onSaveDraft,
  onPublish,
  onDeploy,
  onRunPreview
}: StudioViewProps) {
  const [tab, setTab] = useState<"agents" | "teams">(initialTab);
  const [mode, setMode] = useState<BuilderMode>(initialMode);
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0]?.id ?? "PM");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(teamTemplates[0]?.id ?? "TEAM-01");
  const [name, setName] = useState<string>(roles[0]?.displayName ?? "PM");
  const [goal, setGoal] = useState<string>(roles[0]?.defaultGoal ?? "");
  const [instructions, setInstructions] = useState<string>(roles[0]?.defaultInstructions ?? "");
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const matches = roles.filter(r => [r.displayName, r.expectedOutput].some(v => v.toLowerCase().includes(term)));
  const teams = teamTemplates.filter(t => [t.name, t.description].some(v => v.toLowerCase().includes(term)));
  const [samplePrompt, setSamplePrompt] = useState<string>("Are we ready to release PAY-142?");

  return (
    <WorkspaceShell density={density}>
      <section className="studio-layout" aria-label="AI Studio and Library">
        <header className="studio-header">
          <div>
            <h2>AI Studio &amp; Library</h2>
            <span className="docket-scope">{scopeLabel}</span>
          </div>
          {enableAdvanced && <div className="studio-mode-toggle" role="group" aria-label="Builder mode">
            <button type="button" aria-pressed={mode === "Quick"} onClick={() => setMode("Quick")}>
              Quick
            </button>
            <button type="button" aria-pressed={mode === "Advanced"} onClick={() => setMode("Advanced")}>
              Advanced
            </button>
          </div>}
        </header>

        <nav className="studio-tabs" aria-label="Studio sections">
          <button type="button" aria-pressed={tab === "agents"} onClick={() => { setTab("agents"); setSearch(""); }}>
            Agents ({roles.length})
          </button>
          <button type="button" aria-pressed={tab === "teams"} onClick={() => { setTab("teams"); setSearch(""); }}>
            Teams ({teamTemplates.length})
          </button>
        </nav>

        <div className="studio-grid">
          <section className="studio-panel" aria-label={tab === "agents" ? "Role templates" : "Team templates"}>
            <input aria-label="Search templates" placeholder="Search templates" type="search"
              value={search} onChange={e => setSearch(e.currentTarget.value)} />
            {!(tab === "agents" ? matches : teams).length && <p role="status">No matching templates.</p>}
            {tab === "agents" ? (
              <>
                <h3>Base Roles &amp; Custom</h3>
                <ItemList label="Agent role templates">
                  {matches.map((role) => (
                    <li key={role.id} data-selected={selectedRoleId === role.id} className="studio-item">
                      <div className="studio-item-head">
                        <AiBadge />
                        <strong>{role.displayName}</strong>
                        <span className="studio-meta">{role.defaultPermissionPreset}</span>
                      </div>
                      <p className="studio-muted">{role.expectedOutput}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRoleId(role.id);
                          setName(role.displayName);
                          setGoal(role.defaultGoal);
                          setInstructions(role.defaultInstructions);
                        }}
                      >
                        Use role
                      </button>
                    </li>
                  ))}
                </ItemList>
              </>
            ) : (
              <>
                <h3>Team Templates</h3>
                <ItemList label="Team templates">
                  {teams.map((tpl) => (
                    <li key={tpl.id} data-selected={selectedTemplateId === tpl.id} className="studio-item">
                      <div className="studio-item-head">
                        <strong>{tpl.name}</strong>
                        <span className="studio-meta">{tpl.members.length} AI</span>
                      </div>
                      <p className="studio-muted">{tpl.description}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTemplateId(tpl.id);
                          setName(tpl.name);
                          setGoal(tpl.description);
                        }}
                      >
                        Use template
                      </button>
                    </li>
                  ))}
                </ItemList>
              </>
            )}
          </section>

          <section className="studio-panel" aria-label="Builder configuration">
            <h3>{tab === "agents" ? "Agent Builder" : "Team Builder"}</h3>
            <form
              className="studio-form"
              onSubmit={(event) => {
                event.preventDefault();
                onSaveDraft({
                  kind: tab === "agents" ? "agent" : "team",
                  name,
                  roleOrTemplateId: tab === "agents" ? selectedRoleId : selectedTemplateId,
                  goal
                });
              }}
            >
              <div>
                <label htmlFor="studio-name">Name</label>
                <input
                  id="studio-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="studio-goal">{tab === "agents" ? "Goal" : "Team purpose"}</label>
                <input
                  id="studio-goal"
                  type="text"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </div>

              {enableAdvanced && mode === "Advanced" && (
                <div className="studio-advanced" aria-label="Advanced settings">
                  <label htmlFor="studio-instructions">Work instructions</label>
                  <textarea
                    id="studio-instructions"
                    rows={3}
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                  />
                  <StatusNote title="Progressive safety policy">
                    Published versions are immutable. Existing deployments stay pinned until you review changes and deploy.
                  </StatusNote>
                </div>
              )}

              <div className="studio-actions">
                <button className="docket-primary" type="submit">
                  Save draft
                </button>
                <button type="button" onClick={onPublish}>
                  Publish version
                </button>
                {enableDeploy && <Confirmation
                  title="Deploy published version?"
                  trigger="Deploy"
                  confirm="Confirm deploy"
                  onConfirm={onDeploy}
                >
                  Effective permissions and project scope will be verified before activation.
                </Confirmation>}
              </div>
            </form>
          </section>

          <section className="studio-panel" aria-label="Playground sandbox">
            <div className="studio-item-head">
              <h3>Playground</h3>
              <span className="docket-scope">Sandbox only</span>
            </div>
            <p className="studio-muted">
              Trial runs produce zero Jira writes, zero real delegations, zero notifications, and zero long-term memories.
            </p>
            <div className="docket-fields">
              <label htmlFor="playground-prompt">Sample input</label>
              <input
                id="playground-prompt"
                type="text"
                value={samplePrompt}
                onChange={(e) => setSamplePrompt(e.target.value)}
              />
              <button type="button" onClick={() => onRunPreview(samplePrompt)}>
                Run preview
              </button>
            </div>

            {playgroundPreview ? (
              <div className="studio-preview-box" role="status">
                <p>
                  <strong>Participants:</strong>{" "}
                  {playgroundPreview.expectedParticipants.map((p) => p.roleId).join(", ")}
                </p>
                <p>
                  <strong>Simulated output:</strong> {playgroundPreview.simulatedOutput}
                </p>
                <p>
                  <strong>Accessible evidence:</strong> {playgroundPreview.usedEvidenceIds.length} (excluded:{" "}
                  {playgroundPreview.excludedEvidenceCount})
                </p>
                <p>
                  <strong>Approvals required:</strong>{" "}
                  {playgroundPreview.requiredApprovals.length > 0
                    ? playgroundPreview.requiredApprovals.map((a) => a.action).join(", ")
                    : "None"}
                </p>
                <p>
                  <strong>Cost:</strong> {playgroundPreview.cost.actualCostCents}c (writes:{" "}
                  {playgroundPreview.sideEffects.operationalWrites})
                </p>
                {playgroundPreview.versionDiff && (
                  <DetailPanel title="Version diff">
                    <p>
                      v{playgroundPreview.versionDiff.fromVersion} → v{playgroundPreview.versionDiff.toVersion}:{" "}
                      {playgroundPreview.versionDiff.changedFields.join(", ")}
                    </p>
                  </DetailPanel>
                )}
              </div>
            ) : (
              <StatusNote title="Ready to test">
                Run a preview to inspect participants, permissions, cost, and evidence without modifying live data.
              </StatusNote>
            )}
          </section>
        </div>
      </section>
    </WorkspaceShell>
  );
}
