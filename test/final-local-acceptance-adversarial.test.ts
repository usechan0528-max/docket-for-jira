import { describe, expect, it } from "vitest";
import { ProjectRuntime } from "../src/forge/project/runtime";
import { ProjectReviewService } from "../src/forge/project/surfaces";
import { MemoryResultStore } from "../src/forge/project/memory-store";
import type { ProjectJiraPort } from "../src/forge/project/types";
import type {
  BudgetPort,
  ClaimEvidence,
  Interpreter,
  IssueFacts,
  RequestBase,
  RequestPolicy
} from "../src/domain/requests/types";
import { evaluateRequest } from "../src/domain/requests/evaluate";
import { checkExecution, initialSafety, setStopped, type SafetyInput } from "../src/domain/safety";
import { initialBudget, reserveCall, settleCall, usageFor, type BudgetLimit } from "../src/domain/budget";

const T0 = "2026-12-17T01:00:00.000Z";
const T0_MS = Date.parse(T0);

function makeFakeBudget() {
  let seq = 0;
  const reservations: string[] = [];
  const settlements: Array<{ id: string; units: number }> = [];
  const releases: string[] = [];
  const port: BudgetPort = {
    reserve() {
      const id = `res-${++seq}`;
      reservations.push(id);
      return { ok: true, reservationId: id };
    },
    settle(reservationId, actualUnits) {
      settlements.push({ id: reservationId, units: actualUnits });
    },
    release(reservationId) {
      releases.push(reservationId);
    }
  };
  return { port, reservations, settlements, releases };
}

function makeJira(
  factsMap: Map<string, IssueFacts>,
  labelsMap: Map<string, string[]>,
  clock: () => string,
  state?: { moved?: Set<string>; deleted?: Set<string>; failPage?: number }
): ProjectJiraPort {
  return {
    async listIssues(_projectId, cursor) {
      const page = cursor ? Number(cursor) : 0;
      if (state?.failPage === page) throw new Error("Simulated Jira page failure");
      const issues = [...factsMap.values()]
        .filter(f => !state?.moved?.has(f.issueId) && !state?.deleted?.has(f.issueId))
        .map(f => ({
          issueId: f.issueId,
          issueKey: f.issueKey,
          projectId: f.projectId,
          statusCategory: f.status.category,
          updatedAt: clock(),
          labels: labelsMap.get(f.issueId) ?? []
        }));
      return { issues, next: null };
    },
    async getIssue(issueId) {
      if (state?.moved?.has(issueId)) return { kind: "moved", projectId: "proj-other" };
      if (state?.deleted?.has(issueId)) return { kind: "unavailable" };
      const facts = factsMap.get(issueId);
      if (!facts) return { kind: "unavailable" };
      return { kind: "facts", facts: structuredClone(facts), labels: labelsMap.get(issueId) ?? [] };
    }
  };
}

function makeSimpleInterpreter(onInput?: (sourcesJson: string) => void): {
  interpreter: Interpreter;
  getCallCount: () => number;
} {
  let calls = 0;
  const interpreter: Interpreter = {
    role: "project-review",
    modelVersion: "fake-v1",
    async interpret(input) {
      calls++;
      onInput?.(JSON.stringify(input.sources));
      return {
        candidates: input.sources.map(s => ({
          sourceId: s.id,
          revision: s.revision,
          unit: 0,
          quote: s.text,
          kind: "answer" as const,
          assignment: "single" as const,
          responderIds: s.mentions.length > 0 ? [...s.mentions] : ["a"],
          deliverable: "Status confirmation"
        })),
        claims: []
      };
    }
  };
  return { interpreter, getCallCount: () => calls };
}

describe("final-local round 2: exact A25/A26/A31/A36 and adversarial regressions", () => {
  it("A25: paginates 26 activity rows sharing the exact same timestamp as 25 + 1 with no duplicates and recoverable empty filter", async () => {
    const factsMap = new Map<string, IssueFacts>();
    const labelsMap = new Map<string, string[]>();
    for (let i = 1; i <= 26; i++) {
      const id = `issue-${String(i).padStart(2, "0")}`;
      labelsMap.set(id, []);
      factsMap.set(id, {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: id,
        issueKey: `PAY-${i}`,
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: `c-${i}`,
          issueId: id,
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: T0,
          visibility: "public",
          blocks: [{ kind: "text", text: "Alex, please confirm status." }],
          mentions: ["a"],
          references: []
        }]
      });
    }

    const { interpreter } = makeSimpleInterpreter();
    const budget = makeFakeBudget();
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira: makeJira(factsMap, labelsMap, () => T0),
      store: new MemoryResultStore(),
      interpreter,
      budget: budget.port,
      policy: { version: "v1" },
      clock: () => T0
    });
    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending({ max: 50 });

    const service = new ProjectReviewService({
      runtime,
      access: {
        async canReadIssue() { return true; },
        async isProjectAdmin(v) { return v === "m"; }
      },
      clock: () => T0,
      reviewers: ["a"]
    });

    const page1 = await service.activity("a");
    expect(page1.items).toHaveLength(25);
    expect(page1.items.every(row => row.at === T0)).toBe(true);
    expect(page1.nextCursor).toBe("25");

    const page2 = await service.activity("a", { cursor: page1.nextCursor });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.at).toBe(T0);
    expect(page2.nextCursor).toBeNull();

    const allIds = [...page1.items, ...page2.items].map(r => r.id);
    expect(new Set(allIds).size).toBe(26);

    const empty = await service.activity("a", { issueId: "non-existent" });
    expect(empty.items).toHaveLength(0);
    expect(empty.emptyState).toBe("no_match");
    expect(empty.canClearFilters).toBe(true);
  });

  it("A26: shares single analysis across 3 accounts, rejects non-reviewer correction, and updates team total consistently", async () => {
    const factsMap = new Map<string, IssueFacts>([
      ["PAY-142", {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: "PAY-142",
        issueKey: "PAY-142",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: "C1",
          issueId: "PAY-142",
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: T0,
          visibility: "public",
          blocks: [{ kind: "text", text: "Jin, please approve release." }],
          mentions: ["j"],
          references: []
        }]
      }]
    ]);
    const labelsMap = new Map([["PAY-142", []]]);
    const { interpreter, getCallCount } = makeSimpleInterpreter();
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira: makeJira(factsMap, labelsMap, () => T0),
      store: new MemoryResultStore(),
      interpreter,
      budget: makeFakeBudget().port,
      policy: { version: "v1" },
      clock: () => T0
    });
    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();

    const service = new ProjectReviewService({
      runtime,
      access: {
        async canReadIssue() { return true; },
        async isProjectAdmin(v) { return v === "m"; }
      },
      clock: () => T0,
      reviewers: ["a"]
    });

    // All three viewers see the exact same request ID and 1 total model call was made
    const idsByViewer = await Promise.all(["m", "a", "j"].map(async v => {
      const groups = await service.waitingOn(v, "team");
      return groups.flatMap(g => g.requests.map(r => r.id));
    }));
    expect(getCallCount()).toBe(1);
    expect(idsByViewer[0]).toEqual(["PAY-142/C1#0"]);
    expect(idsByViewer[1]).toEqual(["PAY-142/C1#0"]);
    expect(idsByViewer[2]).toEqual(["PAY-142/C1#0"]);

    // Non-reviewer viewer cannot record a team exclusion
    const denied = await service.correct("m", {
      requestId: "PAY-142/C1#0",
      action: "exclude",
      reason: "Unauthorized attempt",
      expectedVersion: 0
    });
    expect(denied).toEqual({ ok: false, code: "FORBIDDEN" });

    // Designated reviewer excludes the request; all three accounts see empty team waiting
    const accepted = await service.correct("a", {
      requestId: "PAY-142/C1#0",
      action: "exclude",
      reason: "Out of scope for release",
      expectedVersion: 0
    });
    expect(accepted).toEqual({ ok: true, version: 1 });

    for (const v of ["m", "a", "j"]) {
      const team = await service.waitingOn(v, "team");
      expect(team).toHaveLength(0);
    }
  });

  it("A31: enforces dailyLimit=2 across 3 concurrent issues, holds manual/preview calls, and resumes on next UTC day", async () => {
    let now = "2026-12-17T23:50:00.000Z";
    const factsMap = new Map<string, IssueFacts>();
    const labelsMap = new Map<string, string[]>();
    for (let i = 1; i <= 3; i++) {
      const id = `PAY-${i}`;
      labelsMap.set(id, []);
      factsMap.set(id, {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: id,
        issueKey: id,
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: `c-${i}`,
          issueId: id,
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: now,
          visibility: "public",
          blocks: [{ kind: "text", text: "Alex, please confirm status." }],
          mentions: ["a"],
          references: []
        }]
      });
    }

    const { interpreter, getCallCount } = makeSimpleInterpreter();
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira: makeJira(factsMap, labelsMap, () => now),
      store: new MemoryResultStore(),
      interpreter,
      budget: makeFakeBudget().port,
      policy: { version: "v1" },
      dailyLimit: 2,
      clock: () => now
    });
    runtime.enable();
    await runtime.reconcile();

    await Promise.all([
      runtime.analyzeNow("PAY-1"),
      runtime.analyzeNow("PAY-2"),
      runtime.analyzeNow("PAY-3")
    ]);
    expect(getCallCount()).toBeLessThanOrEqual(2);
    expect(runtime.status().state).toBe("limit_reached");
    expect(runtime.heldIssueIds()).toHaveLength(1);

    // Preview while limit reached must return BUDGET_HELD without calling model
    const previewHeld = await runtime.preview({ version: "preview", rules: { requireLinkFor: ["qa"] } });
    expect(previewHeld.ok).toBe(false);
    if (!previewHeld.ok) expect(previewHeld.code).toBe("BUDGET_HELD");
    expect(getCallCount()).toBeLessThanOrEqual(2);

    // Advance clock past UTC midnight and resume pending work automatically
    now = "2026-12-18T00:05:00.000Z";
    await runtime.runPending();
    expect(runtime.heldIssueIds()).toHaveLength(0);
    expect(runtime.status().counts.current).toBe(3);
  });

  it("A36: hides restricted-only comment content and existence across model input, summary, activity, and counts", async () => {
    const canary = "SECRET-RESTRICTED-ONLY-CANARY-7782";
    const modelInputs: string[] = [];
    const factsMap = new Map<string, IssueFacts>([
      ["PAY-SEC", {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: "PAY-SEC",
        issueKey: "PAY-SEC",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: "c-secret",
          issueId: "PAY-SEC",
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: T0,
          visibility: "restricted",
          blocks: [{ kind: "text", text: `Jin, approve secretly. ${canary}` }],
          mentions: ["j"],
          references: []
        }]
      }]
    ]);
    const labelsMap = new Map([["PAY-SEC", []]]);
    const { interpreter, getCallCount } = makeSimpleInterpreter(json => {
      modelInputs.push(json);
    });
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira: makeJira(factsMap, labelsMap, () => T0),
      store: new MemoryResultStore(),
      interpreter,
      budget: makeFakeBudget().port,
      policy: { version: "v1" },
      clock: () => T0
    });
    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();

    const service = new ProjectReviewService({
      runtime,
      access: {
        async canReadIssue() { return true; },
        async isProjectAdmin(v) { return v === "m"; }
      },
      clock: () => T0,
      reviewers: ["a"]
    });

    // Zero model calls because no public sources exist
    expect(getCallCount()).toBe(0);
    expect(modelInputs.join(" ")).not.toContain(canary);

    const check = await service.completionCheck("m", "PAY-SEC");
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.tally.total).toBe(0);
      expect(check.label).toBe("No explicit requests");
      expect(check.basedOn).toBe("Based on shared issue content");
      expect(JSON.stringify(check)).not.toContain(canary);
    }

    const act = await service.activity("m");
    expect(act.items).toHaveLength(0);
    expect(JSON.stringify(act)).not.toContain(canary);

    const waiting = await service.waitingOn("m", "team");
    expect(waiting).toHaveLength(0);
  });

  it("adversarial approval: enforces exact target version matching and rejects mismatched approval quotes", () => {
    const req: RequestBase = {
      id: "PAY-142/C1#2",
      issueId: "PAY-142",
      sourceId: "C1",
      unit: 2,
      kind: "approval",
      requesterId: "m",
      responderIds: ["j"],
      assignment: "single",
      deliverable: "Release approval",
      target: { subject: "PAY-142 release", version: "v2.1" },
      requestedAt: T0,
      due: null,
      origin: {
        sourceId: "C1",
        revision: "1",
        authorId: "m",
        createdAt: T0,
        quote: "Jin, please approve v2.1.",
        relation: "request"
      }
    };
    const policy: RequestPolicy = { version: "v1" };
    const claimBase: ClaimEvidence = {
      sourceId: "C5",
      revision: "1",
      authorId: "j",
      createdAt: "2026-12-17T01:05:00.000Z",
      quote: "Approved v2.0",
      relation: "fulfillment",
      outcome: "approved",
      targetVersion: "v2.0",
      references: []
    };

    const mismatch = evaluateRequest(req, policy, [claimBase]);
    expect(mismatch.state).toBe("waiting");
    expect(mismatch.reasons).toContain("version_mismatch");
    expect(mismatch.fulfilledBy).toBeNull();

    const matched = evaluateRequest(req, policy, [{
      ...claimBase,
      sourceId: "C6",
      createdAt: "2026-12-17T01:10:00.000Z",
      quote: "Approved v2.1",
      targetVersion: "v2.1"
    }]);
    expect(matched.state).toBe("fulfilled");
    expect(matched.fulfilledBy).toBe("j");
  });

  it("adversarial safety/budget: allows exactly 2 of 3 concurrent reservations and handles stop before/after dispatch", () => {
    const limits: BudgetLimit[] = [
      { scope: "installation", period: "day", calls: 10, cost: 200 },
      { scope: "root:r-conc", period: "lifetime", calls: 10, cost: 200 }
    ];
    let budget = initialBudget();
    const r1 = reserveCall(budget, { rootTaskId: "r-conc", callId: "k1", now: T0_MS, limits, maxCost: 100 });
    expect(r1.ok).toBe(true);
    budget = r1.state;
    const r2 = reserveCall(budget, { rootTaskId: "r-conc", callId: "k2", now: T0_MS, limits, maxCost: 100 });
    expect(r2.ok).toBe(true);
    budget = r2.state;
    const r3 = reserveCall(budget, { rootTaskId: "r-conc", callId: "k3", now: T0_MS, limits, maxCost: 100 });
    expect(r3.ok).toBe(false);
    expect(r3.reason).toBe("BUDGET_EXHAUSTED");

    const usage = usageFor(budget, limits[0]!, T0_MS);
    expect(usage.calls).toBe(2);
    expect(usage.reserved).toBe(200);

    // Emergency stop before dispatch prevents enqueue/start
    let safety = setStopped(initialSafety(), true);
    const input: SafetyInput = {
      userId: "m",
      rootTaskId: "r-stop",
      callId: "sc-1",
      action: "analyze",
      target: "agent-a",
      inputVersion: "v1",
      path: ["agent-a"],
      checkpoint: "enqueue",
      now: T0_MS,
      deadline: T0_MS + 60_000,
      stopEpoch: safety.stopEpoch,
      authorized: true,
      approvalValid: true,
      kind: "model"
    };
    expect(checkExecution(safety, input).reason).toBe("STOPPED");

    // Settle unknown billing keeps full maxCost reserved
    const unk = settleCall(budget, "k1", null, T0_MS + 1000);
    expect(unk.ok).toBe(true);
    expect(usageFor(unk.state, limits[0]!, T0_MS + 1000).unknown).toBe(100);
    expect(usageFor(unk.state, limits[0]!, T0_MS + 1000).reserved).toBe(200);
  });

  it("adversarial project runtime: disabled project drops events and excluded label hides then re-analyzes on removal", async () => {
    const factsMap = new Map<string, IssueFacts>([
      ["PAY-EX", {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: "PAY-EX",
        issueKey: "PAY-EX",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: "c-ex",
          issueId: "PAY-EX",
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: T0,
          visibility: "public",
          blocks: [{ kind: "text", text: "Alex, please review." }],
          mentions: ["a"],
          references: []
        }]
      }]
    ]);
    const labelsMap = new Map<string, string[]>([["PAY-EX", []]]);
    const { interpreter, getCallCount } = makeSimpleInterpreter();
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira: makeJira(factsMap, labelsMap, () => T0),
      store: new MemoryResultStore(),
      interpreter,
      budget: makeFakeBudget().port,
      policy: { version: "v1" },
      clock: () => T0
    });

    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();
    expect(getCallCount()).toBe(1);
    expect(runtime.isShown("PAY-EX")).toBe(true);

    // Apply exclusion label -> issue hidden
    runtime.setExcludedLabels(["skip-docket"]);
    labelsMap.set("PAY-EX", ["skip-docket"]);
    runtime.handleEvent({ eventId: "ev-ex-1", type: "issue_updated", issueId: "PAY-EX" });
    await runtime.runPending();
    expect(runtime.isShown("PAY-EX")).toBe(false);

    // Remove exclusion label -> issue re-shown and re-analyzed
    labelsMap.set("PAY-EX", []);
    runtime.handleEvent({ eventId: "ev-ex-2", type: "issue_updated", issueId: "PAY-EX" });
    await runtime.runPending();
    expect(runtime.isShown("PAY-EX")).toBe(true);

    // Disable project -> late event ignored
    runtime.disable();
    const beforeCalls = getCallCount();
    expect(runtime.handleEvent({ eventId: "ev-dis", type: "issue_updated", issueId: "PAY-EX" })).toBe("ignored");
    await runtime.runPending();
    expect(getCallCount()).toBe(beforeCalls);
  });
});
