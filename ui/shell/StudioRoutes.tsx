import React, { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ALL_ROLES, BASE_SKILLS, TEAM_TEMPLATES } from "../../src/domain/library/catalog";
import { SLASH_COMMANDS } from "../../src/domain/overview";
import { planCoaching } from "../../src/domain/coach";
import type { PlaygroundPreviewResult } from "../../src/domain/playground/types";
import { AccessError, StatusNote, type Density } from "../components/Workspace";
import { StudioView } from "../studio/StudioView";
import { SkillsView } from "../skills/SkillsView";
import { KnowledgeMemoryView } from "../knowledge/KnowledgeMemoryView";
import { CoachView } from "../coach/CoachView";
import { OverviewView } from "../overview/OverviewView";

type Props = {
  scope: "personal" | "shared";
  density: Density;
  page: "Studio" | "Skills" | "Knowledge" | "Coach" | "Overview";
};
type Operation = "studio.list" | "studio.save" | "studio.publish" | "studio.preview" | "skills.validate";

export async function callStudio(name: Operation, input: Record<string, unknown> = {}) {
  const { invoke } = await import("@forge/bridge");
  const requestId = crypto.randomUUID();
  const raw = await invoke<unknown>("studio.call", { name, payload: { ...input, requestId } });
  const value = raw && typeof raw === "object" && "body" in raw ? raw.body : raw;
  return z.object({ ok: z.literal(true), requestId: z.literal(requestId), data: z.unknown() }).parse(value).data;
}

const definition = z.object({
  definitionId: z.string().min(1), name: z.string().min(1), kind: z.enum(["agent", "team"]),
  status: z.enum(["Draft", "Active", "Paused", "Archived"]), version: z.number().int().positive(),
  scope: z.object({ scopeType: z.enum(["personal", "shared"]) })
});
type Definition = z.infer<typeof definition>;

export function readDefinitions(data: unknown, scope: Props["scope"]) {
  const { items } = z.object({ items: z.array(definition) }).parse(data);
  if (items.some(item => item.scope.scopeType !== scope)) throw new Error("Unexpected library scope");
  return items;
}

const disabled = () => {};
const borderless = { border: 0, padding: 0, margin: 0, minWidth: 0 };

function Studio({ scope, density }: Props) {
  const [items, setItems] = useState<Definition[]>([]);
  const [selected, select] = useState("");
  const [preview, setPreview] = useState<PlaygroundPreviewResult | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "busy" | "error">("loading");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const busy = useRef(false);
  const target = items.find(item => item.definitionId === selected);

  useEffect(() => {
    let current = true;
    callStudio("studio.list").then(data => {
      if (!current) return;
      setItems(readDefinitions(data, scope));
      setStatus("ready");
    }).catch(() => { if (current) setStatus("error"); });
    return () => { current = false; };
  }, [scope, reload]);

  async function run(name: "studio.save" | "studio.publish" | "studio.preview", input: Record<string, unknown>) {
    if (scope !== "personal" || busy.current || status !== "ready") return;
    if (name !== "studio.save" && !target) return setNotice("Choose a saved definition first.");
    if (name === "studio.publish" && target?.status !== "Draft") return setNotice("Choose a draft to publish.");
    busy.current = true;
    setStatus("busy");
    setPreview(null);
    setNotice("Working…");
    try {
      if (name === "studio.preview" && target) {
        const data = await callStudio(name, { definitionId: target.definitionId, prompt: input.prompt });
        z.object({
          sandboxMode: z.literal(true), definitionId: z.literal(target.definitionId),
          definitionVersion: z.literal(target.version), status: z.literal("completed"),
          simulatedOutput: z.string(), expectedParticipants: z.array(z.object({ roleId: z.string() })),
          usedEvidenceIds: z.array(z.string()), excludedEvidenceCount: z.number(),
          requiredApprovals: z.array(z.object({ action: z.string() })),
          cost: z.object({ actualCostCents: z.number() }), sideEffects: z.object({ operationalWrites: z.literal(0) }),
          versionDiff: z.object({ fromVersion: z.number(), toVersion: z.number(), changedFields: z.array(z.string()) }).nullable()
        }).parse(data);
        setPreview(data as PlaygroundPreviewResult);
        setNotice("Sandbox preview complete.");
      } else {
        const data = await callStudio(name, { ...input, idempotencyKey: crypto.randomUUID() });
        const saved = definition.parse(data);
        if (saved.scope.scopeType !== scope || (name === "studio.publish" && saved.definitionId !== selected)) {
          throw new Error("Unexpected definition");
        }
        setItems(previous => [saved, ...previous.filter(item => item.definitionId !== saved.definitionId)]);
        select(saved.definitionId);
        setNotice(name === "studio.save" ? "New draft saved." : "Version published.");
      }
      setStatus("ready");
    } catch {
      setItems([]);
      select("");
      setNotice("");
      setStatus("error");
    } finally {
      busy.current = false;
    }
  }

  if (status === "loading") return <p role="status">Loading the library…</p>;
  if (status === "error") return <AccessError onRetry={() => { setStatus("loading"); setReload(n => n + 1); }} />;
  if (scope === "shared") return <section>
    <h2>Project library</h2>
    <StatusNote title="Read only">Only definitions available to this project are shown.</StatusNote>
    {items.length ? <ul className="docket-list">{items.map(item =>
      <li key={item.definitionId}>{item.name} · {item.kind} · v{item.version} · {item.status}</li>
    )}</ul> : <p>No shared definitions available.</p>}
  </section>;

  return <fieldset disabled={status === "busy"} style={borderless} aria-busy={status === "busy"}>
    <StatusNote title="Personal library">
      Save draft creates a new definition. Publish and preview use the selected saved version. Deployment is unavailable.
    </StatusNote>
    <div className="docket-fields">
      <label htmlFor="saved-definition">Saved version</label>
      <select id="saved-definition" value={selected} onChange={event => {
        select(event.currentTarget.value); setPreview(null); setNotice("");
      }}>
        <option value="">{items.length ? "Choose a definition" : "No saved definitions"}</option>
        {items.map(item => <option key={item.definitionId} value={item.definitionId}>
          {item.name} · {item.kind} · v{item.version} · {item.status}
        </option>)}
      </select>
      <span role="status">{notice}</span>
    </div>
    <StudioView enableDeploy={false} enableAdvanced={false} density={density} scopeLabel="Personal" roles={ALL_ROLES} teamTemplates={TEAM_TEMPLATES}
      playgroundPreview={preview} onDeploy={disabled}
      onSaveDraft={({kind, name, goal, roleOrTemplateId}) => void run("studio.save", {
        kind, name, goal, ...(kind === "agent" ? {roleId: roleOrTemplateId} : {templateId: roleOrTemplateId})
      })}
      onPublish={() => void run("studio.publish", { definitionId: selected, expectedVersion: target?.version })}
      onRunPreview={prompt => void run("studio.preview", { prompt })} />
  </fieldset>;
}

function Skills({density}: Props) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return <>
    <StatusNote title="Validation only">Include skillId, name, kind, inputs, outputs and steps in your JSON. Saving and export are unavailable.</StatusNote>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const raw = new FormData(event.currentTarget).get("definition");
      setBusy(true);
      setMessage("Checking skill…");
      try {
        const input = z.object({
          name: z.string().trim().min(1), skillId: z.string().trim().min(1),
          kind: z.enum(["Instruction", "Action", "Workflow"]),
          inputs: z.array(z.object({name:z.string(),type:z.string()}).passthrough()),
          outputs: z.array(z.object({name:z.string(),type:z.string()}).passthrough()),
          steps: z.array(z.object({id:z.string(),type:z.string(),label:z.string()}).passthrough()).min(1)
        }).passthrough().parse(JSON.parse(String(raw)));
        const result = z.object({ok:z.boolean(), code:z.string().optional()})
          .parse(await callStudio("skills.validate", {definition:input}));
        setMessage(result.ok ? "Validation passed. Nothing was saved." : "Validation failed. " + (result.code ?? "Check your definition."));
      } catch {
        setMessage("Unable to validate this skill. Check your JSON and access.");
      } finally { setBusy(false); }
    }}>
      <label htmlFor="skill-json">Skill definition (JSON)</label>
      <div className="docket-fields">
        <textarea id="skill-json" name="definition" rows={5} required disabled={busy} maxLength={16000}
          onChange={() => setMessage("")} />
        <button type="submit" disabled={busy}>Validate skill</button>
      </div>
      <p role="status">{message}</p>
    </form>
    <SkillsView catalogOnly density={density} scopeLabel="Personal" skills={BASE_SKILLS}
      onSaveDraft={disabled} onExportJson={disabled} onExportMarkdown={disabled} />
  </>;
}

function Route(props: Props) {
  const {page, scope, density} = props;
  if (page === "Studio") return <Studio {...props} />;
  if (scope === "shared") return <StatusNote title="Unavailable in this project">
    Open Studio to browse the project library.
  </StatusNote>;
  if (page === "Skills") return <Skills {...props} />;
  return <>
    <StatusNote title="Preview only">Live data and actions are unavailable. No settings will change.</StatusNote>
    <fieldset disabled style={borderless}>
      {page === "Knowledge" ? <KnowledgeMemoryView density={density} scopeLabel="Personal preview"
        sources={[]} proposals={[]} memories={[]} onToggleRunWithoutMemory={disabled}
        onApproveProposal={disabled} onRejectProposal={disabled} onDisableMemory={disabled}
        onDeleteMemory={disabled} onDisconnectSource={disabled} />
      : page === "Coach" ? <CoachView density={density} scopeLabel="Personal preview" consentActive={false}
        insights={{status:"not_available", consentVersion:0, metrics:null}} goals={[]}
        coachingPlan={planCoaching({ownerAccountId:"",active:false,consentVersion:0},{sampleIds:[]},[])}
        onToggleConsent={disabled} onFeedback={disabled} onExport={disabled} />
      : <OverviewView overview={{
          viewKind:"personal_workspace", scope:{scopeType:"personal",ownerAccountId:"",installationId:""},
          density:density === "compact" ? "Compact" : "Comfortable",
          widgets:[], navigationLinks:[], commands:SLASH_COMMANDS
        }} onMoveWidget={disabled} onChangeDensity={disabled} onToggleWidget={disabled} onNavigate={disabled} />}
    </fieldset>
  </>;
}

export function StudioRoutes(props: Props) {
  return <Route key={props.scope + props.page} {...props} />;
}
