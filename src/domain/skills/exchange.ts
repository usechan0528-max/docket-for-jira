import type { LibraryScope, SkillKind } from "../library/types.js";
import type {
  SkillInputField,
  SkillOutputField,
  SkillStepBlock,
  StoredSkillDefinition
} from "./types.js";
import { SkillDomainError } from "./types.js";
import { validateSkill } from "./validator.js";

export interface PortableSkillPayload {
  readonly schemaVersion: "docket.skill.v1";
  readonly name: string;
  readonly description: string;
  readonly kind: SkillKind;
  readonly inputs: readonly SkillInputField[];
  readonly outputs: readonly SkillOutputField[];
  readonly steps: readonly SkillStepBlock[];
}

/**
 * Allowlist-only JSON serializer for skills. Strips secrets, auth grants,
 * runtime histories, and execution permissions.
 */
export function exportSkillToJson(source: Record<string, unknown>): string {
  const kind: SkillKind =
    source["kind"] === "Instruction" || source["kind"] === "Action" || source["kind"] === "Workflow"
      ? source["kind"]
      : "Instruction";
  const payload: PortableSkillPayload = {
    schemaVersion: "docket.skill.v1",
    name: typeof source["name"] === "string" ? source["name"].trim() : "Imported Skill",
    description: typeof source["description"] === "string" ? source["description"] : "",
    kind,
    inputs: Array.isArray(source["inputs"]) ? (source["inputs"] as SkillInputField[]) : [],
    outputs: Array.isArray(source["outputs"]) ? (source["outputs"] as SkillOutputField[]) : [],
    steps: Array.isArray(source["steps"]) ? (source["steps"] as SkillStepBlock[]) : []
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Imports a skill from JSON into an inactive Draft that requires explicit review and activation.
 */
export function importSkillFromJson(
  rawJson: string,
  targetScope: LibraryScope,
  options?: { readonly nowIso?: string; readonly skillId?: string }
): StoredSkillDefinition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new SkillDomainError("INVALID_INPUT", "Invalid skill JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SkillDomainError("INVALID_INPUT", "Skill JSON must be an object.");
  }
  const rec = parsed as Record<string, unknown>;
  const now = options?.nowIso ?? new Date().toISOString();
  const kind: SkillKind =
    rec["kind"] === "Instruction" || rec["kind"] === "Action" || rec["kind"] === "Workflow"
      ? rec["kind"]
      : "Instruction";
  const name = typeof rec["name"] === "string" && rec["name"].trim() ? rec["name"].trim() : "Imported Skill";
  const skillId = options?.skillId ?? `skill-import-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const inputs = Array.isArray(rec["inputs"]) ? (rec["inputs"] as SkillInputField[]) : [];
  const outputs = Array.isArray(rec["outputs"]) ? (rec["outputs"] as SkillOutputField[]) : [];
  const steps = Array.isArray(rec["steps"]) ? (rec["steps"] as SkillStepBlock[]) : [];

  const check = validateSkill({ skillId, name, kind, inputs, outputs, steps });
  if (!check.ok) {
    throw new SkillDomainError(check.code ?? "INVALID_INPUT", check.message ?? "Imported skill is invalid.");
  }

  return {
    skillId,
    name,
    description: typeof rec["description"] === "string" ? rec["description"] : "",
    kind,
    inputs,
    outputs,
    steps,
    scope: targetScope,
    version: 1,
    publishedVersion: null,
    status: "Draft",
    requiresOwnerReview: true,
    executionGrantsApplied: false,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * Exports a portable SKILL.md document with YAML frontmatter and structured step list.
 */
export function exportSkillToMarkdown(skill: StoredSkillDefinition): string {
  const lines: string[] = [
    "---",
    `name: ${skill.name}`,
    `kind: ${skill.kind}`,
    `description: ${skill.description ?? ""}`,
    "---",
    "",
    `# ${skill.name}`,
    "",
    "## Steps"
  ];
  for (const step of skill.steps) {
    lines.push(`- [${step.type}] ${step.label}`);
  }
  return lines.join("\n");
}

/**
 * Parses a SKILL.md document into an inactive Draft skill definition.
 */
export function importSkillFromMarkdown(
  markdown: string,
  targetScope: LibraryScope,
  options?: { readonly nowIso?: string; readonly skillId?: string }
): StoredSkillDefinition {
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let name = "Imported Markdown Skill";
  let kind: SkillKind = "Instruction";
  let description = "";

  if (fmMatch && fmMatch[1]) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx === -1) {
        continue;
      }
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key === "name" && val) {
        name = val;
      } else if (key === "kind" && (val === "Instruction" || val === "Action" || val === "Workflow")) {
        kind = val;
      } else if (key === "description") {
        description = val;
      }
    }
  }

  const steps: SkillStepBlock[] = [];
  const stepRegex = /^-\s+\[([^\]]+)\]\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = stepRegex.exec(markdown)) !== null) {
    idx += 1;
    const blockType = (match[1] ?? "Analyze").trim() as SkillStepBlock["type"];
    const label = (match[2] ?? "").trim();
    steps.push({ id: `md-step-${idx}`, type: blockType, label });
  }
  if (steps.length === 0) {
    steps.push({ id: "md-step-1", type: "Analyze", label: "Execute imported instructions" });
  }

  const now = options?.nowIso ?? new Date().toISOString();
  const skillId = options?.skillId ?? `skill-md-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const check = validateSkill({ skillId, name, kind, inputs: [], outputs: [], steps });
  if (!check.ok) {
    throw new SkillDomainError(check.code ?? "INVALID_INPUT", check.message ?? "Invalid SKILL.md content.");
  }

  return {
    skillId,
    name,
    description,
    kind,
    inputs: [],
    outputs: [{ name: "result", type: "text" }],
    steps,
    scope: targetScope,
    version: 1,
    publishedVersion: null,
    status: "Draft",
    requiresOwnerReview: true,
    executionGrantsApplied: false,
    createdAt: now,
    updatedAt: now
  };
}
