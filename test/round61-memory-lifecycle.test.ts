import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost, type TrackCHostPorts } from "../src/forge/track-c-host";

// Synthetic accounts, projects and tasks only. No Jira or model is called.
const NOW = Date.parse("2026-12-19T09:00:00Z");
const HOUR = 3_600_000;

function world(options: { ports?: TrackCHostPorts } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = NOW;
  const access = new Set(["43", "44"]);
  const host = () => new TrackCPersistentHost(revisions, { nowMs: () => now, ports: options.ports });
  const personal = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
  const actor = { accountId: "mina", installationId: "inst" };
  const call = (name: string, fields: Record<string, unknown> = {}, scope: any = personal): Promise<any> =>
    liveOperation(host(), scope, actor, name, fields, async project => access.has(project));
  return { call, host, personal, access, advance: (ms: number) => { now += ms; },
    raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

async function remembered(call: (name: string, fields?: Record<string, unknown>) => Promise<any>, text: string,
  decision: Record<string, unknown> = { memoryScope: "project_only", projectId: "43" }, agentId = "agent-pm") {
  const { proposalId } = await call("memory.propose", { agentId, text });
  return call("memory.decide", { proposalId, decision: "approve", ...decision });
}

test("a disabled memory is re-enabled by the user and every lifecycle step is recorded", async () => {
  const { call, advance } = world();
  const saved = await remembered(call, "Lead with three bullets");
  expect(saved.history).toMatchObject([{ action: "create", version: 1 }]);
  advance(HOUR);
  await call("memory.edit", { memoryId: saved.memoryId, text: "Lead with two bullets", expectedVersion: 1 });
  await call("memory.disable", { memoryId: saved.memoryId });
  const listed = await call("memory.list", { projectId: "43" });
  expect(listed.memories).toEqual([]);
  // A disabled entry is listed without its text and is not applied.
  expect(listed.disabled).toMatchObject([{ memoryId: saved.memoryId, status: "Disabled", text: null }]);

  const enabled = await call("memory.enable", { memoryId: saved.memoryId });
  expect(enabled).toMatchObject({ status: "Active", text: "Lead with two bullets", version: 2 });
  expect(enabled.history.map((h: { action: string }) => h.action)).toEqual(["create", "edit", "disable", "enable"]);
  expect((await call("memory.list", { projectId: "43" })).memories).toMatchObject([{ memoryId: saved.memoryId }]);
  // Only a disabled entry can be enabled.
  await expect(call("memory.enable", { memoryId: saved.memoryId })).rejects.toThrow();
});

test("a deleted memory is never restored by enable, edit or a repeated agent proposal", async () => {
  const { call, host, personal, raw } = world();
  const proposal = await host().knowledgeMemory.proposeAgentMemory(personal,
    { agentId: "agent-pm", patternKey: "short-summaries", text: "Prefers short summaries first" });
  expect(proposal).toMatchObject({ status: "Pending", source: "pattern_suggestion" });
  // The same improvement is not proposed twice while one is waiting.
  expect(await host().knowledgeMemory.proposeAgentMemory(personal,
    { agentId: "agent-pm", patternKey: "short-summaries", text: "Prefers short summaries first" })).toBeNull();
  const saved = await call("memory.decide", { proposalId: proposal!.proposalId, decision: "approve", memoryScope: "agent_common" });
  await call("memory.disable", { memoryId: saved.memoryId });
  await call("memory.delete", { memoryId: saved.memoryId });

  await expect(call("memory.enable", { memoryId: saved.memoryId })).rejects.toThrow();
  await expect(call("memory.edit", { memoryId: saved.memoryId, text: "Prefers short summaries first", expectedVersion: 1 })).rejects.toThrow();
  expect(await host().knowledgeMemory.proposeAgentMemory(personal,
    { agentId: "agent-pm", patternKey: "short-summaries", text: "Prefers short summaries first" })).toBeNull();
  for (let i = 0; i < 4; i += 1)
    expect(await host().knowledgeMemory.recordPatternObservation(personal,
      { agentId: "agent-pm", patternKey: "short-summaries", suggestedText: "Prefers short summaries first" })).toBeNull();
  expect(await call("memory.list", {})).toMatchObject({ proposals: [], memories: [], disabled: [] });
  expect(raw()).not.toContain("short summaries");
});

test("enabling or listing project memory follows the caller's current project access", async () => {
  const { call, access } = world();
  const saved = await remembered(call, "Release notes go to the QA lead first");
  await call("memory.disable", { memoryId: saved.memoryId });
  access.delete("43");
  await expect(call("memory.enable", { memoryId: saved.memoryId })).rejects.toThrow();
  await expect(call("memory.list", { projectId: "43" })).rejects.toThrow();
  // Without the project, no project memory is listed or applied, and removal still works.
  expect(await call("memory.list", {})).toMatchObject({ memories: [], disabled: [] });
  access.add("43");
  await call("memory.enable", { memoryId: saved.memoryId });
  access.delete("43");
  await expect(call("memory.edit", { memoryId: saved.memoryId, text: "Changed", expectedVersion: 1 })).rejects.toThrow();
  await call("memory.delete", { memoryId: saved.memoryId });
});

test("an approval without a scope is saved for the named project only", async () => {
  const { call } = world();
  const first = await call("memory.propose", { agentId: "agent-pm", text: "Use the release checklist" });
  expect(first.recommendedScope).toBe("project_only");
  // No scope and no project: nothing is guessed.
  await expect(call("memory.decide", { proposalId: first.proposalId, decision: "approve" })).rejects.toThrow();
  const saved = await call("memory.decide", { proposalId: first.proposalId, decision: "approve", projectId: "43" });
  expect(saved).toMatchObject({ memoryScope: "project_only", projectId: "43" });
  expect((await call("memory.list", { projectId: "44" })).memories).toEqual([]);
  expect((await call("memory.list", {})).memories).toEqual([]);
});

test("agent-common memory refuses identifiers, links and quoted source text", async () => {
  const { call } = world();
  const refused = [
    "For PAY-142 answer first",
    "Ping mina@example.com before release",
    "See https://example.atlassian.net/browse/secret for the template",
    "Ask account 5b10ac8d82e05b22cc7d4ef5 to approve",
    "Ask 712020:0a1b2c3d-1111-2222-3333-444455556666 to approve",
    "Customer ticket 48213377 needs a table",
    "The customer wrote \"we will cancel the contract unless the invoice export is fixed by Friday\"",
    "> We will cancel the contract unless the export is fixed"
  ];
  for (const text of refused) {
    const { proposalId } = await call("memory.propose", { agentId: "agent-pm", text });
    await expect(call("memory.decide", { proposalId, decision: "approve", memoryScope: "agent_common" }), text).rejects.toThrow();
    // The same text is still allowed for one project, where the source is already visible.
    expect(await call("memory.decide", { proposalId, decision: "approve", memoryScope: "project_only", projectId: "43" }))
      .toMatchObject({ memoryScope: "project_only" });
  }
  const common = await remembered(call, "Lead with three bullets", { memoryScope: "agent_common" });
  for (const text of refused)
    await expect(call("memory.edit", { memoryId: common.memoryId, text, expectedVersion: 1 })).rejects.toThrow();
  expect((await call("memory.list", { projectId: "44" })).memories.map((m: { text: string }) => m.text))
    .toEqual(["Lead with three bullets"]);
});

test("memory is kept per agent and only for agents the caller owns", async () => {
  const { call, host, personal } = world();
  await host().saveDefinition(personal, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  const agents = (await call("memory.agents")).agents;
  expect(agents.map((a: { agentId: string }) => a.agentId)).toEqual(["agent-pm", "default-work-coach", "agent-1"]);
  await expect(call("memory.propose", { agentId: "someone-elses-agent", text: "x" })).rejects.toThrow();
  await expect(call("memory.list", { agentId: "someone-elses-agent" })).rejects.toThrow();

  await remembered(call, "Summaries as tables", { memoryScope: "agent_common" }, "agent-1");
  await remembered(call, "Lead with three bullets", { memoryScope: "agent_common" });
  expect((await call("memory.list", { agentId: "agent-1" })).memories.map((m: { text: string }) => m.text)).toEqual(["Summaries as tables"]);
  expect((await call("memory.list", {})).memories.map((m: { text: string }) => m.text)).toEqual(["Lead with three bullets"]);
});

test("memory operations stay personal and are refused in a shared team scope", async () => {
  const { call, raw } = world();
  const shared = { scopeType: "shared", projectId: "43", installationId: "inst" };
  const saved = await remembered(call, "Lead with three bullets", { memoryScope: "agent_common" });
  const before = raw();
  for (const [name, fields] of [
    ["memory.list", {}], ["memory.agents", {}], ["memory.propose", { agentId: "agent-pm", text: "Shared note" }],
    ["memory.edit", { memoryId: saved.memoryId, text: "x", expectedVersion: 1 }], ["memory.enable", { memoryId: saved.memoryId }],
    ["memory.disable", { memoryId: saved.memoryId }], ["memory.delete", { memoryId: saved.memoryId }]
  ] as const) await expect(call(name, fields, shared), name).rejects.toThrow("NOT_AVAILABLE");
  expect(raw()).toBe(before);
});

const slowReplies = (): TrackCHostPorts => ({
  taskSnapshot: async () => ({
    fingerprint: "f1", tasks: [],
    samples: ["t1", "t2", "t3"].map((taskId, i) => ({
      taskId, ownerAccountId: "mina", createdAtMs: NOW - (i + 2) * 86_400_000, completedAtMs: NOW - 86_400_000,
      planned: true, initialDueMs: null, currentDueMs: null, requestedAtMs: NOW - (i + 2) * 86_400_000,
      firstResponseAtMs: NOW - (i + 2) * 86_400_000 + 5 * HOUR, fulfilledAtMs: null, aiAssisted: false, loggedIntervals: []
    }))
  })
});

test("accepting a coach suggestion only proposes a memory that still needs approval", async () => {
  const { call } = world({ ports: slowReplies() });
  await call("insights.consent", { active: true });
  const { coachingPlan } = await call("insights.get");
  expect(coachingPlan.suggestions).toHaveLength(1);
  const suggestion = coachingPlan.suggestions[0];

  // Later or reject never proposes anything.
  expect(await call("coach.feedback", { suggestionId: suggestion.suggestionId, decision: "later" })).toBeNull();
  expect((await call("memory.list", {})).proposals).toEqual([]);
  // An unknown suggestion ID cannot carry text into memory.
  await call("coach.feedback", { suggestionId: "made-up", decision: "accept" });
  expect((await call("memory.list", {})).proposals).toEqual([]);

  const accepted = await call("coach.feedback", { suggestionId: suggestion.suggestionId, decision: "accept" });
  expect(accepted).toMatchObject({ memoryProposal: { status: "Pending", source: "pattern_suggestion", agentId: "default-work-coach" } });
  const state = await call("memory.list", { agentId: "default-work-coach" });
  expect(state.proposals).toMatchObject([{ suggestedText: suggestion.proposedAction, recommendedScope: "project_only" }]);
  expect(state.memories).toEqual([]);
  // Accepting again does not stack proposals.
  expect(await call("coach.feedback", { suggestionId: suggestion.suggestionId, decision: "accept" })).toBeNull();

  await call("memory.decide", { proposalId: state.proposals[0].proposalId, decision: "reject" });
  expect(await call("coach.feedback", { suggestionId: suggestion.suggestionId, decision: "accept" })).toBeNull();
  expect(await call("memory.list", { agentId: "default-work-coach" })).toMatchObject({ proposals: [], memories: [] });
});

test("withdrawing Work Insights consent stops coach memory proposals", async () => {
  const { call } = world({ ports: slowReplies() });
  await call("insights.consent", { active: true });
  const id = (await call("insights.get")).coachingPlan.suggestions[0].suggestionId;
  await call("insights.consent", { active: false });
  await expect(call("coach.feedback", { suggestionId: id, decision: "accept" })).rejects.toThrow();
  expect((await call("memory.list", {})).proposals).toEqual([]);
});
