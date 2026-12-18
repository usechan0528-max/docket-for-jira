import React, { useEffect, useState } from "react";
import { BASE_SKILLS } from "../../src/domain/library/catalog";
import type { SkillExecutionResult, StoredSkillDefinition } from "../../src/domain/skills/types";
import {
  AccessError,
  ItemList,
  StatusNote,
  type Density
} from "../components/Workspace";
import { SkillsView } from "./SkillsView";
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
  const [lastRun, setLastRun] = useState<SkillExecutionResult | null>(null);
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

  if (status === "loading") return <p role="status">Loading Skill Library…</p>;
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
        onSaveDraft={async ({ name, kind }) => {
          setValidationError(null);
          try {
            const draft = await client.saveSkill({
              name,
              kind,
              steps: [
                { id: "step-1", type: "Retrieve", label: "Collect permitted Jira evidence" },
                { id: "step-2", type: "Analyze", label: `Run ${name}` },
                { id: "step-3", type: "Output", label: "Return cited findings" }
              ]
            });
            setStoredSkills((prev) => [draft, ...prev.filter((s) => s.skillId !== draft.skillId)]);
            setSelectedSkillId(draft.skillId);
            setNotice(`Saved draft skill "${draft.name}" (v${draft.version}).`);
          } catch (err) {
            setValidationError(err instanceof Error ? err.message : "Skill validation failed.");
          }
        }}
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
                        const pub = await client.publishSkill(sk.skillId, sk.version);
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
                    disabled={sk.status !== "Active"}
                    onClick={async () => {
                      const res = await client.runSkill(sk.skillId, {});
                      setLastRun(res);
                      setNotice(`Local preview only. Status: ${res.status}.`);
                    }}
                  >
                    Run skill preview
                  </button>
                </div>
              </li>
            ))}
          </ItemList>
        )}

        {lastRun && (
          <div className="studio-preview-box" role="status">
            <strong>Last run ({lastRun.rootTaskId}):</strong> {lastRun.status} · Executed steps:{" "}
            {lastRun.executedStepIds.join(", ") || "none"}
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
                const imported = await client.importSkill("json", importText);
                setStoredSkills((prev) => [imported, ...prev]);
                setNotice(`Imported "${imported.name}" as inactive Draft.`);
              }}
            >
              Import JSON
            </button>
            <button
              type="button"
              onClick={async () => {
                const imported = await client.importSkill("markdown", importText);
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
    </div>
  );
}
