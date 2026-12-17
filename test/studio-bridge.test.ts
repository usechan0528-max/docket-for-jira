import { describe, expect, test } from "vitest";
import { RevisionStore, type Database } from "../src/forge/storage.js";
import { initialBudget } from "../src/domain/budget.js";
import { initialSafety, setStopped } from "../src/domain/safety.js";
import { initialLedger, runStatus } from "../src/domain/runs.js";
import { DefinitionLibrary } from "../src/domain/library/index.js";
import { previewDeployment } from "../src/domain/playground/index.js";
import { SkillRegistry, executeSkill } from "../src/domain/skills/index.js";
import {
  createTrackABudgetPort,
  createTrackASafetySkillContext,
  dispatchRoutedSkillToRunEngine,
  persistLibrarySnapshot,
  loadLibrarySnapshot,
  verifyCallerScope
} from "../src/domain/studio-bridge.js";

function createInMemoryDb(): Database {
  const rows = new Map<string, { version: number; body: string }>();
  return {
    async read(_sql, args) {
      const key = String(args[0]);
      return rows.get(key);
    },
    async write(sql, args) {
      if (sql.startsWith("INSERT")) {
        const key = String(args[0]);
        if (rows.has(key)) return 0;
        rows.set(key, { version: 1, body: String(args[1]) });
        return 1;
      }
      const body = String(args[0]);
      const key = String(args[1]);
      const expectedVersion = Number(args[2]);
      const current = rows.get(key);
      if (!current || current.version !== expectedVersion) return 0;
      rows.set(key, { version: current.version + 1, body });
      return 1;
    }
  };
}

describe("Track C <-> Track A live foundation integration", () => {
  test("verifies Forge caller identity via Track A parseIdentity and rejects spoofed installContext", () => {
    const valid = verifyCallerScope(
      {
        accountId: "acc-mina",
        cloudId: "site-1",
        installContext: "ari:cloud:jira::site/site-1",
        installation: { ari: { installationId: "inst-1" } }
      },
      { scopeType: "personal" }
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.scope).toEqual({
        installationId: "inst-1",
        scopeType: "personal",
        ownerAccountId: "acc-mina"
      });
    }

    const spoofed = verifyCallerScope(
      {
        accountId: "acc-mina",
        cloudId: "site-1",
        installContext: "ari:cloud:jira::site/other-site",
        installation: { ari: { installationId: "inst-1" } }
      },
      { scopeType: "personal" }
    );
    expect(spoofed.ok).toBe(false);
  });

  test("persists and reloads Studio definitions atomically via Track A RevisionStore with idempotency", async () => {
    const store = new RevisionStore(createInMemoryDb());
    const scope = { installationId: "inst-1", scopeType: "personal" as const, ownerAccountId: "acc-mina" };
    const lib = new DefinitionLibrary();
    const agent = lib.createAgentFromTemplate(scope, { roleId: "PM", name: "Release PM" });

    const rev1 = await persistLibrarySnapshot(store, scope, {
      commandId: "cmd-save-1",
      actor: "acc-mina",
      expectedVersion: 0,
      definitions: lib.listDefinitions(scope)
    });
    expect(rev1.version).toBe(1);

    // Same commandId + same payload replays idempotently
    const replay = await persistLibrarySnapshot(store, scope, {
      commandId: "cmd-save-1",
      actor: "acc-mina",
      expectedVersion: 0,
      definitions: lib.listDefinitions(scope)
    });
    expect(replay.version).toBe(1);

    const loaded = await loadLibrarySnapshot(store, scope);
    expect(loaded?.definitions).toHaveLength(1);
    expect(loaded?.definitions[0]?.definitionId).toBe(agent.definitionId);
  });

  test("Playground real-model trial reserves and settles against Track A P17 budget ledger", async () => {
    const lib = new DefinitionLibrary();
    const scope = { installationId: "inst-1", scopeType: "personal" as const, ownerAccountId: "acc-mina" };
    const team = lib.createTeamFromTemplate(scope, { templateId: "TEAM-02", name: "Budget Wired Team" });

    const ledger = { state: initialBudget() };
    const budgetPort = createTrackABudgetPort(ledger, {
      rootTaskId: "root-playground-1",
      now: () => 1_700_000_000_000,
      limits: [
        { scope: "installation", period: "day", cost: 40, calls: 5 },
        { scope: "root:root-playground-1", period: "lifetime", cost: 40, calls: 5 }
      ]
    });

    let modelCalls = 0;
    const modelPort = {
      async runPreview() {
        modelCalls += 1;
        return { text: "Live preview via P17 budget", actualCostCents: 25, inputTokens: 100, outputTokens: 50 };
      }
    };

    // First call reserves 30, settles 25 -> 15 left
    const r1 = await previewDeployment(
      team,
      { prompt: "Check PAY-142", estimatedCostCents: 30 },
      { useRealModel: true, budgetPort, modelPort }
    );
    expect(r1.status).toBe("completed");
    expect(r1.cost.actualCostCents).toBe(25);
    expect(modelCalls).toBe(1);

    // Second call asks for 20 when only 15 remains -> BUDGET_HELD via Track A reserveCall!
    const r2 = await previewDeployment(
      team,
      { prompt: "Second run", estimatedCostCents: 20 },
      { useRealModel: true, budgetPort, modelPort }
    );
    expect(r2.status).toBe("budget_held");
    expect(modelCalls).toBe(1);
  });

  test("executeSkill honors Track A SafetyState emergency stop and P17 budget ledger", async () => {
    const registry = new SkillRegistry();
    const scope = { installationId: "inst-1", scopeType: "personal" as const, ownerAccountId: "acc-mina" };
    const sk = registry.createSkill(scope, {
      name: "Safe Release Check",
      kind: "Workflow",
      inputs: [],
      outputs: [{ name: "out", type: "text" }],
      steps: [{ id: "s1", type: "Analyze", label: "Inspect evidence" }]
    });
    const activeSkill = registry.publishSkill(scope, sk.skillId, sk.version);

    const safetyLedger = { state: initialSafety() };
    const budgetLedger = { state: initialBudget() };

    // Normal execution succeeds through Track A safety + budget
    const ctx = createTrackASafetySkillContext({
      safetyLedger,
      budgetLedger,
      rootTaskId: "root-skill-1",
      now: () => 1_700_000_000_000,
      deadline: 1_700_000_060_000,
      limits: [
        { scope: "installation", period: "day", cost: 100, calls: 10 },
        { scope: "root:root-skill-1", period: "lifetime", cost: 100, calls: 10 }
      ],
      checkStepPermission: () => "Automatic"
    });
    const okRes = await executeSkill(activeSkill, {}, "root-skill-1", ctx);
    expect(okRes.status).toBe("completed");

    // Trigger Track A Emergency Stop -> skill halts immediately
    safetyLedger.state = setStopped(safetyLedger.state, true);
    const stoppedRes = await executeSkill(activeSkill, {}, "root-skill-1", ctx);
    expect(stoppedRes.status).toBe("stopped");
  });

  test("dispatches routed Track C skill jobs directly into Track A run-engine ledger and rejects cross-team delegation", () => {
    const registry = new SkillRegistry();
    const scope = { installationId: "inst-1", scopeType: "personal" as const, ownerAccountId: "acc-mina" };
    const sk = registry.createSkill(scope, {
      name: "Release Gate Audit",
      kind: "Workflow",
      inputs: [],
      outputs: [{ name: "summary", type: "text" }],
      steps: [{ id: "s1", type: "Analyze", label: "Check approvals" }]
    });
    const activeSkill = registry.publishSkill(scope, sk.skillId, sk.version);

    const members = [
      {
        agentId: "agent-pm",
        deploymentId: "dep-personal-1",
        teamScopeKey: "inst-1:personal:acc-mina",
        roleId: "PM" as const,
        teamRole: "member" as const,
        groups: [],
        lifecycleStatus: "Active" as const,
        runtimeStatus: "Idle" as const,
        autonomyLevel: "B" as const,
        authorizedBackupAgentId: null
      },
      {
        agentId: "agent-shared-qa",
        deploymentId: "dep-shared-pay",
        teamScopeKey: "inst-1:shared:proj-pay",
        roleId: "QA Engineer" as const,
        teamRole: "reviewer" as const,
        groups: [],
        lifecycleStatus: "Active" as const,
        runtimeStatus: "Idle" as const,
        autonomyLevel: "B" as const,
        authorizedBackupAgentId: null
      }
    ];

    const gate = {
      now: 1_700_000_000_000,
      authorized: true,
      approvalValid: true,
      inputVersion: "rev-1",
      limits: [
        { scope: "installation", period: "day" as const, cost: 100, calls: 10 },
        { scope: "root:task-root-1", period: "lifetime" as const, cost: 100, calls: 10 }
      ],
      maxCost: 10
    };

    const ok = dispatchRoutedSkillToRunEngine(initialLedger(), {
      routing: {
        taskId: "task-root-1",
        teamDeploymentId: "dep-personal-1",
        teamScopeKey: "inst-1:personal:acc-mina",
        leaderMode: "ai_leader",
        leaderAgentId: "agent-pm",
        triggerType: "direct_request"
      },
      members,
      skill: activeSkill,
      rootTaskId: "task-root-1",
      runId: "run-1",
      callId: "call-1",
      sourceRefs: ["PAY-142#c1"],
      deadline: 1_700_000_060_000,
      gate
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.assigneeId).toBe("agent-pm");
      expect(runStatus(ok.ledger, "run-1")).toBe("queued");
    }

    // Cross-team delegation into shared team agent is blocked before touching run-engine ledger
    const blocked = dispatchRoutedSkillToRunEngine(initialLedger(), {
      routing: {
        taskId: "task-root-2",
        teamDeploymentId: "dep-personal-1",
        teamScopeKey: "inst-1:personal:acc-mina",
        leaderMode: "ai_leader",
        leaderAgentId: "agent-pm",
        explicitNomineeId: "agent-shared-qa",
        triggerType: "delegation"
      },
      members,
      skill: activeSkill,
      rootTaskId: "task-root-2",
      runId: "run-2",
      callId: "call-2",
      sourceRefs: ["PAY-142#c1"],
      deadline: 1_700_000_060_000,
      gate
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe("CROSS_TEAM_DELEGATION_FORBIDDEN");
    }
  });
});
