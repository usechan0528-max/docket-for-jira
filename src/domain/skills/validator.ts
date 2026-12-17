import {
  MAX_SKILL_NESTING_DEPTH,
  MAX_SKILL_STEPS,
  SKILL_BLOCK_TYPES,
  type SkillBlockType,
  type SkillDefinitionInput,
  type SkillInputField,
  type SkillStepBlock,
  type SkillValidationBindings,
  type SkillValidationResult
} from "./types.js";

const VALID_BLOCKS: ReadonlySet<string> = new Set(SKILL_BLOCK_TYPES);

const FORBIDDEN_CODE_PATTERNS: readonly RegExp[] = [
  /\beval\s*\(/i,
  /\bnew\s+Function\b/i,
  /\bFunction\s*\(/i,
  /\brequire\s*\(/i,
  /\bimport\s*\(/i,
  /\bchild_process\b/i,
  /\bexecSync\b/i,
  /\bprocess\./i,
  /<\s*script\b/i,
  /\b__proto__\b/i
];

function containsArbitraryCode(text: string | undefined): boolean {
  if (!text) {
    return false;
  }
  return FORBIDDEN_CODE_PATTERNS.some((pattern) => pattern.test(text));
}

function matchesInputType(field: SkillInputField, value: unknown): boolean {
  if (value === undefined || value === null) {
    return !field.required;
  }
  switch (field.type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "date":
      return typeof value === "string" && value.trim().length > 0;
    case "text":
    case "project":
    case "issue":
    case "user":
    case "file":
    case "jql":
    case "agent":
      return typeof value === "string" && value.trim().length > 0;
    default:
      return false;
  }
}

function hasCycle(
  startSkillId: string,
  directTargets: readonly string[],
  graph: ReadonlyMap<string, readonly string[]>
): boolean {
  const visited = new Set<string>();
  const stack = [...directTargets];
  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) {
      continue;
    }
    if (next === startSkillId) {
      return true;
    }
    if (visited.has(next)) {
      continue;
    }
    visited.add(next);
    const outgoing = graph.get(next);
    if (outgoing) {
      for (const target of outgoing) {
        stack.push(target);
      }
    }
  }
  return false;
}

/**
 * Validates a skill definition and optional runtime bindings (P09, P16):
 * - Maximum 20 steps total
 * - Maximum nesting depth of 3
 * - Rejects recursive or circular Run Skill calls
 * - Rejects arbitrary code execution expressions
 * - Validates provided input types against the declared input schema
 */
export function validateSkill(
  definition: SkillDefinitionInput,
  bindings: SkillValidationBindings = {}
): SkillValidationResult {
  let stepCount = 0;
  let maxDepth = 0;
  const calledSkills: string[] = [];

  const walk = (steps: readonly SkillStepBlock[], depth: number): SkillValidationResult | null => {
    for (const step of steps) {
      if (!VALID_BLOCKS.has(step.type as SkillBlockType)) {
        return {
          ok: false,
          code: "INVALID_BLOCK_TYPE",
          message: `Unsupported block type '${String(step.type)}'.`,
          stepCount,
          maxDepth
        };
      }

      stepCount += 1;
      if (stepCount > MAX_SKILL_STEPS) {
        return {
          ok: false,
          code: "STEP_LIMIT_EXCEEDED",
          message: `Skill exceeds maximum ${MAX_SKILL_STEPS} steps.`,
          stepCount,
          maxDepth
        };
      }

      if (containsArbitraryCode(step.expression) || containsArbitraryCode(step.label)) {
        return {
          ok: false,
          code: "ARBITRARY_CODE_FORBIDDEN",
          message: `Step '${step.id}' contains forbidden executable code.`,
          stepCount,
          maxDepth
        };
      }

      if (step.type === "Run Skill" && step.targetSkillId) {
        calledSkills.push(step.targetSkillId);
      }

      if (step.children && step.children.length > 0) {
        const nextDepth = depth + 1;
        if (nextDepth > maxDepth) {
          maxDepth = nextDepth;
        }
        if (nextDepth > MAX_SKILL_NESTING_DEPTH) {
          return {
            ok: false,
            code: "NESTING_DEPTH_EXCEEDED",
            message: `Skill exceeds maximum nesting depth ${MAX_SKILL_NESTING_DEPTH}.`,
            stepCount,
            maxDepth: nextDepth
          };
        }
        const nestedErr = walk(step.children, nextDepth);
        if (nestedErr) {
          return nestedErr;
        }
      }
    }
    return null;
  };

  const walkErr = walk(definition.steps, 0);
  if (walkErr) {
    return walkErr;
  }

  if (calledSkills.length > 0) {
    const graph = bindings.skillGraph ?? new Map<string, readonly string[]>();
    if (hasCycle(definition.skillId, calledSkills, graph)) {
      return {
        ok: false,
        code: "SKILL_CYCLE_DETECTED",
        message: `Skill '${definition.skillId}' contains a cyclic Run Skill call.`,
        stepCount,
        maxDepth
      };
    }
  }

  if (bindings.providedInputs) {
    for (const field of definition.inputs) {
      const value = bindings.providedInputs[field.name];
      if (!matchesInputType(field, value)) {
        return {
          ok: false,
          code: "SCHEMA_MISMATCH",
          message: `Input '${field.name}' does not match expected type '${field.type}'.`,
          stepCount,
          maxDepth
        };
      }
    }
  }

  return {
    ok: true,
    stepCount,
    maxDepth
  };
}

export interface CompletedTaskExtractionInput {
  readonly taskId: string;
  readonly title: string;
  readonly projectKey?: string;
  readonly dateRange?: string;
  readonly priority?: string;
  readonly outputFormat?: string;
  readonly ownerName?: string;
  readonly steps: readonly { readonly type: SkillBlockType; readonly label: string }[];
}

export interface ExtractedSkillDraft extends SkillDefinitionInput {
  readonly status: "Draft";
  readonly requiresOwnerReview: true;
  readonly extractedFromTaskId: string;
}

/**
 * Extracts a reusable skill draft from a completed task ("Save as skill").
 * Replaces concrete project, date range, priority, output format, and personal owner names
 * with typed variables, and always returns an inactive Draft requiring owner review.
 */
export function extractSkillFromCompletedTask(
  input: CompletedTaskExtractionInput
): ExtractedSkillDraft {
  const replacements: readonly [string | undefined, string][] = [
    [input.projectKey, "{{project}}"],
    [input.dateRange, "{{dateRange}}"],
    [input.priority, "{{priority}}"],
    [input.outputFormat, "{{outputFormat}}"],
    [input.ownerName, "{{owner}}"]
  ];

  const parameterize = (text: string): string => {
    let result = text;
    for (const [literal, placeholder] of replacements) {
      if (literal && literal.trim().length > 0) {
        result = result.split(literal).join(placeholder);
      }
    }
    return result;
  };

  const inputs: SkillInputField[] = [];
  if (input.projectKey) {
    inputs.push({ name: "project", type: "project", required: true, source: "runtime" });
  }
  if (input.dateRange) {
    inputs.push({ name: "dateRange", type: "date", required: true, source: "runtime" });
  }
  if (input.priority) {
    inputs.push({ name: "priority", type: "text", required: false, source: "default", defaultValue: "All" });
  }
  if (input.outputFormat) {
    inputs.push({ name: "outputFormat", type: "text", required: false, source: "default", defaultValue: "Brief" });
  }

  const steps: SkillStepBlock[] = input.steps.map((s, idx) => ({
    id: `step-${idx + 1}`,
    type: s.type,
    label: parameterize(s.label)
  }));

  return {
    skillId: `draft-from-${input.taskId}`,
    name: parameterize(input.title),
    kind: steps.length > 1 ? "Workflow" : "Instruction",
    inputs,
    outputs: [{ name: "result", type: "text" }],
    steps,
    status: "Draft",
    requiresOwnerReview: true,
    extractedFromTaskId: input.taskId
  };
}

export interface ProcedureOccurrence {
  readonly procedureKey: string;
  readonly occurredAtMs: number;
}

export interface SkillCreationSuggestion {
  readonly procedureKey: string;
  readonly occurrencesInWindow: number;
  readonly windowDays: 30;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Proposes skill creation or improvement when the same procedure repeats >= 3 times within 30 days.
 */
export function detectSkillSuggestions(
  occurrences: readonly ProcedureOccurrence[],
  options: { readonly nowMs: number; readonly minRepeats?: number }
): readonly SkillCreationSuggestion[] {
  const minRepeats = options.minRepeats ?? 3;
  const cutoff = options.nowMs - THIRTY_DAYS_MS;
  const counts = new Map<string, number>();

  for (const occ of occurrences) {
    if (occ.occurredAtMs < cutoff || occ.occurredAtMs > options.nowMs) {
      continue;
    }
    counts.set(occ.procedureKey, (counts.get(occ.procedureKey) ?? 0) + 1);
  }

  const suggestions: SkillCreationSuggestion[] = [];
  for (const [procedureKey, occurrencesInWindow] of counts.entries()) {
    if (occurrencesInWindow >= minRepeats) {
      suggestions.push({
        procedureKey,
        occurrencesInWindow,
        windowDays: 30
      });
    }
  }
  return suggestions;
}
