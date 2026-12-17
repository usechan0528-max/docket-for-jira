import test from "node:test";
import assert from "node:assert/strict";
import {
  SKILL_BLOCK_TYPES,
  MAX_SKILL_STEPS,
  MAX_SKILL_NESTING_DEPTH,
  MAX_MOUNTED_SKILLS_PER_AGENT,
  validateSkill,
  extractSkillFromCompletedTask,
  detectSkillSuggestions,
  SkillRegistry,
  executeSkill,
  selectSkillCandidate,
  exportSkillToJson,
  importSkillFromJson,
  exportSkillToMarkdown,
  importSkillFromMarkdown
} from "../dist/domain/skills/index.js";

const scopeMina = { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-mina" };
const scopeJin = { installationId: "inst-1", scopeType: "personal", ownerAccountId: "acc-jin" };

test("validateSkill enforces 20 steps max, depth 3 max, no cycles, no arbitrary code, and schema checks", () => {
  assert.equal(SKILL_BLOCK_TYPES.length, 15);
  assert.equal(MAX_SKILL_STEPS, 20);
  assert.equal(MAX_SKILL_NESTING_DEPTH, 3);
  assert.equal(MAX_MOUNTED_SKILLS_PER_AGENT, 20);

  // 20 steps allowed
  const steps20 = Array.from({ length: 20 }, (_, i) => ({
    id: `s-${i + 1}`,
    type: i === 0 ? "Input" : i === 19 ? "Output" : "Analyze",
    label: `Step ${i + 1}`
  }));
  const ok20 = validateSkill({
    skillId: "sk-20",
    name: "Twenty Steps",
    kind: "Workflow",
    inputs: [{ name: "project", type: "project", required: true }],
    outputs: [{ name: "report", type: "text" }],
    steps: steps20
  });
  assert.equal(ok20.ok, true);

  // 21 steps rejected
  const fail21 = validateSkill({
    skillId: "sk-21",
    name: "Twenty One Steps",
    kind: "Workflow",
    inputs: [],
    outputs: [],
    steps: [...steps20, { id: "s-21", type: "Output", label: "Overflow" }]
  });
  assert.equal(fail21.ok, false);
  assert.equal(fail21.code, "STEP_LIMIT_EXCEEDED");

  // Nesting depth 3 allowed, depth 4 rejected
  const depth3 = {
    id: "d1",
    type: "Condition",
    label: "L1",
    children: [
      {
        id: "d2",
        type: "Parallel",
        label: "L2",
        children: [
          {
            id: "d3",
            type: "Condition",
            label: "L3",
            children: [{ id: "leaf", type: "Analyze", label: "Leaf" }]
          }
        ]
      }
    ]
  };
  assert.equal(
    validateSkill({ skillId: "sk-d3", name: "Depth 3", kind: "Workflow", inputs: [], outputs: [], steps: [depth3] }).ok,
    true
  );

  const depth4 = {
    id: "d0",
    type: "Condition",
    label: "L0",
    children: [depth3]
  };
  const failDepth = validateSkill({
    skillId: "sk-d4",
    name: "Depth 4",
    kind: "Workflow",
    inputs: [],
    outputs: [],
    steps: [depth4]
  });
  assert.equal(failDepth.ok, false);
  assert.equal(failDepth.code, "NESTING_DEPTH_EXCEEDED");

  // Direct and indirect cycle detection
  const cyclic = validateSkill(
    {
      skillId: "sk-a",
      name: "Skill A",
      kind: "Workflow",
      inputs: [],
      outputs: [],
      steps: [{ id: "call-b", type: "Run Skill", label: "Call B", targetSkillId: "sk-b" }]
    },
    {
      skillGraph: new Map([["sk-b", ["sk-a"]]])
    }
  );
  assert.equal(cyclic.ok, false);
  assert.equal(cyclic.code, "SKILL_CYCLE_DETECTED");

  // Arbitrary code execution rejected
  const codeAttempt = validateSkill({
    skillId: "sk-code",
    name: "Unsafe Code",
    kind: "Action",
    inputs: [],
    outputs: [],
    steps: [{ id: "bad", type: "Calculate", label: "Run JS", expression: "eval('process.exit(1)')" }]
  });
  assert.equal(codeAttempt.ok, false);
  assert.equal(codeAttempt.code, "ARBITRARY_CODE_FORBIDDEN");

  // Schema binding mismatch rejected
  const schemaFail = validateSkill(
    {
      skillId: "sk-schema",
      name: "Typed Skill",
      kind: "Instruction",
      inputs: [{ name: "limit", type: "number", required: true }],
      outputs: [],
      steps: [{ id: "s1", type: "Analyze", label: "Analyze" }]
    },
    { providedInputs: { limit: "not-a-number" } }
  );
  assert.equal(schemaFail.ok, false);
  assert.equal(schemaFail.code, "SCHEMA_MISMATCH");
});

test("Save as skill parameterizes personal values into variables as inactive Draft and detects 3 repeats in 30 days", () => {
  const extracted = extractSkillFromCompletedTask({
    taskId: "task-weekly-1",
    title: "Weekly Payments Status Report",
    projectKey: "PAY",
    dateRange: "2026-12-01..2026-12-07",
    priority: "High",
    outputFormat: "Detailed",
    ownerName: "Mina Park",
    steps: [
      { type: "Retrieve", label: "Fetch PAY issues from 2026-12-01..2026-12-07 for Mina Park" },
      { type: "Analyze", label: "Filter High priority items" },
      { type: "Generate", label: "Format Detailed report" }
    ]
  });

  assert.equal(extracted.status, "Draft");
  assert.equal(extracted.requiresOwnerReview, true);
  assert.ok(extracted.inputs.some((i) => i.name === "project" && i.type === "project"));
  assert.ok(extracted.inputs.some((i) => i.name === "dateRange" && i.type === "date"));
  assert.ok(!JSON.stringify(extracted.steps).includes("Mina Park"));
  assert.ok(!JSON.stringify(extracted.steps).includes("2026-12-01..2026-12-07"));

  // Repetition detector: 3 times within 30 days triggers suggestion; older occurrences ignored
  const nowMs = Date.parse("2026-12-18T00:00:00Z");
  const day = 86_400_000;
  const suggestions = detectSkillSuggestions(
    [
      { procedureKey: "weekly-release-check", occurredAtMs: nowMs - 2 * day },
      { procedureKey: "weekly-release-check", occurredAtMs: nowMs - 10 * day },
      { procedureKey: "weekly-release-check", occurredAtMs: nowMs - 25 * day },
      { procedureKey: "rare-check", occurredAtMs: nowMs - 5 * day },
      { procedureKey: "rare-check", occurredAtMs: nowMs - 40 * day },
      { procedureKey: "rare-check", occurredAtMs: nowMs - 45 * day }
    ],
    { nowMs }
  );
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].procedureKey, "weekly-release-check");
  assert.equal(suggestions[0].occurrencesInWindow, 3);
});

test("enforces max 20 mounted skills including deployment additions, selection priority, subscription revoke vs clone, and nested P16/P17 execution", async () => {
  const registry = new SkillRegistry();

  // Register 21 active skills
  const skillIds = [];
  for (let i = 1; i <= 21; i++) {
    const sk = registry.createSkill(scopeMina, {
      name: `Skill ${i}`,
      kind: "Instruction",
      inputs: [],
      outputs: [{ name: "summary", type: "text" }],
      steps: [{ id: `st-${i}`, type: "Analyze", label: `Analyze ${i}` }]
    });
    registry.publishSkill(scopeMina, sk.skillId, sk.version);
    skillIds.push(sk.skillId);
  }

  // Mount 18 on agent + 2 deployment additions = 20 OK; 21st rejected
  registry.setAgentMountedSkills("agent-1", skillIds.slice(0, 18), skillIds.slice(18, 20));
  assert.equal(registry.getEffectiveMountedSkills("agent-1").length, 20);
  assert.throws(
    () => registry.setAgentMountedSkills("agent-1", skillIds.slice(0, 18), skillIds.slice(18, 21)),
    /SKILL_MOUNT_LIMIT_EXCEEDED/
  );

  // Selection priority: explicit > workflow > team_rule > agent_selection; auto-selection never auto-runs
  const autoSel = selectSkillCandidate({ agentSuggestedSkillId: skillIds[0] });
  assert.equal(autoSel.matchedBy, "agent_selection");
  assert.equal(autoSel.autoExecuteAllowed, false);

  const explicitSel = selectSkillCandidate({
    explicitSkillId: skillIds[1],
    workflowSkillId: skillIds[2],
    teamRuleSkillId: skillIds[3],
    agentSuggestedSkillId: skillIds[0]
  });
  assert.equal(explicitSel.skillId, skillIds[1]);
  assert.equal(explicitSel.matchedBy, "explicit");
  assert.equal(explicitSel.autoExecuteAllowed, true);

  // Sharing: subscription revocation stops subscriber, while independent clone keeps running
  const sourceSkill = registry.getSkill(scopeMina, skillIds[0]);
  registry.shareSkill(scopeMina, sourceSkill.skillId, {
    visibility: "specific_users",
    allowedAccountIds: ["acc-jin"],
    permissions: ["use", "clone"]
  });
  const sub = registry.subscribeSkill(scopeJin, sourceSkill.skillId, { pinnedVersion: 1 });
  const cloned = registry.cloneSharedSkill(scopeJin, sourceSkill.skillId, { newName: "Jin Independent Skill" });
  registry.publishSkill(scopeJin, cloned.skillId, cloned.version);

  registry.revokeShare(scopeMina, sourceSkill.skillId);
  assert.equal(registry.canExecuteSubscription(scopeJin, sub.subscriptionId), false);
  assert.equal(registry.getSkill(scopeJin, cloned.skillId).status, "Active");

  // Execute nested skill enforcing per-step permission and shared rootTaskId budget
  const child = registry.createSkill(scopeMina, {
    name: "Child Evidence Skill",
    kind: "Instruction",
    inputs: [],
    outputs: [{ name: "out", type: "text" }],
    steps: [{ id: "c1", type: "Action", label: "Post Jira comment", actionType: "jira_comment" }]
  });
  const pubChild = registry.publishSkill(scopeMina, child.skillId, child.version);

  const parent = registry.createSkill(scopeMina, {
    name: "Parent Workflow",
    kind: "Workflow",
    inputs: [],
    outputs: [{ name: "out", type: "text" }],
    steps: [
      { id: "p1", type: "Analyze", label: "Initial check" },
      { id: "p2", type: "Run Skill", label: "Invoke child", targetSkillId: pubChild.skillId }
    ]
  });
  const pubParent = registry.publishSkill(scopeMina, parent.skillId, parent.version);

  const budgetCalls = [];
  const res = await executeSkill(pubParent, {}, "root-task-99", {
    resolveSkill: (id) => registry.getSkill(scopeMina, id),
    checkStepPermission: (step) => (step.actionType === "jira_comment" ? "Require approval" : "Automatic"),
    consumeBudget: (rootTaskId, stepId, cents) => {
      budgetCalls.push({ rootTaskId, stepId, cents });
      return { ok: true };
    }
  });

  assert.equal(res.status, "waiting_for_approval");
  assert.equal(res.rootTaskId, "root-task-99");
  assert.equal(res.pendingApprovalStepId, "c1");
  assert.ok(budgetCalls.every((c) => c.rootTaskId === "root-task-99"));

  // JSON and SKILL.md export/import strip secrets and import as inactive Draft
  const md = exportSkillToMarkdown(pubParent);
  assert.match(md, /name: Parent Workflow/);
  const importedFromMd = importSkillFromMarkdown(md, scopeJin);
  assert.equal(importedFromMd.status, "Draft");
  assert.equal(importedFromMd.executionGrantsApplied, false);

  const json = exportSkillToJson({ ...pubParent, secrets: { apiKey: "secret-123" } });
  assert.ok(!json.includes("secret-123"));
  const importedFromJson = importSkillFromJson(json, scopeJin);
  assert.equal(importedFromJson.status, "Draft");
  assert.equal(importedFromJson.executionGrantsApplied, false);
});
