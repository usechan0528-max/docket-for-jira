import React, { useState } from "react";
import {
  ItemList,
  StatusNote,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { BaseSkillSpec } from "../../src/domain/library/types";
import { SKILL_BLOCK_TYPES } from "../../src/domain/skills/types";
import "./skills.css";

export interface SkillsViewProps {
  readonly scopeLabel: string;
  readonly density: Density;
  readonly catalogOnly?: boolean;
  readonly editorMode?: "Simple" | "Advanced";
  readonly skills: readonly BaseSkillSpec[];
  readonly validationError?: string | null;
  readonly builderFields?:React.ReactNode;
  readonly onPreviewDraft?:(payload:{name:string;kind:"Instruction"|"Action"|"Workflow"})=>void;
  readonly onSaveDraft: (payload: { name: string; kind: "Instruction" | "Action" | "Workflow" }) => void;
  /** Saves the builder as the next version of the selected skill. */
  readonly onSaveVersion?: (payload: { name: string; kind: "Instruction" | "Action" | "Workflow" }) => void;
  readonly saveVersionLabel?: string;
  readonly onExportJson: () => void;
  readonly onExportMarkdown: () => void;
}

export function SkillsView({
  scopeLabel,
  density,
  catalogOnly = false,
  editorMode: initialMode = "Simple",
  skills,
  validationError = null,
  builderFields,
  onPreviewDraft,
  onSaveDraft,
  onSaveVersion,
  saveVersionLabel,
  onExportJson,
  onExportMarkdown
}: SkillsViewProps) {
  const [mode, setMode] = useState<"Simple" | "Advanced">(initialMode);
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [skillName, setSkillName] = useState<string>("Weekly Release Check");
  const [skillKind, setSkillKind] = useState<"Instruction" | "Action" | "Workflow">("Workflow");

  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const filtered = skills.filter(s =>
    (categoryFilter === "ALL" || s.categoryCode === categoryFilter) &&
    [s.name, s.description, s.kind, s.categoryCode].some(field => field.toLowerCase().includes(term))
  );

  return (
    <WorkspaceShell density={density}>
      <section className="skills-layout" aria-label="Skill Library and Builder">
        <header className="skills-header">
          <div>
            <h2>Skill Library ({skills.length})</h2>
            <span className="docket-scope">{scopeLabel}</span>
          </div>
          {!catalogOnly && <div className="skills-actions" role="group" aria-label="Editor mode">
            <button type="button" aria-pressed={mode === "Simple"} onClick={() => setMode("Simple")}>
              Simple
            </button>
            <button type="button" aria-pressed={mode === "Advanced"} onClick={() => setMode("Advanced")}>
              Advanced
            </button>
          </div>}
        </header>

        {validationError && (
          <div className="docket-error" role="alert">
            <p>{validationError}</p>
          </div>
        )}

        <div className={catalogOnly ? undefined : "skills-grid"}>
          <section className="skills-panel" aria-label="Base skills catalog">
            <div className="skills-header">
              <h3>Catalog</h3>
              <div className="select-field"><label htmlFor="skill-category">Category</label>
              <select
                id="skill-category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="ALL">All ({skills.length})</option>
                {["S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08", "S09"].map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select></div>
            </div>
            <input type="search" aria-label="Search skills" placeholder="Search skills by name or purpose"
              value={query} onChange={e => setQuery(e.currentTarget.value)} />
            <p className="skills-muted" role="status">{filtered.length ? `${filtered.length} of ${skills.length} skills` : "No matching skills. Try another keyword or category."}</p>
            <ItemList label="Base skills">
              {filtered.map((skill) => (
                <li key={skill.id} className="skills-row">
                  <div>
                    <strong>{skill.name}</strong>{" "}
                    <span className="docket-scope">
                      {skill.categoryCode} · {skill.kind}
                    </span>
                  </div>
                  <p className="skills-muted">{skill.description}</p>
                </li>
              ))}
            </ItemList>
          </section>

          {!catalogOnly && <section className="skills-panel" aria-label="Skill Builder">
            <h3>Skill Builder</h3>
            <form
              className="skills-form"
              onSubmit={(e) => {
                e.preventDefault();
                onSaveDraft({ name: skillName, kind: skillKind });
              }}
            >
              <div>
                <label htmlFor="builder-skill-name">Skill name</label>
                <input
                  id="builder-skill-name"
                  type="text"
                  required
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="builder-skill-kind">Skill type</label>
                <select
                  id="builder-skill-kind"
                  value={skillKind}
                  onChange={(e) => setSkillKind(e.target.value as "Instruction" | "Action" | "Workflow")}
                >
                  <option value="Instruction">Instruction</option>
                  <option value="Action">Action</option>
                  <option value="Workflow">Workflow</option>
                </select>
              </div>

              {builderFields}
              {mode === "Advanced" && (
                <div aria-label="Allowed step blocks">
                  <p className="skills-muted">
                    Blocks (max 20 steps, nesting depth 3, no cycles or arbitrary code):
                  </p>
                  <div className="skills-blocks">
                    {SKILL_BLOCK_TYPES.map((block) => (
                      <span key={block} className="docket-scope">
                        {block}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <StatusNote title="Safe import and mounting">
                Imported skills start as inactive drafts. Each agent can mount up to 20 skills including deployment overrides.
              </StatusNote>

              <div className="skills-actions">
                {onPreviewDraft && <button type="button" onClick={()=>onPreviewDraft({name:skillName,kind:skillKind})}>
                  Preview draft
                </button>}
                <button className="docket-primary" type="submit">
                  Save draft
                </button>
                {onSaveVersion && <button type="button" onClick={() => onSaveVersion({ name: skillName, kind: skillKind })}>
                  {saveVersionLabel ?? "Save as new version"}
                </button>}
                <button type="button" onClick={onExportJson}>
                  Export JSON
                </button>
                <button type="button" onClick={onExportMarkdown}>
                  Export SKILL.md
                </button>
              </div>
            </form>
          </section>}
        </div>
      </section>
    </WorkspaceShell>
  );
}
