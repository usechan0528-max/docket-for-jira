import test from "node:test";
import assert from "node:assert/strict";
import { DefinitionLibrary } from "../dist/domain/library/index.js";
import {
  StudioBuilderSession,
  previewDeployment,
  AGENT_CREATION_TARGET_MS,
  TEAM_CREATION_TARGET_MS
} from "../dist/domain/playground/index.js";

const personalScope = {
  installationId: "inst-1",
  scopeType: "personal",
  ownerAccountId: "acc-mina"
};

test("Quick builder meets 30s agent and 60s team creation targets from templates with progressive Advanced disclosure", () => {
  let nowMs = 1_700_000_000_000;
  const clock = () => nowMs;
  const library = new DefinitionLibrary({ now: () => new Date(nowMs).toISOString() });

  // Agent Quick flow from template (simulated 12s)
  const agentSession = StudioBuilderSession.startAgentFromTemplate(personalScope, "PM", { clock });
  assert.equal(agentSession.mode, "Quick");
  assert.equal(agentSession.kind, "agent");
  nowMs += 12_000;
  agentSession.updateQuick({ name: "My Release PM", goal: "Track Friday release readiness" });
  const savedAgent = agentSession.saveDraft(library);
  assert.equal(savedAgent.definition.status, "Draft");
  assert.equal(savedAgent.metrics.elapsedMs, 12_000);
  assert.equal(savedAgent.metrics.withinTarget, true);
  assert.equal(AGENT_CREATION_TARGET_MS, 30_000);

  // Switch to Advanced mode without losing Quick state
  agentSession.setMode("Advanced");
  agentSession.updateAdvanced({
    modelTier: "Reasoning",
    autonomyLevel: "C",
    reportTarget: "team_leader",
    reportFormat: "Detailed",
    knowledgeSourceIds: ["ks-jira-pay"],
    memoryPolicy: { scope: "project_only", allowSuggestions: true }
  });
  assert.equal(agentSession.getDraft().modelTier, "Reasoning");

  // Team Quick flow from template (simulated 35s)
  const teamSession = StudioBuilderSession.startTeamFromTemplate(personalScope, "TEAM-02", { clock });
  assert.equal(teamSession.mode, "Quick");
  nowMs += 35_000;
  teamSession.updateQuick({ name: "My Project Team", connectedProjectIds: ["proj-pay"] });
  const savedTeam = teamSession.saveDraft(library);
  assert.equal(savedTeam.definition.status, "Draft");
  assert.equal(savedTeam.metrics.elapsedMs, 35_000);
  assert.equal(savedTeam.metrics.withinTarget, true);
  assert.equal(TEAM_CREATION_TARGET_MS, 60_000);
});

test("previewDeployment executes in strict sandbox with zero operational writes, delegations, notifications, or memory saves", async () => {
  const lib = new DefinitionLibrary();
  const team = lib.createTeamFromTemplate(personalScope, {
    templateId: "TEAM-07",
    name: "Release Sandbox Team"
  });
  const pubV1 = lib.publishDefinition(personalScope, team.definitionId, team.version);
  const draftV2 = lib.saveTeamDraft(personalScope, team.definitionId, pubV1.version, {
    purpose: "Release readiness with stricter QA verification"
  });

  const liveSideEffects = {
    operationalWrites: 0,
    realDelegations: 0,
    notificationsSent: 0,
    longTermMemoriesSaved: 0
  };

  const result = await previewDeployment(
    draftV2,
    {
      prompt: "Check PAY-142 release readiness and post a reminder comment",
      issueKey: "PAY-142",
      requestedActions: ["read_analyze", "jira_comment", "memory_save"],
      evidenceSources: [
        { sourceId: "PAY-142#c1", title: "Release approval request", accessible: true },
        { sourceId: "PAY-142#c-restricted", title: "Restricted comment", accessible: false }
      ]
    },
    {
      previousVersion: pubV1,
      useRealModel: false,
      policyResolver: (action) => (action === "read_analyze" ? "Automatic" : "Require approval"),
      // Live side-effect hooks MUST NEVER be invoked by Playground
      liveGuard: {
        onOperationalWrite: () => {
          liveSideEffects.operationalWrites += 1;
        },
        onRealDelegation: () => {
          liveSideEffects.realDelegations += 1;
        },
        onNotification: () => {
          liveSideEffects.notificationsSent += 1;
        },
        onLongTermMemorySave: () => {
          liveSideEffects.longTermMemoriesSaved += 1;
        }
      }
    }
  );

  assert.equal(result.sandboxMode, true);
  assert.equal(result.sideEffects.operationalWrites, 0);
  assert.equal(result.sideEffects.realDelegations, 0);
  assert.equal(result.sideEffects.notificationsSent, 0);
  assert.equal(result.sideEffects.longTermMemoriesSaved, 0);
  assert.deepEqual(liveSideEffects, {
    operationalWrites: 0,
    realDelegations: 0,
    notificationsSent: 0,
    longTermMemoriesSaved: 0
  });

  // Inaccessible evidence is excluded from Playground output & citations
  assert.deepEqual(
    result.usedEvidenceIds,
    ["PAY-142#c1"]
  );
  assert.ok(result.expectedParticipants.length >= 1);
  assert.ok(result.requiredApprovals.some((a) => a.action === "jira_comment"));
  assert.ok(result.versionDiff.changedFields.includes("purpose"));
});

test("Playground real-model trial deducts from shared P17 budget and holds when budget is exhausted", async () => {
  const lib = new DefinitionLibrary();
  const team = lib.createTeamFromTemplate(personalScope, {
    templateId: "TEAM-02",
    name: "Budgeted Trial Team"
  });

  let remainingCents = 50;
  let reservations = 0;
  let settlements = 0;
  let modelCalls = 0;

  const budgetPort = {
    reserve: (estimatedCents) => {
      if (estimatedCents > remainingCents) {
        return { ok: false, code: "BUDGET_HELD" };
      }
      remainingCents -= estimatedCents;
      reservations += 1;
      return { ok: true, reservationId: `res-${reservations}`, reservedCents: estimatedCents };
    },
    settle: (reservationId, actualCents, reservedCents) => {
      settlements += 1;
      remainingCents += reservedCents - actualCents;
      return { reservationId, actualCents };
    }
  };

  const modelPort = {
    runPreview: async () => {
      modelCalls += 1;
      return { text: "Simulated preview output", actualCostCents: 18, inputTokens: 400, outputTokens: 120 };
    }
  };

  // First trial succeeds: reserves 30c, settles 18c -> remaining 32c
  const okRun = await previewDeployment(
    team,
    { prompt: "Summarize PAY-142", requestedActions: ["read_analyze"], estimatedCostCents: 30 },
    { useRealModel: true, budgetPort, modelPort }
  );
  assert.equal(okRun.status, "completed");
  assert.equal(okRun.cost.actualCostCents, 18);
  assert.equal(remainingCents, 32);
  assert.equal(reservations, 1);
  assert.equal(settlements, 1);
  assert.equal(modelCalls, 1);

  // Second trial asks for 40c when only 32c remains -> BUDGET_HELD, model NOT called
  const heldRun = await previewDeployment(
    team,
    { prompt: "Deep review PAY-142", requestedActions: ["read_analyze"], estimatedCostCents: 40 },
    { useRealModel: true, budgetPort, modelPort }
  );
  assert.equal(heldRun.status, "budget_held");
  assert.equal(heldRun.errorCode, "BUDGET_HELD");
  assert.equal(modelCalls, 1);
});
