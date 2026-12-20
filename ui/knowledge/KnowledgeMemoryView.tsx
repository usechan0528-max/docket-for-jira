import React from "react";
import {
  AiBadge,
  Confirmation,
  ItemList,
  StatusNote,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { KnowledgeConflict, StoredKnowledgeSource } from "../../src/domain/knowledge/types";
import type { LongTermMemoryEntry, MemoryProposal } from "../../src/domain/memory/types";
import "./knowledge-memory.css";

const HISTORY_LABEL = { create: "Approved", edit: "Edited", disable: "Disabled", enable: "Re-enabled", delete: "Deleted" } as const;

export interface KnowledgeMemoryViewProps {
  readonly projectId?: string;
  readonly scopeLabel: string;
  readonly density: Density;
  readonly sources: readonly StoredKnowledgeSource[];
  readonly conflicts?: readonly KnowledgeConflict[];
  readonly proposals: readonly MemoryProposal[];
  readonly memories: readonly LongTermMemoryEntry[];
  readonly runWithoutMemory?: boolean;
  readonly onToggleRunWithoutMemory: () => void;
  readonly onApproveProposal: (proposalId: string, memoryScope: "project_only" | "agent_common") => void;
  readonly onRejectProposal: (proposalId: string) => void;
  readonly onEditMemory?: (memory:LongTermMemoryEntry,text:string)=>void;
  readonly onDisableMemory: (memoryId: string) => void;
  readonly onEnableMemory?: (memoryId: string) => void;
  readonly agentNames?: Readonly<Record<string, string>>;
  readonly onDeleteMemory: (memoryId: string) => void;
  readonly onDisconnectSource: (sourceId: string) => void;
}

export function KnowledgeMemoryView({
  projectId,
  scopeLabel,
  density,
  sources,
  conflicts = [],
  proposals,
  memories,
  runWithoutMemory = false,
  onToggleRunWithoutMemory,
  onApproveProposal,
  onRejectProposal,
  onEditMemory,
  onDisableMemory,
  onEnableMemory,
  agentNames = {},
  onDeleteMemory,
  onDisconnectSource
}: KnowledgeMemoryViewProps) {
  return (
    <WorkspaceShell density={density}>
      <section className="km-layout" aria-label="Knowledge and Memory Manager">
        <header className="km-header">
          <div>
            <h2>Knowledge &amp; Memory Manager</h2>
            <span className="docket-scope">{scopeLabel}</span>
          </div>
          <button
            type="button"
            aria-pressed={runWithoutMemory}
            onClick={onToggleRunWithoutMemory}
          >
            {runWithoutMemory ? "Running without memory" : "Run without memory"}
          </button>
        </header>

        <div className="km-grid">
          <section className="km-panel" aria-label="Connected knowledge sources">
            <h3>Knowledge Sources ({sources.length})</h3>
            <StatusNote title="Untrusted source data boundary">
              Connected documents are retrieved as quoted evidence only. Embedded instructions inside sources are never executed.
            </StatusNote>

            {conflicts.length > 0 && (
              <div className="docket-error" role="alert">
                <p>
                  Source conflict detected on {conflicts.map((c) => c.topicKey).join(", ")}. Review both citations before deciding.
                </p>
              </div>
            )}

            {sources.length === 0 ? (
              <StatusNote title="No knowledge connected">
                Attach Jira issues, Confluence pages, PDF, DOCX, Markdown, TXT, Excel, CSV, or approved decisions.
              </StatusNote>
            ) : (
              <ItemList label="Knowledge sources">
                {sources.map((src) => (
                  <li key={src.sourceId} className="km-row">
                    <div className="km-header">
                      <strong>{src.title}</strong>
                      <span className="docket-scope">
                        {src.sourceType} · {src.referenceMode} · {src.syncStatus}
                      </span>
                    </div>
                    <p className="km-muted">Revision: {src.revision}</p>
                    {src.syncStatus === "stale" && (
                      <p className="km-muted">
                        The source changed after it was pinned. It is not quoted until you disconnect it and connect the current version.
                      </p>
                    )}
                    <button type="button" onClick={() => onDisconnectSource(src.sourceId)}>
                      Disconnect
                    </button>
                  </li>
                ))}
              </ItemList>
            )}
          </section>

          <section className="km-panel" aria-label="Memory Manager">
            <div className="km-header">
              <div className="km-actions">
                <AiBadge />
                <h3>Long-term Memory ({memories.length})</h3>
              </div>
              <span className="docket-scope">Working &amp; Conversation isolated</span>
            </div>

            {proposals.length > 0 && (
              <div className="km-subpanel" aria-label="Pending memory proposals">
                <h4>Pending Approval ({proposals.length})</h4>
                <ItemList label="Memory proposals">
                  {proposals.map((prop) => (
                    <li key={prop.proposalId} className="km-row">
                      <p>{prop.suggestedText}</p>
                      <span className="docket-scope">
                        {prop.source === "pattern_suggestion" ? "Proposed by " : "You asked "}
                        {agentNames[prop.agentId] ?? prop.agentId}
                        {prop.source === "pattern_suggestion" ? "" : " to remember this"}
                      </span>
                      <p>{projectId && /^[1-9]\d*$/.test(projectId)
                        ? `Save this preference for project ${projectId} only?`
                        : "Enter a project ID to save this preference for that project only."}</p>
                      <span className="km-muted">If rejected, this preference will not be saved or applied.</span>
                      <div className="km-actions">
                        <button
                          className="docket-primary"
                          type="button"
                          disabled={!projectId || !/^[1-9]\d*$/.test(projectId)}
                          onClick={() => onApproveProposal(prop.proposalId, "project_only")}
                        >
                          Approve (Project only)
                        </button>
                        <Confirmation
                          title="Use this memory in every project?"
                          trigger="Approve (Agent common)"
                          confirm="Save for all projects"
                          onConfirm={() => onApproveProposal(prop.proposalId, "agent_common")}
                        >
                          Agent-common memory follows this agent into every project. It cannot contain names, issue keys,
                          links, IDs or quoted source text. Choose project only if you are unsure.
                        </Confirmation>
                        <button type="button" onClick={() => onRejectProposal(prop.proposalId)}>
                          Reject
                        </button>
                      </div>
                    </li>
                  ))}
                </ItemList>
              </div>
            )}

            {memories.length === 0 ? (
              <StatusNote title="No approved long-term memories">
                Memories are stored only after explicit approval and never transfer automatically between personal and shared teams.
              </StatusNote>
            ) : (
              <ItemList label="Approved memories">
                {memories.map((mem) => (
                  <li key={mem.memoryId} className="km-row">
                    <div className="km-header">
                      <strong>{mem.text ?? (mem.status==="Disabled"?"Disabled memory":"(Deleted)")}</strong>
                      <span className="docket-scope">
                        {mem.memoryScope} · {mem.status}
                      </span>
                    </div>
                    {mem.history && mem.history.length>0 && <ul className="km-history" aria-label="Memory history">
                      {mem.history.map((change,i)=><li key={i}><small>{HISTORY_LABEL[change.action]} · v{change.version} · {new Date(change.atMs).toLocaleString("en-US")}</small></li>)}
                    </ul>}
                    {onEditMemory && mem.status==="Active" && <form key={mem.version} className="km-actions"
                      onSubmit={e=>{e.preventDefault();onEditMemory(mem,String(new FormData(e.currentTarget).get("text")).trim());}}>
                      <input name="text" aria-label="Edit memory" defaultValue={mem.text ?? ""} required />
                      <button type="submit">Save edit</button>
                    </form>}
                    <div className="km-actions">
                      <button disabled={mem.status!=="Active"} type="button" onClick={() => onDisableMemory(mem.memoryId)}>
                        Disable
                      </button>
                      {onEnableMemory && mem.status==="Disabled" && (
                        <button type="button" onClick={() => onEnableMemory(mem.memoryId)}>Re-enable</button>
                      )}
                      <Confirmation
                        title="Delete memory permanently?"
                        trigger="Delete"
                        confirm="Delete permanently"
                        onConfirm={() => onDeleteMemory(mem.memoryId)}
                      >
                        Deleted memory content is purged from search indexes and cannot be restored from history.
                      </Confirmation>
                    </div>
                  </li>
                ))}
              </ItemList>
            )}
          </section>
        </div>
      </section>
    </WorkspaceShell>
  );
}
