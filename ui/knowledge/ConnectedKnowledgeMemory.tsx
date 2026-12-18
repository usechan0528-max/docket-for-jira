import React, { useEffect, useState } from "react";
import type { KnowledgeConflict, RetrievedChunk, StoredKnowledgeSource } from "../../src/domain/knowledge/types";
import type { LongTermMemoryEntry, MemoryProposal } from "../../src/domain/memory/types";
import { AccessError, ItemList, StatusNote, type Density } from "../components/Workspace";
import { KnowledgeMemoryView } from "./KnowledgeMemoryView";
import type { TrackCBridgeClient } from "../studio/trackCClient";

export interface ConnectedKnowledgeMemoryProps {
  readonly scope: "personal" | "shared";
  readonly density: Density;
  readonly client: TrackCBridgeClient;
  readonly initialSources?: readonly StoredKnowledgeSource[];
  readonly initialProposals?: readonly MemoryProposal[];
  readonly initialMemories?: readonly LongTermMemoryEntry[];
}

export function ConnectedKnowledgeMemory({
  scope,
  density,
  client,
  initialSources,
  initialProposals,
  initialMemories
}: ConnectedKnowledgeMemoryProps) {
  const [sources, setSources] = useState<readonly StoredKnowledgeSource[]>(initialSources ?? []);
  const [proposals, setProposals] = useState<readonly MemoryProposal[]>(initialProposals ?? []);
  const [memories, setMemories] = useState<readonly LongTermMemoryEntry[]>(initialMemories ?? []);
  const [conflicts, setConflicts] = useState<readonly KnowledgeConflict[]>([]);
  const retrieval = React.useRef(0);
  const [stale, setStale] = useState<readonly string[]>([]);
  const [searchResults, setSearchResults] = useState<readonly RetrievedChunk[]>([]);
  const [runWithoutMemory, setRunWithoutMemory] = useState(false);
  const [title, setTitle] = useState("Release Gate Notes");
  const [sourceType, setSourceType] = useState("markdown");
  const [referenceMode, setReferenceMode] = useState<"Live" | "Pinned">("Live");
  const [content, setContent] = useState("# QA Gate\nRequire QA report link before release.");
  const [queryText, setQueryText] = useState("");
  const [projectId,setProjectId]=useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(initialSources ? "ready" : "loading");
  const [notice, setNotice] = useState("");

  async function refresh() {
    setStatus("loading");
    try {
      const [srcList, memState] = await Promise.all([
        client.listKnowledge(scope),
        scope === "personal" ? client.listMemoryState(projectId || undefined) : Promise.resolve({ proposals: [], memories: [] })
      ]);
      setSources(srcList);
      setProposals(memState.proposals);
      setMemories(memState.memories);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialSources) void refresh();
  }, [scope]);

  if (status === "loading") return <p role="status">Loading Knowledge &amp; Memory…</p>;
  if (status === "error") return <AccessError onRetry={() => void refresh()} />;

  return (
    <div className="km-connected">
      {notice && <StatusNote title="Knowledge &amp; Memory">{notice}</StatusNote>}

      <section className="km-panel" aria-label="Connect knowledge source and search">
        <h3>Connect Knowledge &amp; Search</h3>
        <form
          className="km-row"
          onSubmit={async (e) => {
            e.preventDefault();
            const connected = await client.connectKnowledge(scope, {
              title,
              sourceType,
              referenceMode,
              content
            });
            setSources((prev) => [connected, ...prev.filter((s) => s.sourceId !== connected.sourceId)]);
            setNotice(`Connected "${connected.title}" (${connected.referenceMode}).`);
          }}
        >
          <div className="km-actions">
            <label htmlFor="km-title">Title</label>
            <input id="km-title" type="text" required value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
            <label htmlFor="km-type">Type</label>
            <select id="km-type" value={sourceType} onChange={(e) => setSourceType(e.currentTarget.value)}>
              <option value="markdown">Markdown</option>
              <option value="txt">TXT</option>
              <option value="csv">CSV</option>
              <option value="user_authored">User authored</option>
            </select>
            <label htmlFor="km-ref-mode">Reference</label>
            <select
              id="km-ref-mode"
              value={referenceMode}
              onChange={(e) => setReferenceMode(e.currentTarget.value as "Live" | "Pinned")}
            >
              <option value="Live">Live</option>
              <option value="Pinned">Pinned</option>
            </select>
          </div>
          <label htmlFor="km-content">Source content</label>
          <textarea id="km-content" rows={3} value={content} onChange={(e) => setContent(e.currentTarget.value)} />
          <button className="docket-primary" type="submit">
            Connect source
          </button>
        </form>

        <div className="docket-fields">
          <label htmlFor="km-search">Search connected sources</label>
          <input
            id="km-search"
            type="text"
            value={queryText}
            placeholder="QA release"
            onChange={(e) => setQueryText(e.currentTarget.value)}
          />
          <button
            type="button"
            onClick={async () => {
              const token=++retrieval.current;
              setConflicts([]);
              setSearchResults([]);
              setStale([]);
              try {
                const res = await client.searchKnowledge(scope,queryText.split(/\s+/).filter(Boolean));
                if(token!==retrieval.current) return;
                setSearchResults(res.chunks);
                setConflicts(res.conflicts);
                setNotice(`Found ${res.chunks.length} accessible chunk(s).`);
              } catch { if(token===retrieval.current) setNotice("Search unavailable."); }
            }}
          >
            Search
          </button>
        </div>

        {scope==="personal" && client.verifyCitations && searchResults.length>0 && (
          <button type="button" onClick={async()=>{
            const token=++retrieval.current;
            setSearchResults([]);
            setConflicts([]);
            setStale([]);
            try {
              const {items}=await client.verifyCitations!("personal",searchResults.map(chunk=>({
                sourceId:chunk.sourceId,citedRevision:chunk.revision
              })));
              if(token!==retrieval.current) return;
              const checked=searchResults.map((chunk,i)=>{
                const item=items[i];
                return item?.sourceId===chunk.sourceId && item.citedRevision===chunk.revision ? item.status : "denied";
              });
              setSearchResults(searchResults.filter((_,i)=>checked[i]==="valid" || checked[i]==="stale"));
              setStale(searchResults.filter((_,i)=>checked[i]==="stale").map(chunk=>chunk.chunkId));
              setNotice("Citations checked. Inaccessible results have been removed.");
            } catch { if(token===retrieval.current) setNotice("Could not verify citations. Search again."); }
          }}>Verify citations</button>
        )}
        {searchResults.length > 0 && (
          <ItemList label="Retrieved evidence chunks">
            {searchResults.map((chunk) => (
              <li key={chunk.chunkId} className="km-row">
                <strong>
                  {chunk.sourceTitle} ({chunk.revision})
                </strong>
                {stale.includes(chunk.chunkId) ?
                  <span className="docket-scope">Stale citation. Search again.</span> : <p>{chunk.quote}</p>}
                {chunk.containsDirectivePattern && (
                  <span className="docket-scope">Untrusted directive quarantined as quote</span>
                )}
              </li>
            ))}
          </ItemList>
        )}
      </section>

      {scope === "personal" && (
        <section className="km-panel" aria-label="Propose direct memory">
          <h3>Propose Long-Term Memory (/remember)</h3>
          <div className="docket-fields">
            <label htmlFor="memory-project">Project ID for project memory</label>
            <input id="memory-project" value={projectId} onChange={e=>{setProjectId(e.target.value);setMemories([]);}}/>
            <button type="button" onClick={()=>void refresh()}>Load memories</button>
            <label htmlFor="km-mem-draft">Preference to remember</label>
            <input
              id="km-mem-draft"
              type="text"
              value={memoryDraft}
              placeholder="Lead release summaries with 3 evidence bullets"
              onChange={(e) => setMemoryDraft(e.currentTarget.value)}
            />
            <button
              type="button"
              onClick={async () => {
                if (!memoryDraft.trim()) return;
                const prop = await client.proposeMemory("agent-pm", memoryDraft.trim());
                setProposals((prev) => [prop, ...prev]);
                setMemoryDraft("");
                setNotice("Memory proposal created. Review and approve below before saving.");
              }}
            >
              Preview memory
            </button>
          </div>
        </section>
      )}

      <KnowledgeMemoryView
        scopeLabel={scope === "personal" ? "Personal · Knowledge & Memory" : "Project · Shared Knowledge"}
        density={density}
        sources={sources}
        conflicts={conflicts}
        proposals={proposals}
        memories={runWithoutMemory ? [] : memories}
        runWithoutMemory={runWithoutMemory}
        onToggleRunWithoutMemory={() => setRunWithoutMemory((prev) => !prev)}
        onApproveProposal={async (proposalId, memoryScope) => {
          if(memoryScope==="project_only" && !/^[1-9]\d*$/.test(projectId)) return setNotice("Enter a project ID first.");
          const saved = await client.decideMemory(proposalId, "approve", memoryScope,
            memoryScope==="project_only"?projectId:undefined).catch(()=>null);
          if(!saved) return setNotice("Memory unavailable. Check project access.");
          setProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
          if (saved) setMemories((prev) => [saved, ...prev]);
          setNotice(`Approved memory (${memoryScope}).`);
        }}
        onRejectProposal={async (proposalId) => {
          await client.decideMemory(proposalId, "reject");
          setProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
          setNotice("Proposal rejected (30-day cooldown active).");
        }}
        onDisableMemory={async (memoryId) => {
          await client.disableMemory(memoryId);
          setMemories((prev) => prev.map((m) => (m.memoryId === memoryId ? { ...m, status: "Disabled" } : m)));
        }}
        onDeleteMemory={async (memoryId) => {
          await client.deleteMemory(memoryId);
          setMemories((prev) => prev.filter((m) => m.memoryId !== memoryId));
          setNotice("Memory permanently purged.");
        }}
        onDisconnectSource={async (sourceId) => {
          ++retrieval.current;
          setConflicts([]);
          setSearchResults([]);
          await client.disconnectKnowledge(scope, sourceId, true);
          setSources((prev) => prev.filter((s) => s.sourceId !== sourceId));
          ++retrieval.current;
          setConflicts([]);
          setSearchResults([]);
          setNotice("Source disconnected and revoked from retrieval.");
        }}
      />
    </div>
  );
}
