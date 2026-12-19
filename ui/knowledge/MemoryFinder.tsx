import React, { useState } from "react";
import type { LongTermMemoryEntry } from "../../src/domain/memory/types";
import type { TrackCBridgeClient } from "../studio/trackCClient";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ACTION_TEXT = { create: "saved", edit: "edited", disable: "paused", enable: "resumed", delete: "deleted" } as const;

/** One line per memory in any state. Text is shown only while the memory is active. */
export function MemoryHistoryList({ entries }: { readonly entries: readonly LongTermMemoryEntry[] }) {
  if (!entries.length) return <p className="studio-muted">No memory has been saved for this agent.</p>;
  return (
    <ul aria-label="Memory history">
      {entries.map(entry => (
        <li key={entry.memoryId}>
          <strong>{entry.status}</strong>
          {" · "}{entry.memoryScope === "agent_common" ? "every project" : `project ${entry.projectId}`}
          {" · v"}{entry.version}
          {entry.expiresAtMs !== null ? ` · ${entry.status === "Expired" ? "expired" : "expires"} ${day(entry.expiresAtMs)}` : ""}
          {" · "}{entry.text ?? "text removed"}
          <br />
          <span className="studio-muted">
            {(entry.history ?? []).map(step => `${ACTION_TEXT[step.action]} ${day(step.atMs)}`).join(" → ") || `saved ${day(entry.createdAtMs)}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Search an agent's active memory and review everything that was ever saved for it. */
export function MemoryFinder({ client, agentId, projectId, initialHistory }: {
  readonly client: TrackCBridgeClient;
  readonly agentId: string;
  readonly projectId: string;
  readonly initialHistory?: readonly LongTermMemoryEntry[];
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly LongTermMemoryEntry[]>();
  const [history, setHistory] = useState<readonly LongTermMemoryEntry[] | undefined>(initialHistory);
  const [error, setError] = useState("");
  if (!client.searchMemory && !client.listMemoryHistory) return null;
  const project = /^[1-9]\d*$/.test(projectId) ? projectId : undefined;
  return (
    <section className="km-panel" aria-label="Find and review memory">
      <h3>Find &amp; Review Memory</h3>
      {error && <p role="alert" className="docket-error">{error}</p>}
      {client.searchMemory && (
        <form className="docket-fields" onSubmit={async e => {
          e.preventDefault();
          if (!query.trim()) return;
          setError("");
          try { setFound((await client.searchMemory!(query.trim(), project, agentId)).memories); }
          catch { setFound(undefined); setError("Search unavailable. Check the project ID and your access."); }
        }}>
          <label htmlFor="memory-search">Search this agent's active memory</label>
          <input id="memory-search" value={query} maxLength={200} onChange={e => setQuery(e.currentTarget.value)} />
          <button type="submit" disabled={!query.trim()}>Search memory</button>
          <span className="studio-muted">
            {project ? `Searches project ${project} and memory used in every project.` : "Searches memory used in every project. Enter a project ID above to include its memory."}
          </span>
        </form>
      )}
      {found && (found.length
        ? <ul aria-label="Memory search results">{found.map(entry => (
            <li key={entry.memoryId}>{entry.text} <span className="studio-muted">· {entry.memoryScope === "agent_common" ? "every project" : `project ${entry.projectId}`} · v{entry.version}</span></li>
          ))}</ul>
        : <p role="status">No active memory matches.</p>)}
      {client.listMemoryHistory && (
        <>
          <button type="button" onClick={async () => {
            setError("");
            try { setHistory((await client.listMemoryHistory!(agentId)).entries); }
            catch { setHistory(undefined); setError("History unavailable. Reload and check the agent."); }
          }}>Show memory history</button>
          <span className="studio-muted"> Paused, expired and deleted entries are listed without their text. Projects you can no longer open are left out.</span>
          {history && <MemoryHistoryList entries={history} />}
        </>
      )}
    </section>
  );
}
