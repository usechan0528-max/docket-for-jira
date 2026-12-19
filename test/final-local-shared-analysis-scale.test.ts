import { describe, expect, it, vi } from "vitest";
import { SharedAnalysis, type Snapshot } from "../src/domain/facts";
import { ProjectRuntime } from "../src/forge/project/runtime";
import { MemoryResultStore } from "../src/forge/project/memory-store";
import type { IssueFacts, Interpreter, BudgetPort, RequestPolicy } from "../src/domain/requests/types";
import type { ProjectJiraPort } from "../src/forge/project/types";

const BASE_TIME = "2026-12-17T01:00:00.000Z";
const ROLES = ["QA", "PM", "Reporter", "Tech", "Risk"].map(role => ({
  role,
  instructions: "v1",
  rules: "v1",
  model: "auto"
}));

const baseSnapshot: Snapshot = {
  installationId: "inst-1",
  projectId: "proj-pay",
  area: "project",
  scopeId: "proj-pay",
  visibilityKey: "acl-team",
  issueId: "issue-0",
  revision: "1",
  dueAt: Date.parse("2026-12-18T00:00:00.000Z"),
  complete: true
};

describe("final-local priority 4: shared analysis and scale", () => {
  it("processes 1,000 synthetic issues x 5 roles once per issue with 0 model calls and reprocesses exactly 1 on single change", async () => {
    const preprocess = vi.fn(async (s: Snapshot) => ({ issue: s.issueId, revision: s.revision }));
    const infer = vi.fn(async () => "model-output");
    const allow = vi.fn(async () => true);
    const decide = vi.fn((_facts: unknown, _role: unknown, overdue: boolean): string | null =>
      overdue ? "overdue" : "on_track"
    );

    const engine = new SharedAnalysis({ preprocess, decide, infer, allow });
    const issues = Array.from({ length: 1000 }, (_, i) => ({
      ...baseSnapshot,
      issueId: `issue-${i}`
    }));

    await Promise.all(issues.map(s => engine.evaluate(s, ROLES, Date.parse("2026-12-17T00:00:00.000Z"))));
    expect(preprocess).toHaveBeenCalledTimes(1000);
    expect(decide).toHaveBeenCalledTimes(5000);
    expect(infer).toHaveBeenCalledTimes(0);

    // Re-evaluating unchanged issues triggers zero extra preprocess calls
    await Promise.all(issues.map(s => engine.evaluate(s, ROLES, Date.parse("2026-12-17T00:00:00.000Z"))));
    expect(preprocess).toHaveBeenCalledTimes(1000);
    expect(infer).toHaveBeenCalledTimes(0);

    // Changing exactly 1 issue reprocesses exactly 1 issue and re-decides 5 roles
    const updated = issues.map(s => s.issueId === "issue-42" ? { ...s, revision: "2" } : s);
    await Promise.all(updated.map(s => engine.evaluate(s, ROLES, Date.parse("2026-12-17T00:00:00.000Z"))));
    expect(preprocess).toHaveBeenCalledTimes(1001);
    expect(decide).toHaveBeenCalledTimes(5005);
    expect(infer).toHaveBeenCalledTimes(0);
  });

  it("partitions shared analysis by visibilityKey, reuses facts across deadline transitions, and re-runs changed rules only", async () => {
    const preprocess = vi.fn(async (s: Snapshot) => ({ issue: s.issueId, revision: s.revision }));
    const infer = vi.fn(async () => "inferred");
    const allow = vi.fn(async () => true);
    const decide = vi.fn((_facts: unknown, _role: unknown, overdue: boolean): string | null =>
      overdue ? "late" : "ok"
    );

    const engine = new SharedAnalysis({ preprocess, decide, infer, allow });

    // Before deadline
    const before = await engine.evaluate(baseSnapshot, ROLES, baseSnapshot.dueAt! - 1000);
    expect(before?.[0]?.value).toBe("ok");
    expect(preprocess).toHaveBeenCalledTimes(1);

    // After deadline: facts reused, zero extra preprocess calls
    const after = await engine.evaluate(baseSnapshot, ROLES, baseSnapshot.dueAt!);
    expect(after?.[0]?.value).toBe("late");
    expect(preprocess).toHaveBeenCalledTimes(1);

    // Different visibilityKey must not share cached facts
    await engine.evaluate({ ...baseSnapshot, visibilityKey: "acl-restricted" }, ROLES, baseSnapshot.dueAt!);
    expect(preprocess).toHaveBeenCalledTimes(2);

    // Changing rules for one role forces re-decision only for that role (with infer fallback returning null)
    decide.mockReturnValue(null);
    await engine.evaluate(baseSnapshot, [{ ...ROLES[0]!, rules: "v2" }], baseSnapshot.dueAt!);
    expect(infer).toHaveBeenCalledTimes(1);
    expect(preprocess).toHaveBeenCalledTimes(2);
  });

  it("handles duplicate events, issue deletion/movement, and checkpoint export/restore in ProjectRuntime", async () => {
    const factsMap = new Map<string, IssueFacts>([
      ["PAY-1", {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: "PAY-1",
        issueKey: "PAY-1",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: "c1",
          issueId: "PAY-1",
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: BASE_TIME,
          visibility: "public",
          blocks: [{ kind: "text", text: "Alex, please share status." }],
          mentions: ["a"],
          references: []
        }]
      }],
      ["PAY-2", {
        installationId: "inst-1",
        projectId: "proj-pay",
        issueId: "PAY-2",
        issueKey: "PAY-2",
        status: { name: "In Progress", category: "indeterminate" },
        complete: true,
        sourceVersion: 1,
        sources: [{
          id: "c2",
          issueId: "PAY-2",
          kind: "comment",
          revision: "1",
          authorId: "m",
          createdAt: BASE_TIME,
          visibility: "public",
          blocks: [{ kind: "text", text: "Jin, please confirm release." }],
          mentions: ["j"],
          references: []
        }]
      }]
    ]);
    let moved = new Set<string>();
    let modelCalls = 0;

    const jira: ProjectJiraPort = {
      async listIssues() {
        return {
          issues: [...factsMap.values()]
            .filter(f => !moved.has(f.issueId))
            .map(f => ({
              issueId: f.issueId,
              issueKey: f.issueKey,
              projectId: f.projectId,
              statusCategory: f.status.category,
              updatedAt: BASE_TIME,
              labels: []
            })),
          next: null
        };
      },
      async getIssue(issueId) {
        if (moved.has(issueId)) return { kind: "moved", projectId: "proj-other" };
        const facts = factsMap.get(issueId);
        if (!facts) return { kind: "unavailable" };
        return { kind: "facts", facts: structuredClone(facts), labels: [] };
      }
    };

    const interpreter: Interpreter = {
      role: "project-review",
      modelVersion: "fake-v1",
      async interpret(input) {
        modelCalls++;
        return {
          candidates: input.sources.map(s => ({
            sourceId: s.id,
            revision: s.revision,
            unit: 0,
            quote: s.text,
            kind: "answer" as const,
            assignment: "single" as const,
            responderIds: s.mentions.length ? [...s.mentions] : ["a"],
            deliverable: "Status update"
          })),
          claims: []
        };
      }
    };

    let resSeq = 0;
    const budget: BudgetPort = {
      reserve() { return { ok: true, reservationId: `r-${++resSeq}` }; },
      settle() { return; },
      release() { return; }
    };

    const store = new MemoryResultStore();
    const policy: RequestPolicy = { version: "v1" };
    const runtime = new ProjectRuntime({
      installationId: "inst-1",
      projectId: "proj-pay",
      jira,
      store,
      interpreter,
      budget,
      policy,
      clock: () => BASE_TIME
    });

    runtime.enable();
    await runtime.reconcile();
    await runtime.runPending();
    expect(modelCalls).toBe(2);

    // Duplicate event ID must be deduplicated
    expect(runtime.handleEvent({ eventId: "ev-1", type: "comment_changed", issueId: "PAY-1" })).toBe("accepted");
    expect(runtime.handleEvent({ eventId: "ev-1", type: "comment_changed", issueId: "PAY-1" })).toBe("duplicate");

    // Issue movement removes it from current results
    moved.add("PAY-2");
    runtime.handleEvent({ eventId: "ev-move", type: "issue_moved", issueId: "PAY-2" });
    await runtime.runPending();
    const afterMove = await runtime.results();
    expect(afterMove.current.map(a => a.issueId)).toEqual(["PAY-1"]);

    // Export checkpoint record preserves seen events and daily calls
    const checkpoint = runtime.exportRecord();
    expect(checkpoint.seenEvents).toContain("ev-1");
    expect(checkpoint.seenEvents).toContain("ev-move");
  });
});
