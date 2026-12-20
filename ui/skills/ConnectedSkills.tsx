import { LoadingSkeleton } from "../components/Skeleton";
import React, { useEffect, useState } from "react";
import { BASE_SKILLS } from "../../src/domain/library/catalog";
import type {SkillDraft,SkillPreview} from "../studio/trackCClient";
import type { StoredSkillDefinition } from "../../src/domain/skills/types";
import {
  AccessError,
  ItemList,
  StatusNote,
  type Density
} from "../components/Workspace";
import {SkillEvidence} from "./SkillEvidence";
import type {EvidenceSource} from "../studio/trackCClient";
import { SkillsView } from "./SkillsView";
import { SkillJourneys } from "./SkillJourneys";
import type { TrackCBridgeClient } from "../studio/trackCClient";

export interface ConnectedSkillsProps {
  readonly density: Density;
  readonly client: TrackCBridgeClient;
  readonly initialSkills?: readonly StoredSkillDefinition[];
}

/**
 * Live connected Skill Library, Builder, Runner, and JSON / SKILL.md Exchange view.
 */
export function ConnectedSkills({ density, client, initialSkills }: ConnectedSkillsProps) {
  const [storedSkills, setStoredSkills] = useState<readonly StoredSkillDefinition[]>(initialSkills ?? []);
  const [selectedSkillId, setSelectedSkillId] = useState<string>(initialSkills?.[0]?.skillId ?? "");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [sources,setSources]=useState<EvidenceSource[]>([]);
  useEffect(()=>{
    let active=true;
    client.evidenceSources?.().then(items=>{if(active && Array.isArray(items)) setSources(items);}).catch(()=>{});
    return ()=>{active=false;};
  },[client]);
  const [lastRun, setLastRun] = useState<SkillPreview | null>(null);
  const [origin,setOrigin]=useState("manual");
  const [source,setSource]=useState("Review the weekly release.");
  const [output,setOutput]=useState("{{project}} · {{period}} · {{priority}} · {{format}}");
  const [inputs,setInputs]=useState({project:"PAY",period:"This week",priority:"P1",format:"Table"});
  function draftFor(name:string,kind:SkillDraft["kind"]):SkillDraft{
    return {name,kind,origin,...(origin==="manual"?{}:{source}),steps:[
      {id:"step-1",type:"Retrieve",label:"Collect permitted Jira evidence"},
      {id:"step-2",type:"Analyze",label:"Run "+name},
      {id:"step-3",type:"Output",label:output}
    ]};
  }
  // A draft is saved only after its inputs, permissions and expected output were previewed as they are now.
  const [previewed,setPreviewed]=useState<string|null>(null);
  const previewKey=(name:string,kind:SkillDraft["kind"])=>JSON.stringify([draftFor(name,kind),inputs]);
  function reviewed(name:string,kind:SkillDraft["kind"]){
    if(!client.previewDraft || previewed===previewKey(name,kind)) return true;
    setValidationError("Preview the draft first to check its inputs, permissions and expected output. Then save.");
    return false;
  }
  const [exportedText, setExportedText] = useState<string>("");
  const [importText, setImportText] = useState<string>("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(initialSkills ? "ready" : "loading");
  const [notice, setNotice] = useState<string>("");

  async function refresh() {
    setStatus("loading");
    try {
      const list = await client.listSkills();
      setStoredSkills(list);
      if (!selectedSkillId && list[0]) setSelectedSkillId(list[0].skillId);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialSkills) void refresh();
  }, []);

  if (status === "loading") return <LoadingSkeleton layout="Skills">Loading Skill Library…</LoadingSkeleton>;
  if (status === "error") return <AccessError onRetry={() => void refresh()} />;

  const selected = storedSkills.find((s) => s.skillId === selectedSkillId);

  return (
    <div className="skills-connected">
      {notice && <StatusNote title="Skill status">{notice}</StatusNote>}

      <SkillsView
        scopeLabel="Personal · Skill Library & Builder"
        density={density}
        catalogOnly={false}
        skills={BASE_SKILLS}
        validationError={validationError}
        builderFields={<>
          <label>Build from
            <select value={origin} onChange={e=>{setOrigin(e.currentTarget.value);setLastRun(null);}}>
              <option value="manual">Manual steps</option>
              <option value="natural_language">Natural language</option>
              <option value="completed_task">Completed task steps</option>
              <option value="pattern">Repeated procedure</option>
            </select>
          </label>
          {origin!=="manual" && <label>{origin==="natural_language"?"Describe the procedure":"Paste examples, one step per line"}
            <textarea required value={source} onChange={e=>{setSource(e.currentTarget.value);setLastRun(null);}}/>
          </label>}
          <label>Output template
            <input value={output} required onChange={e=>{setOutput(e.currentTarget.value);setLastRun(null);}}/>
          </label>
          <div className="skills-actions">{Object.entries(inputs).map(([key,value])=>
            <label key={key}>{key}
              <input required value={value} onChange={e=>{setInputs({...inputs,[key]:e.currentTarget.value});setLastRun(null);}}/>
            </label>)}
          </div>
        </>}
        onPreviewDraft={client.previewDraft?async({name,kind})=>{
          setLastRun(null);
          setPreviewed(null);
          setValidationError(null);
          const key=previewKey(name,kind);
          try {
            setLastRun(await client.previewDraft!(draftFor(name,kind),inputs));
            setPreviewed(key);
          }
          catch {setValidationError("Review the draft and preview inputs.");}
        }:undefined}
        onSaveDraft={async ({ name, kind }) => {
          setValidationError(null);
          if (!reviewed(name,kind)) return;
          try {
            const draft = await client.saveSkill(draftFor(name,kind));
            setStoredSkills((prev) => [draft, ...prev.filter((s) => s.skillId !== draft.skillId)]);
            setSelectedSkillId(draft.skillId);
            setNotice(`Saved draft skill "${draft.name}" (v${draft.version}).`);
          } catch {
            setValidationError("Could not save this skill. Review the steps and try again.");
          }
        }}
        saveVersionLabel={selected ? `Save as v${selected.version + 1} of "${selected.name}"` : undefined}
        onSaveVersion={client.updateSkill && selected ? async ({ name, kind }) => {
          setValidationError(null);
          if (!reviewed(name,kind)) return;
          try {
            const next = await client.updateSkill!(selected.skillId, selected.version, draftFor(name,kind));
            setStoredSkills((prev) => prev.map((s) => (s.skillId === next.skillId ? next : s)));
            setNotice(`Saved v${next.version} of "${next.name}" as a draft. ${next.publishedVersion
              ? `v${next.publishedVersion} stays in use until you publish it.` : "Publish it to use it."}`);
          } catch {
            setValidationError("Could not save this version. Reload the list and try again.");
          }
        } : undefined}
        onExportJson={async () => {
          if (!selected) return setNotice("Select a saved skill to export.");
          const json = await client.exportSkill(selected.skillId, "json");
          setExportedText(json);
          setNotice(`Exported "${selected.name}" as sanitized JSON.`);
        }}
        onExportMarkdown={async () => {
          if (!selected) return setNotice("Select a saved skill to export.");
          const md = await client.exportSkill(selected.skillId, "markdown");
          setExportedText(md);
          setNotice(`Exported "${selected.name}" as SKILL.md.`);
        }}
      />

      <section className="skills-panel" aria-label="Saved skills and guarded execution">
        <h3>Saved Skills &amp; Execution ({storedSkills.length})</h3>
        {storedSkills.length === 0 ? (
          <StatusNote title="No custom skills saved">
            Create a skill draft above or import a JSON / SKILL.md definition.
          </StatusNote>
        ) : (
          <ItemList label="Saved skills">
            {storedSkills.map((sk) => (
              <li key={sk.skillId} className="skills-row">
                <div className="skills-header">
                  <strong>{sk.name}</strong>
                  <span className="docket-scope">
                    {sk.kind} · v{sk.version} · {sk.status}
                    {sk.status === "Draft" && sk.publishedVersion ? ` · v${sk.publishedVersion} in use` : ""}
                    {sk.requiresOwnerReview ? " · Needs your review" : ""}
                    {sk.skillId === selectedSkillId ? " · Selected" : ""}
                  </span>
                </div>
                <div className="skills-actions">
                  <button type="button" onClick={() => setSelectedSkillId(sk.skillId)}>
                    Select
                  </button>
                  {sk.status === "Draft" && (
                    <button
                      type="button"
                      onClick={async () => {
                        const pub = await client.publishSkill(sk.skillId, sk.version).catch(() => null);
                        if (!pub) return setNotice("Could not publish. Reload the list and try again.");
                        setStoredSkills((prev) =>
                          prev.map((item) => (item.skillId === pub.skillId ? pub : item))
                        );
                        setNotice(`Published skill "${pub.name}" v${pub.version}.`);
                      }}
                    >
                      Publish skill
                    </button>
                  )}
                  <button
                    className="docket-primary"
                    type="button"
                    disabled={sk.status !== "Active" && sk.status !== "Draft"}
                    onClick={async () => {
                      setLastRun(null);
                      const res = await client.runSkill(sk.skillId, inputs).catch(()=>null);
                      if(!res) return setNotice("Review the skill and preview inputs.");
                      setLastRun(res);
                      setNotice(`Local preview only. Status: ${res.status}.`);
                    }}
                  >
                    Run skill preview
                  </button>
                </div>
                {sk.status==="Active" && sk.kind!=="Action" && sk.skillId===selectedSkillId && sources.length>0 &&
                  client.reviewEvidence && client.runEvidence &&
                  <SkillEvidence key={JSON.stringify([sk.version,inputs])} skillId={sk.skillId} version={sk.version}
                    inputs={inputs} sources={sources} review={client.reviewEvidence} run={client.runEvidence}/>}

              </li>
            ))}
          </ItemList>
        )}

        {lastRun && (
          <div className="studio-preview-box" role="status">
            <strong>Last run ({lastRun.rootTaskId}):</strong> {lastRun.status} · Executed steps:{" "}
            {lastRun.executedStepIds.join(", ") || "none"}
            {lastRun.expectedOutput && <p>Expected output · {lastRun.expectedOutput}</p>}
            {lastRun.requiredPermissions && <p>Required permissions · {lastRun.requiredPermissions.join(", ") || "None"}</p>}
          </div>
        )}

        <div className="skills-form">
          <label htmlFor="skill-import-text">Import JSON or SKILL.md (lands as inactive Draft)</label>
          <textarea
            id="skill-import-text"
            rows={4}
            value={importText}
            onChange={(e) => setImportText(e.currentTarget.value)}
          />
          <div className="skills-actions">
            <button
              type="button"
              onClick={async () => {
                const imported = await client.importSkill("json", importText).catch(() => null);
                if (!imported) return setNotice("Could not import. Check that the text is a valid skill JSON.");
                setStoredSkills((prev) => [imported, ...prev]);
                setNotice(`Imported "${imported.name}" as inactive Draft.`);
              }}
            >
              Import JSON
            </button>
            <button
              type="button"
              onClick={async () => {
                const imported = await client.importSkill("markdown", importText).catch(() => null);
                if (!imported) return setNotice("Could not import. Check that the text is a valid SKILL.md.");
                setStoredSkills((prev) => [imported, ...prev]);
                setNotice(`Imported "${imported.name}" from SKILL.md as inactive Draft.`);
              }}
            >
              Import SKILL.md
            </button>
          </div>
          {exportedText && (
            <pre aria-label="Exported skill output">{exportedText}</pre>
          )}
        </div>
      </section>

      <SkillJourneys
        client={client}
        skills={storedSkills}
        announce={setNotice}
        onSkillSaved={(skill) => setStoredSkills((prev) => [skill, ...prev.filter((s) => s.skillId !== skill.skillId)])}
        onSkillRemoved={(skillId) => {
          setStoredSkills((prev) => prev.filter((s) => s.skillId !== skillId));
          if (skillId === selectedSkillId) setSelectedSkillId("");
        }}
      />
    </div>
  );
}
