import { BASE_SKILLS } from "../library/catalog.js";
import type { BaseSkillSpec } from "../library/types.js";
import type { SkillDefinitionInput, SkillStepBlock } from "./types.js";

function buildStepsForBaseSkill(spec: BaseSkillSpec): readonly SkillStepBlock[] {
  if (spec.kind === "Action") {
    return [
      { id: `${spec.id}-in`, type: "Input", label: `Validate inputs for ${spec.name}` },
      { id: `${spec.id}-ret`, type: "Retrieve", label: `Gather permitted Jira evidence for ${spec.name}` },
      { id: `${spec.id}-gen`, type: "Generate", label: `Draft output for ${spec.name}` },
      {
        id: `${spec.id}-appr`,
        type: "Approval",
        label: `Require explicit user confirmation before external action`,
        actionType: "jira_comment"
      },
      { id: `${spec.id}-out`, type: "Output", label: `Return verified draft and citations` }
    ];
  }

  if (spec.kind === "Workflow") {
    return [
      { id: `${spec.id}-in`, type: "Input", label: `Load scoped parameters for ${spec.name}` },
      { id: `${spec.id}-ret`, type: "Retrieve", label: `Collect permitted issues and evidence` },
      { id: `${spec.id}-an`, type: "Analyze", label: spec.description },
      { id: `${spec.id}-rev`, type: "Review", label: `Verify citations and separate facts from inferences` },
      { id: `${spec.id}-out`, type: "Output", label: `Produce structured ${spec.name} output` }
    ];
  }

  return [
    { id: `${spec.id}-ret`, type: "Retrieve", label: `Load permitted context for ${spec.name}` },
    { id: `${spec.id}-an`, type: "Analyze", label: spec.description },
    { id: `${spec.id}-out`, type: "Output", label: `Format ${spec.name} findings with evidence citations` }
  ];
}

export const BASE_SKILL_DEFINITIONS: readonly SkillDefinitionInput[] = Object.freeze(
  BASE_SKILLS.map((spec) =>
    Object.freeze({
      skillId: spec.id,
      name: spec.name,
      description: spec.description,
      kind: spec.kind,
      inputs: Object.freeze([
        Object.freeze({ name: "project", type: "project" as const, required: false, source: "current_context" as const }),
        Object.freeze({ name: "jql", type: "jql" as const, required: false, source: "runtime" as const })
      ]),
      outputs: Object.freeze([
        Object.freeze({ name: "summary", type: "text" as const })
      ]),
      steps: Object.freeze(buildStepsForBaseSkill(spec)),
      requiredPermissions: Object.freeze(
        spec.kind === "Action" ? (["read_analyze", "draft_private"] as const) : (["read_analyze"] as const)
      )
    })
  )
);

const BY_NAME = new Map<string, SkillDefinitionInput>(
  BASE_SKILL_DEFINITIONS.map((def) => [def.name, def])
);

export function getBaseSkillDefinition(name: string): SkillDefinitionInput | undefined {
  return BY_NAME.get(name);
}
