import test from "node:test";
import assert from "node:assert/strict";
import {
  BASE_ROLES,
  CUSTOM_ROLE,
  ALL_ROLES,
  TEAM_TEMPLATES,
  RELEASE_REVIEW_TEAM_PRESET,
  BASE_SKILLS,
  MAX_AI_MEMBERS_PER_TEAM,
  normalizeDefinitionName,
  DefinitionLibrary,
  exportDefinitionJson,
  importDefinitionJson,
  cloneDefinition,
  compareDefinitionVersions,
  validateTeamDefinitionMembers
} from "../dist/domain/library/index.js";

const INSTALL_ID = "inst-1";
const OWNER_MINA = "acc-mina";
const OWNER_JIN = "acc-jin";
const PROJECT_PAY = "proj-pay";

const personalScope = (owner = OWNER_MINA) => ({
  installationId: INSTALL_ID,
  scopeType: "personal",
  ownerAccountId: owner
});

const sharedScope = (projectId = PROJECT_PAY) => ({
  installationId: INSTALL_ID,
  scopeType: "shared",
  projectId
});

test("catalog provides 11 base roles plus Custom with docs/STUDIO.md default skills", () => {
  assert.equal(BASE_ROLES.length, 11);
  assert.equal(CUSTOM_ROLE.id, "Custom");
  assert.equal(ALL_ROLES.length, 12);

  const expectedRoleIds = [
    "PM",
    "Scrum Master",
    "Schedule Manager",
    "Risk Analyst",
    "QA Engineer",
    "Tech Lead",
    "Release Manager",
    "Follow-up Manager",
    "Reporter",
    "Personal Assistant",
    "Work Coach",
    "Custom"
  ];
  assert.deepEqual(ALL_ROLES.map((r) => r.id), expectedRoleIds);

  const skillIds = new Set(BASE_SKILLS.map((s) => s.name));
  for (const role of BASE_ROLES) {
    assert.ok(role.defaultSkills.length >= 2, `Role ${role.id} must have default skills`);
    assert.ok(role.defaultPermissionPreset, `Role ${role.id} must have permission preset`);
    assert.ok(role.expectedInput.length > 0 && role.expectedOutput.length > 0);
    for (const skillName of role.defaultSkills) {
      assert.ok(skillIds.has(skillName), `Unknown skill ${skillName} on role ${role.id}`);
    }
  }
  assert.deepEqual(CUSTOM_ROLE.defaultSkills, []);
  assert.equal(CUSTOM_ROLE.defaultPermissionPreset, "Read Only");
});

test("catalog provides 9 canonical team templates plus Release Review Team preset", () => {
  assert.equal(TEAM_TEMPLATES.length, 9);
  assert.deepEqual(
    TEAM_TEMPLATES.map((t) => t.id),
    [
      "TEAM-01",
      "TEAM-02",
      "TEAM-03",
      "TEAM-04",
      "TEAM-05",
      "TEAM-06",
      "TEAM-07",
      "TEAM-08",
      "TEAM-09"
    ]
  );

  const personalProd = TEAM_TEMPLATES.find((t) => t.id === "TEAM-01");
  assert.equal(personalProd.leaderMode, "user_leader");
  assert.ok(personalProd.members.some((m) => m.roleId === "Work Coach" && m.requiresConsent === true));

  const productMgmt = TEAM_TEMPLATES.find((t) => t.id === "TEAM-05");
  assert.deepEqual(productMgmt.extraProcedures, [
    "Feature Prioritization",
    "Feedback Summary",
    "Product Backlog Review"
  ]);

  for (const tpl of TEAM_TEMPLATES) {
    assert.ok(tpl.members.length <= MAX_AI_MEMBERS_PER_TEAM);
  }

  assert.equal(RELEASE_REVIEW_TEAM_PRESET.name, "Release Review Team");
  assert.equal(RELEASE_REVIEW_TEAM_PRESET.leaderRoleId, "PM");
  assert.deepEqual(
    RELEASE_REVIEW_TEAM_PRESET.members.map((m) => m.roleId),
    ["PM", "QA Engineer"]
  );
});

test("catalog provides 57 distinct base skills across S01-S09", () => {
  assert.equal(BASE_SKILLS.length, 57);
  const names = BASE_SKILLS.map((s) => s.name);
  assert.equal(new Set(names).size, 57);
  const categories = new Set(BASE_SKILLS.map((s) => s.categoryCode));
  assert.deepEqual([...categories].sort(), [
    "S01",
    "S02",
    "S03",
    "S04",
    "S05",
    "S06",
    "S07",
    "S08",
    "S09"
  ]);
});

test("name normalization blocks duplicate names across whitespace, case, clone, and concurrent save while allowing same role", async () => {
  assert.equal(normalizeDefinitionName("  Release   PM  "), "release pm");

  const library = new DefinitionLibrary();
  const scope = personalScope(OWNER_MINA);

  const pm1 = library.createAgentFromTemplate(scope, { roleId: "PM", name: "Release PM" });
  assert.equal(pm1.status, "Draft");
  assert.equal(pm1.version, 1);

  // Same role with a different name is allowed
  const pm2 = library.createAgentFromTemplate(scope, { roleId: "PM", name: "Backlog PM" });
  assert.equal(pm2.roleId, "PM");

  // Same name differing only by case/whitespace is rejected
  assert.throws(
    () => library.createAgentFromTemplate(scope, { roleId: "QA Engineer", name: "  release   pm " }),
    /DUPLICATE_NAME/
  );

  // Different owner scope can use the same name
  const jinPm = library.createAgentFromTemplate(personalScope(OWNER_JIN), {
    roleId: "PM",
    name: "Release PM"
  });
  assert.equal(jinPm.name, "Release PM");

  // Concurrent save with normalized collision allows only one winner
  const results = await Promise.allSettled([
    library.createAgentAsync(scope, { roleId: "Risk Analyst", name: "Risk  Bot" }),
    library.createAgentAsync(scope, { roleId: "Risk Analyst", name: "  risk bot " })
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /DUPLICATE_NAME/);

  // Clone with duplicate name is rejected; clone with new name succeeds
  assert.throws(
    () => library.cloneAgent(scope, pm1.definitionId, { newName: "RELEASE  PM" }),
    /DUPLICATE_NAME/
  );
  const cloned = library.cloneAgent(scope, pm1.definitionId, { newName: "Release PM Copy" });
  assert.equal(cloned.name, "Release PM Copy");
  assert.equal(cloned.status, "Draft");
});

test("supports 4 creation modes, immutable publishing, version comparison, and non-destructive restore", () => {
  const library = new DefinitionLibrary();
  const scope = personalScope(OWNER_MINA);

  // 1. Template
  const fromTpl = library.createAgentFromTemplate(scope, { roleId: "PM" });
  assert.equal(fromTpl.name, "PM");

  // 2. Blank
  const fromBlank = library.createAgentBlank(scope, {
    roleId: "Custom",
    name: "Compliance Auditor",
    goal: "Check audit logs",
    instructions: "Report missing sign-offs"
  });
  assert.equal(fromBlank.roleId, "Custom");
  assert.equal(fromBlank.status, "Draft");

  // 3. Natural language AI draft (never auto-published)
  const fromNl = library.createAgentFromNaturalLanguage(
    scope,
    "Create a QA assistant focused on payment regressions",
    {
      generate: (prompt) => ({
        roleId: "QA Engineer",
        name: "Payment QA Assistant",
        goal: "Verify payment regressions",
        instructions: `Derived from prompt: ${prompt}`,
        skills: ["Test Result Review", "Evidence Verification"]
      })
    }
  );
  assert.equal(fromNl.status, "Draft");
  assert.equal(fromNl.createdVia, "natural_language");

  // Publish v1 -> edit to v2 draft -> publish v2 -> compare -> restore v1 as v3
  const pubV1 = library.publishDefinition(scope, fromBlank.definitionId, 1);
  assert.equal(pubV1.status, "Active");
  assert.equal(pubV1.publishedVersion, 1);

  // Stale expectedVersion rejected
  assert.throws(
    () => library.saveAgentDraft(scope, fromBlank.definitionId, 0, { goal: "Stale" }),
    /VERSION_CONFLICT/
  );

  const draftV2 = library.saveAgentDraft(scope, fromBlank.definitionId, pubV1.version, {
    goal: "Check audit logs and SOX controls",
    instructions: "Flag unsigned changes"
  });
  assert.equal(draftV2.status, "Draft");
  assert.equal(draftV2.version, 2);

  const pubV2 = library.publishDefinition(scope, fromBlank.definitionId, draftV2.version);
  assert.equal(pubV2.publishedVersion, 2);

  const diff = compareDefinitionVersions(
    library.getVersion(scope, fromBlank.definitionId, 1),
    library.getVersion(scope, fromBlank.definitionId, 2)
  );
  assert.ok(diff.changedFields.includes("goal"));
  assert.ok(diff.changedFields.includes("instructions"));

  const restoredV3 = library.restoreVersion(scope, fromBlank.definitionId, 1, pubV2.version);
  assert.equal(restoredV3.version, 3);
  assert.equal(restoredV3.restoredFromVersion, 1);
  assert.equal(restoredV3.goal, "Check audit logs");
  // Published v1 and v2 remain immutable
  assert.equal(library.getVersion(scope, fromBlank.definitionId, 2).goal, "Check audit logs and SOX controls");
});

test("enforces max 15 AI members per team (counting AI leader, excluding humans, deduplicating groups)", () => {
  const members15 = Array.from({ length: 15 }, (_, i) => ({
    agentId: `agent-${i + 1}`,
    roleId: "PM",
    isHuman: false,
    groups: i === 0 ? ["Backend", "Release"] : ["Backend"]
  }));

  const valid = validateTeamDefinitionMembers(members15, {
    leaderMode: "ai_leader",
    leaderAgentId: "agent-1"
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.aiMemberCount, 15);

  // Adding a human user does not exceed the 15 AI member limit
  const withHuman = validateTeamDefinitionMembers(
    [...members15, { agentId: "human-mina", roleId: "Custom", isHuman: true, groups: ["Backend"] }],
    { leaderMode: "ai_leader", leaderAgentId: "agent-1" }
  );
  assert.equal(withHuman.ok, true);
  assert.equal(withHuman.aiMemberCount, 15);

  // 16th AI member (even if leader is distinct) is rejected
  const with16th = validateTeamDefinitionMembers(
    [...members15, { agentId: "agent-16", roleId: "QA Engineer", isHuman: false, groups: ["QA"] }],
    { leaderMode: "ai_leader", leaderAgentId: "agent-1" }
  );
  assert.equal(with16th.ok, false);
  assert.equal(with16th.code, "AI_MEMBER_LIMIT_EXCEEDED");

  // External AI leader not in members list counts toward the 15 cap
  const withSeparateLeader = validateTeamDefinitionMembers(members15, {
    leaderMode: "ai_leader",
    leaderAgentId: "agent-leader-16"
  });
  assert.equal(withSeparateLeader.ok, false);
  assert.equal(withSeparateLeader.code, "AI_MEMBER_LIMIT_EXCEEDED");
});

test("enforces single shared team definition per project while allowing multiple personal teams", () => {
  const library = new DefinitionLibrary();

  // Multiple personal teams allowed
  const t1 = library.createTeamFromTemplate(personalScope(OWNER_MINA), {
    templateId: "TEAM-01",
    name: "My Morning Team"
  });
  const t2 = library.createTeamFromTemplate(personalScope(OWNER_MINA), {
    templateId: "TEAM-02",
    name: "My Release Team"
  });
  assert.notEqual(t1.definitionId, t2.definitionId);

  // Only one shared team per project allowed
  const shared1 = library.createTeamFromTemplate(sharedScope(PROJECT_PAY), {
    templateId: "TEAM-02",
    name: "Payments Shared AI Team"
  });
  assert.equal(shared1.scope.scopeType, "shared");

  assert.throws(
    () =>
      library.createTeamFromTemplate(sharedScope(PROJECT_PAY), {
        templateId: "TEAM-03",
        name: "Payments Second Shared Team"
      }),
    /SHARED_TEAM_ALREADY_EXISTS/
  );
});

test("clone, share, and JSON export strip personal data, secrets, memories, and execution grants; imported definitions start inactive", () => {
  const rawAgent = {
    definitionId: "agent-1",
    kind: "agent",
    version: 2,
    status: "Active",
    name: "Payments PM",
    roleId: "PM",
    goal: "Track release readiness",
    instructions: "Summarize blockers concisely",
    skills: ["Project Overview", "Progress Tracking"],
    // Sensitive / runtime fields that must NEVER survive clone, share, or export
    secrets: { apiKey: "sk-live-secret", token: "Bearer xyz" },
    authGrants: [{ scope: "write:jira-work", grantedBy: "acc-mina" }],
    executionPermissions: { jiraComment: "Automatic", jiraTransition: "Automatic" },
    conversations: [{ messageId: "m-1", body: "Confidential customer discussion" }],
    memories: [{ memoryId: "mem-1", text: "Customer Acme Corp secret SLA" }],
    taskHistory: [{ taskId: "task-1", issueKey: "PAY-142" }],
    jiraEvidence: [{ sourceId: "comment-99", rawText: "Private comment" }],
    ownerAccountId: OWNER_MINA
  };

  const cloned = cloneDefinition(rawAgent, { newName: "Cloned PM", targetScope: personalScope(OWNER_JIN) });
  assert.equal(cloned.status, "Draft");
  assert.equal("secrets" in cloned, false);
  assert.equal("authGrants" in cloned, false);
  assert.equal("executionPermissions" in cloned, false);
  assert.equal("conversations" in cloned, false);
  assert.equal("memories" in cloned, false);
  assert.equal("taskHistory" in cloned, false);
  assert.equal("jiraEvidence" in cloned, false);

  const exportedJson = exportDefinitionJson(rawAgent);
  assert.ok(!exportedJson.includes("sk-live-secret"));
  assert.ok(!exportedJson.includes("Bearer xyz"));
  assert.ok(!exportedJson.includes("write:jira-work"));
  assert.ok(!exportedJson.includes("Confidential customer discussion"));
  assert.ok(!exportedJson.includes("Customer Acme Corp"));
  assert.ok(!exportedJson.includes("Private comment"));

  const imported = importDefinitionJson(exportedJson, {
    targetScope: personalScope(OWNER_JIN),
    newName: "Imported PM"
  });
  assert.equal(imported.status, "Draft");
  assert.equal(imported.requiresRebinding, true);
  assert.equal(imported.executionGrantsApplied, false);
  assert.equal("secrets" in imported, false);
  assert.equal("executionPermissions" in imported, false);
});
