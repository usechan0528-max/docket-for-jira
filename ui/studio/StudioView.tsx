import { AgentCanvas } from "./TeamPlayground";
import { TeamPreview, teamGoals } from "./TeamPreview";
import { SaveButton } from "./SaveDock";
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
import type { StoredDefinition, RoleSpec, TeamTemplateSpec } from "../../src/domain/library/types";
import type { PlaygroundPreviewResult } from "../../src/domain/playground/types";
import "./studio.css";

export interface StudioViewProps {
  readonly scopeLabel: string;
  readonly density: Density;
  readonly enableDeploy?: boolean;
  readonly openTeam?:(edit:boolean,template?:TeamTemplateSpec)=>void;
  readonly saved?: StoredDefinition | undefined;
  readonly deployment?: "active" | "other" | undefined;
  readonly onStart?: (()=>void) | undefined;
  readonly savedControls?: React.ReactNode;
  readonly busy?: boolean;
  readonly savedNames?: readonly string[];
  readonly hasSharedTeam?: boolean;
  readonly activeTab?: "agents" | "teams";
  readonly roles: readonly RoleSpec[];
  readonly teamTemplates: readonly TeamTemplateSpec[];
  readonly playgroundPreview?: PlaygroundPreviewResult | null;
  readonly onSaveDraft: (payload: { kind: "agent" | "team"; name: string; roleOrTemplateId: string; goal: string; instructions?:string; skills?:readonly string[] }) => void;
  readonly onPublish: () => void;
  readonly onDeploy: () => void;
  readonly onRunPreview: (prompt: string) => void;
}

export function StudioView({
  scopeLabel,
  density,
  enableDeploy = true,
  openTeam, saved, deployment, onStart, savedControls, busy, savedNames = [], hasSharedTeam,
  activeTab: initialTab = "agents",
  teamTemplates,
  playgroundPreview = null,
  onSaveDraft,
  onPublish,
  onDeploy,
  onRunPreview
}: StudioViewProps) {
  const [tab, setTab] = useState<"agents" | "teams">(initialTab);
  const isAgent=tab==="agents";
  const [selected,select]=useState("TEAM-07");
  const [touched,touch]=useState(false);
  React.useEffect(()=>touch(false),[saved?.definitionId]);
  const [expanded,expand]=useState(false);
  const preferred=["TEAM-07","TEAM-02","TEAM-03",scopeLabel.startsWith("Personal")?"TEAM-01":"TEAM-09"];
  const choices=[...new Set([...preferred,...teamTemplates.map(t=>t.id)])].flatMap(id=>teamTemplates.filter(t=>t.id===id));
  const picked=choices.find(t=>t.id===selected) ?? choices[0];
  let draftName=picked?.name ?? "";
  for(let i=2;picked && savedNames.some(n=>n.toLowerCase()===draftName.toLowerCase());i++)draftName=picked.name+" ("+i+")";
  const [samplePrompt, setSamplePrompt] = useState<string>("Are we ready to release PAY-142?");

  const editBoard=saved?.kind==="team" && (saved.createdVia==="blank" || /^TEAM-0[1-9]$/.test(saved.templateId ?? "")) && openTeam &&
    <button type="button" disabled={busy} onClick={()=>openTeam(true)}>Edit team in Playground</button>;
  const savedActions = <>
                <button type="button" disabled={busy} onClick={onPublish}>
                  Publish version
                </button>
                {enableDeploy && !busy && <Confirmation
                  title="Deploy published version?"
                  trigger="Deploy"
                  confirm="Confirm deploy"
                  onConfirm={onDeploy}
                >
                  Effective permissions and project scope will be verified before activation.
                </Confirmation>}
  </>;
  const playground = (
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
  );
  return (
    <WorkspaceShell density={density}>
      <section className="studio-layout" aria-label="AI Studio and Library">
        <header className="studio-header">
          <div>
            <h2>AI Studio &amp; Library</h2>
            <span className="docket-scope">{scopeLabel}</span>
          </div>
          <AiBadge/>
        </header>
        <nav className="studio-tabs" aria-label="Studio sections">
          <button type="button" aria-pressed={!isAgent} onClick={()=>setTab("teams")}>Teams</button>
          <button type="button" aria-pressed={isAgent} onClick={()=>setTab("agents")}>Agents</button>
        </nav>
        {isAgent ? <AgentCanvas busy={!!busy} names={savedNames} key={savedNames.length}
          onSave={p=>onSaveDraft({kind:"agent",roleOrTemplateId:p.roleId,name:p.name,goal:p.goal,
            instructions:p.instructions ?? "",skills:p.skills})}/> :
        hasSharedTeam ? <p>Manage the existing shared team below.</p> :
        <section className="studio-quick">
          <div className="studio-header"><h3>Team templates</h3>
            {openTeam && <button type="button" className="docket-primary" disabled={busy} onClick={()=>openTeam(false)}>Add Team</button>}
          </div>
          {picked && <>
            <div className="quick-layout">
              <div className="quick-options" role="radiogroup" aria-label="Team templates">
                {choices.slice(0,expanded?choices.length:4).map(t=><label key={t.id} className="quick-option">
                  <input type="radio" name="recommendation" checked={picked===t} onChange={()=>{select(t.id);touch(true);}}/>
                  <span><strong>{teamGoals[t.id] ?? t.name}</strong>
                    <span>{teamGoals[t.id]?t.name:t.description}</span></span>
                </label>)}
                {choices.length>4 && <button type="button" onClick={()=>{if(expanded && choices.indexOf(picked)>=4)select(choices[0]!.id);expand(!expanded);}}>
                  {expanded?"Show fewer templates":"All team templates"}</button>}
              </div>
              <TeamPreview team={picked}/>
            </div>
            <form className="studio-actions" onSubmit={e=>{
              e.preventDefault();if(!busy)onSaveDraft({kind:"team",name:draftName,roleOrTemplateId:picked.id,goal:picked.description});
            }}>
              <SaveButton active={!saved || touched} label="Save template draft" disabled={busy}>Save draft</SaveButton>
              {openTeam && <button type="button" disabled={busy} onClick={()=>openTeam(false,picked)}>Customize team</button>}
              <span className="studio-muted">{draftName} · Unpublished draft</span>
            </form>
          </>}
        </section>}
          <div id="studio-next" hidden={!!savedControls && !savedNames.length}>
          {savedControls}
          {editBoard}
          {saved && <section className="studio-next" key={saved.definitionId+":"+saved.version}>
            <h3>{saved.name} · v{saved.version}</h3>
            {saved.publishedVersion!==saved.version ? <>
              <p>Review the draft below. Publish it when you are ready to use this version.</p>
              <button className="docket-primary" type="button" disabled={busy} onClick={onPublish}>Publish {saved.kind}</button>
            </> : saved.kind==="agent" ? <p>Published. Choose a saved team above and add this agent under Members.</p>
            : deployment==="active" ? <>
              <p>Open Messenger, select {saved.name} and send your first request. Try “What could block the release?”.</p>
              {onStart && <button className="docket-primary" type="button" onClick={onStart}>Open Messenger</button>}
            </> : deployment==="other" ? <p>Review the existing deployment below to resume or redeploy this team.</p>
            : enableDeploy && !busy && <Confirmation title={"Activate "+saved.name+"?"} trigger="Activate team" confirm="Confirm deploy" onConfirm={onDeploy}>
              This activates the published team and syncs its channels. Check the deployment projects and permissions before continuing.
            </Confirmation>}
          </section>}
          <details className="quick-saved">
            <summary>Try in Playground</summary>
            {!saved && <div className="studio-actions">{savedActions}</div>}
            {playground}
          </details></div>
      </section>
    </WorkspaceShell>
  );
}
