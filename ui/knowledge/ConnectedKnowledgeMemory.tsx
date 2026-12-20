import { LoadingSkeleton } from "../components/Skeleton";
import React, { useEffect, useState } from "react";
import type { KnowledgeConflict, RetrievedChunk, StoredKnowledgeSource } from "../../src/domain/knowledge/types";
import type { LongTermMemoryEntry, MemoryAgent, MemoryProposal } from "../../src/domain/memory/types";
import { AccessError, ItemList, StatusNote, type Density } from "../components/Workspace";
import { KnowledgeMemoryView } from "./KnowledgeMemoryView";
import { MemoryFinder } from "./MemoryFinder";
import { citationBatches, citationKey } from "./citations";
import { INTAKE_ACCEPT, intakeAccept, readKnowledgeFile, type IntakeSourceType } from "./fileIntake";
import { IntakeSession, canConnect, emptyDraft, type IntakeDraft } from "./intakeSession";
import { registeredPdfParser } from "./pdfText";

// A short, read-only look at what a sectioned file will connect. Text is rendered as plain text only.
function sectionPreview(draft: IntakeDraft): { where: string; text: string }[] {
  if (draft.sections === null) return [];
  try {
    return (JSON.parse(draft.content) as { text: string; locator: Record<string, string | number> }[]).slice(0, 3).map(section => ({
      where: Object.entries(section.locator).map(([key, value]) => `${key} ${value}`).join(" · "),
      text: section.text.length > 160 ? section.text.slice(0, 160) + "…" : section.text
    }));
  } catch {
    return [];
  }
}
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
  const [draft, setDraft] = useState<IntakeDraft>({ ...emptyDraft,
    title: "Release Gate Notes", content: "# QA Gate\nRequire QA report link before release." });
  const openPdf = registeredPdfParser();
  const session = React.useRef<IntakeSession | null>(null);
  session.current ??= new IntakeSession(draft, setDraft,
    // Resolved when a file is read, so a parser registered after the first render is still used.
    (file, type) => readKnowledgeFile(file, type, { openPdf: registeredPdfParser() }));
  const [connecting, setConnecting] = useState(false);
  const { title, content } = draft;
  const preview = sectionPreview(draft);
  const [sourceType, setSourceType] = useState("markdown");
  const [reference,setReference]=useState("");
  const confluenceEnabled=typeof document!=="undefined" && document.documentElement.hasAttribute("data-confluence");
  const remote=/^(jira_|approved_decision|confluence)/.test(sourceType);
  const [referenceMode, setReferenceMode] = useState<"Live" | "Pinned">("Live");
  const [queryText, setQueryText] = useState("");
  const [projectId,setProjectId]=useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [lifetimeDays, setLifetimeDays] = useState(0);
  const [agents, setAgents] = useState<readonly MemoryAgent[]>([{ agentId: "agent-pm", name: "PM agent" }]);
  const [agentId, setAgentId] = useState("agent-pm");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(initialSources ? "ready" : "loading");
  const [notice, setNotice] = useState("");

  async function refresh() {
    setStatus("loading");
    try {
      const [srcList, memState, agentList] = await Promise.all([
        client.listKnowledge(scope),
        scope === "personal" ? client.listMemoryState(projectId || undefined, agentId) : Promise.resolve({ proposals: [], memories: [] }),
        // The agent list is a convenience. Without it the default agent still works.
        scope === "personal" && client.listMemoryAgents ? client.listMemoryAgents().catch(() => undefined) : Promise.resolve(undefined)
      ]);
      if (agentList) setAgents(agentList.agents);
      setSources(srcList);
      setProposals(memState.proposals);
      setMemories([...memState.memories,...("disabled" in memState?memState.disabled ?? []:[])]);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialSources) void refresh();
  }, [scope]);

  if (status === "loading") return <LoadingSkeleton layout="Knowledge">Loading Knowledge &amp; Memory…</LoadingSkeleton>;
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
            // Only the draft currently shown is sent. A pending or failed import leaves nothing to connect.
            const sent = session.current!.current();
            if (connecting || (!remote && !canConnect(sent))) return;
            setConnecting(true);
            const connected = await client.connectKnowledge(scope, {
              sourceType,referenceMode,...(remote?{reference}:{title:sent.title,content:sent.content})
            }).catch(()=>null);
            setConnecting(false);
            if(!connected || connected.syncStatus==="parse_failed")
              return setNotice("Could not connect "+sourceType+". Check access, reference and source format.");
            if (!remote && session.current!.current() === sent) session.current!.connected();
            setSources((prev) => [connected, ...prev.filter((s) => s.sourceId !== connected.sourceId)]);
            setNotice(`Connected "${connected.title}" (${connected.referenceMode}).`);
          }}
        >
          <div className="km-actions">
            {!remote && <><label htmlFor="km-title">Title</label>
            <input id="km-title" type="text" required disabled={draft.busy} value={title}
              onChange={(e) => session.current!.edit({ title: e.currentTarget.value })} /></>}
            <label htmlFor="km-type">Type</label>
            <select id="km-type" value={sourceType} onChange={(e) => { session.current!.changeType(); setReference(""); setSourceType(e.currentTarget.value); }}>
              <option value="jira_issue">Jira issue</option>
              <option value="jira_comment">Jira comment</option>
              <option value="jira_changelog">Jira history</option>
              <option value="confluence" disabled={!confluenceEnabled}>Confluence page (requires page read access)</option>
              <option value="approved_decision">Approved decision</option>
              <option value="pdf">PDF</option>
              <option value="docx">DOCX sections</option>
              <option value="excel">Excel rows</option>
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
          {remote ? <label>Source reference
            <input value={reference} required onChange={e=>setReference(e.currentTarget.value)}
              pattern={sourceType==="confluence"?"[1-9][0-9]{0,18}":undefined}
              placeholder={sourceType==="confluence"?"Confluence page ID":sourceType==="jira_issue"?"PAY-1":sourceType.startsWith("jira_")?"PAY-1:12345":"Decision ID"}/>
            {sourceType==="confluence" && <small>Enter the numeric page ID from the linked Confluence site. Each read checks your access.</small>}
          </label>:<>
            <label htmlFor="km-file">Load from a local file</label>
            <div className="docket-tools knowledge-picker">
              <span className="file-choice">Choose file
              <input title="Choose file" id="km-file" key={sourceType} type="file" accept={intakeAccept(sourceType as IntakeSourceType, { openPdf })}
              aria-describedby="km-file-help km-file-status" onChange={async (e) => {
                const input = e.currentTarget;
                const outcome = await session.current!.select(input.files?.[0], sourceType as IntakeSourceType);
                // A failed file is deselected so the picker never shows a name that was not loaded.
                if (outcome !== "stale") input.value = "";
              }} />
              </span>
              <span>{draft.busy ? "Reading file…" : draft.fileName ?? "No file selected"}</span>
            </div>
            <small id="km-file-help" className="km-muted">
              {sourceType==="pdf" ? (openPdf ? "Accepts .pdf with selectable text (one citation per page) or extracted sections as .json."
                  : "Accepts extracted sections as .json with page numbers. PDF files cannot be read here yet.")
                : sourceType==="docx" ? "Accepts .docx (split by heading) or extracted sections as .json."
                : sourceType==="excel" ? "Accepts .xlsx (one citation per sheet row) or extracted sections as .json."
                : `Accepts ${INTAKE_ACCEPT[sourceType as IntakeSourceType].replaceAll(",", ", ")}.`}
              {" "}Files are read in your browser. Nothing is sent until you connect.
            </small>
            <label htmlFor="km-content">Source content</label>
            {["pdf","docx","excel"].includes(sourceType) && <small className="km-muted">Extracted sections, for example {JSON.stringify([{
              text:"Finding",locator:sourceType==="excel"?{sheet:"Q",row:2}:sourceType==="docx"?{section:"QA"}:{page:1}
            }])}</small>}
            <textarea id="km-content" rows={3} required disabled={draft.busy} value={content}
              onChange={(e) => session.current!.edit({ content: e.currentTarget.value })} />
            <p id="km-file-status" className="km-muted" role="status">{draft.notice}</p>
            {preview.length > 0 && <ItemList label="Loaded sections preview">
              {preview.map((section, i) => <li key={i} className="km-row">
                <span className="docket-scope">{section.where}</span> {section.text}
              </li>)}
              {draft.sections !== null && draft.sections > preview.length &&
                <li className="km-muted">{draft.sections - preview.length} more section(s) will be connected.</li>}
            </ItemList>}
          </>}
          <button className="docket-primary" type="submit" disabled={connecting || (!remote && !canConnect(draft))}>
            {connecting ? "Connecting…" : "Connect source"}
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
              // One entry per source revision, in bounded batches. Anything unanswered is treated as denied.
              const statuses=new Map<string,string>();
              for(const batch of citationBatches(searchResults)){
                const {items}=await client.verifyCitations!("personal",batch);
                if(token!==retrieval.current) return;
                batch.forEach((asked,i)=>{
                  const item=items[i];
                  if(item?.sourceId===asked.sourceId && item.citedRevision===asked.citedRevision)
                    statuses.set(citationKey(asked.sourceId,asked.citedRevision),item.status);
                });
              }
              const checked=searchResults.map(chunk=>statuses.get(citationKey(chunk.sourceId,chunk.revision)) ?? "denied");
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
                {client.openKnowledge && !stale.includes(chunk.chunkId) && <button type="button" onClick={async()=>{
                  const token=++retrieval.current;
                  setSearchResults([]);
                  setConflicts([]);
                  const current=await client.openKnowledge!(chunk.sourceId,chunk.chunkId,chunk.revision).catch(()=>null);
                  if(token!==retrieval.current) return;
                  if(current){
                    setSearchResults([current]);
                    setNotice("Source verified · "+current.sourceType+" · "+JSON.stringify(current.locator));
                  } else {
                    setSources(prev=>prev.filter(s=>s.sourceId!==chunk.sourceId));
                    setNotice("Citation unavailable. Search again.");
                  }
                }}>Open citation</button>}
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
            <div className="select-field"><label htmlFor="memory-agent">Agent</label>
            <select id="memory-agent" value={agentId} onChange={e=>{setAgentId(e.target.value);setMemories([]);}}>
              {agents.map(agent=><option key={agent.agentId} value={agent.agentId}>{agent.name}</option>)}
            </select></div>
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
                const prop = await client.proposeMemory(agentId, memoryDraft.trim()).catch(()=>null);
                if (!prop) return setNotice("Memory proposal unavailable. Reload and check the agent.");
                setProposals((prev) => [prop, ...prev]);
                setMemoryDraft("");
                setNotice("Memory proposal created. Review and approve below before saving.");
              }}
            >
              Preview memory
            </button>
            <label htmlFor="memory-lifetime">Keep an approved memory for</label>
            <select id="memory-lifetime" value={lifetimeDays} onChange={e => setLifetimeDays(Number(e.currentTarget.value))}>
              <option value={0}>Until I remove it</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
            </select>
            <span className="studio-muted">After that it stops applying and its text is removed.</span>
          </div>
        </section>
      )}
      {scope === "personal" && <MemoryFinder key={agentId} client={client} agentId={agentId} projectId={projectId} />}

      <KnowledgeMemoryView
        projectId={projectId}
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
            memoryScope==="project_only"?projectId:undefined, lifetimeDays || undefined).catch(()=>null);
          if(!saved) return setNotice(memoryScope==="agent_common"
            ? "Not saved. Agent-common memory cannot contain names, issue keys, links, IDs or quoted source text. Save it for one project instead."
            : "Memory unavailable. Check project access.");
          setProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
          if (saved.agentId === agentId) setMemories((prev) => [saved, ...prev]);
          setNotice(`Approved memory (${memoryScope}).`);
        }}
        onRejectProposal={async (proposalId) => {
          await client.decideMemory(proposalId, "reject");
          setProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
          setNotice("Proposal rejected (30-day cooldown active).");
        }}
        onEditMemory={client.editMemory?async(mem,text)=>{
          if(!text || text===mem.text) return;
          const saved=await client.editMemory!(mem.memoryId,text,mem.version).catch(()=>null);
          if(!saved) {
            setMemories([]);
            return setNotice("Edit unavailable. Reload memories and check access.");
          }
          setMemories(prev=>prev.map(m=>m.memoryId===saved.memoryId?saved:m));
          setNotice("Memory updated.");
        }:undefined}
        onDisableMemory={async (memoryId) => {
          await client.disableMemory(memoryId);
          setMemories((prev) => prev.map((m) => (m.memoryId === memoryId ? { ...m, status: "Disabled", text:null } : m)));
        }}
        onEnableMemory={client.enableMemory?async(memoryId)=>{
          const saved=await client.enableMemory!(memoryId).catch(()=>null);
          if(!saved) return setNotice("Re-enable unavailable. Check project access.");
          setMemories(prev=>prev.map(m=>m.memoryId===memoryId?saved:m));
          setNotice("Memory re-enabled.");
        }:undefined}
        agentNames={Object.fromEntries(agents.map(agent=>[agent.agentId,agent.name]))}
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
