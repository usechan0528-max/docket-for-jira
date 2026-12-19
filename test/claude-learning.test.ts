import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { assembleAgentContext } from "../src/forge/studio-agent-context";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic accounts, projects and text only. No Jira or model is called.
const DAY = 86_400_000;
function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const state = { now: Date.parse("2026-12-01T09:00:00Z"), closed: new Set<string>(), sourceOpen: true };
  const host = () => new TrackCPersistentHost(revisions, { nowMs: () => state.now });
  const scope = (ownerAccountId = "mina") => ({ scopeType: "personal" as const, ownerAccountId, installationId: "inst" });
  const browse = async (projectId: string) => !state.closed.has(projectId);
  const reader = async (type: string, reference: string) => state.sourceOpen
    ? { title: `${type} ${reference}`, revision: "r1", sections: [{ text: "LINKED_SOURCE_TEXT", locator: { section: reference } }] } : null;
  const as = (accountId = "mina") => (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(host(), scope(accountId), { accountId, installationId: "inst" }, name, fields, browse, reader as never);
  const remember = async (call: ReturnType<typeof as>, text: string, decision: Record<string, unknown>, agentId = "agent-pm") => {
    const { proposalId } = await call("memory.propose", { agentId, text });
    return call("memory.decide", { proposalId, decision: "approve", ...decision });
  };
  return { as, call: as(), host, scope, state, browse, reader, remember,
    raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

test("a memory with an expiry stops applying on time and its text is purged from storage", async () => {
  const { call, remember, state, raw } = world();
  const kept = await remember(call, "Keep summaries short", { memoryScope: "project_only", projectId: "42" });
  const timed = await remember(call, "Freeze window this sprint only", { memoryScope: "project_only", projectId: "42", expiresInDays: 14 });
  expect(timed.expiresAtMs).toBe(state.now + 14 * DAY);
  expect(kept.expiresAtMs).toBeNull();
  for (const expiresInDays of [0, 366, 1.5])
    await expect(remember(call, "Bad expiry", { memoryScope: "project_only", projectId: "42", expiresInDays })).rejects.toThrow();

  state.now += 14 * DAY - 1;
  expect((await call("memory.list", { projectId: "42" })).memories).toHaveLength(2);
  state.now += 1;
  expect((await call("memory.list", { projectId: "42" })).memories.map((m: any) => m.memoryId)).toEqual([kept.memoryId]);
  expect(raw()).not.toContain("Freeze window this sprint only");
  // It cannot be edited or switched back on, only seen in the history without its text.
  await expect(call("memory.edit", { memoryId: timed.memoryId, text: "again", expectedVersion: 1 })).rejects.toThrow();
  await expect(call("memory.enable", { memoryId: timed.memoryId })).rejects.toThrow();
  const { entries } = await call("memory.history", {});
  expect(entries.find((e: any) => e.memoryId === timed.memoryId)).toMatchObject({ status: "Expired", text: null, projectId: "42" });
});

test("memory history lists every state without text for inactive entries, and only for projects still open", async () => {
  const { call, as, remember, state } = world();
  const active = await remember(call, "Lead with risks", { memoryScope: "agent_common" });
  const disabled = await remember(call, "Use tables", { memoryScope: "project_only", projectId: "42" });
  const deleted = await remember(call, "Mention the freeze", { memoryScope: "project_only", projectId: "43" });
  await call("memory.disable", { memoryId: disabled.memoryId });
  await call("memory.delete", { memoryId: deleted.memoryId });

  const { entries } = await call("memory.history", {});
  expect(entries).toHaveLength(3);
  expect(entries.find((e: any) => e.memoryId === active.memoryId)).toMatchObject({ status: "Active", text: "Lead with risks",
    history: [{ action: "create", version: 1 }] });
  expect(entries.find((e: any) => e.memoryId === disabled.memoryId)).toMatchObject({ status: "Disabled", text: null });
  expect(entries.find((e: any) => e.memoryId === deleted.memoryId)).toMatchObject({ status: "Deleted", text: null,
    history: [{ action: "create" }, { action: "delete" }] });
  expect(JSON.stringify(entries)).not.toContain("Mention the freeze");

  // A project the person can no longer open is not listed, not even as metadata.
  state.closed.add("42");
  const after = (await call("memory.history", {})).entries;
  expect(after.map((e: any) => e.memoryId).sort()).toEqual([active.memoryId, deleted.memoryId].sort());
  // Another person sees nothing of it.
  expect((await as("joon")("memory.history", {})).entries).toEqual([]);
  await expect(call("memory.history", { agentId: "agent-404" })).rejects.toThrow();
});

test("memory search finds active text for one agent and never crosses projects", async () => {
  const { call, as, remember, state } = world();
  await remember(call, "Always list release blockers first", { memoryScope: "project_only", projectId: "42" });
  await remember(call, "Release notes go to the vendor", { memoryScope: "project_only", projectId: "43" });
  await remember(call, "Keep release summaries under five lines", { memoryScope: "agent_common" });
  const off = await remember(call, "Release on Fridays", { memoryScope: "project_only", projectId: "42" });
  await call("memory.disable", { memoryId: off.memoryId });

  const texts = async (fields: Record<string, unknown>) => (await call("memory.search", fields)).memories.map((m: any) => m.text).sort();
  expect(await texts({ query: "RELEASE", projectId: "42" })).toEqual(["Always list release blockers first", "Keep release summaries under five lines"]);
  expect(await texts({ query: "release", projectId: "43" })).toEqual(["Keep release summaries under five lines", "Release notes go to the vendor"]);
  // Without a project only memory that applies everywhere is searched.
  expect(await texts({ query: "release" })).toEqual(["Keep release summaries under five lines"]);
  expect(await texts({ query: "blockers vendor", projectId: "42" })).toEqual([]);
  expect(await texts({ query: "blockers first", projectId: "42" })).toEqual(["Always list release blockers first"]);
  await expect(call("memory.search", { query: " " })).rejects.toThrow();
  state.closed.add("43");
  await expect(call("memory.search", { query: "release", projectId: "43" })).rejects.toThrow();
  expect((await as("joon")("memory.search", { query: "release", projectId: "42" })).memories).toEqual([]);
});

test("memory reused across projects refuses identifiers in any letter case", async () => {
  const { call, remember } = world();
  for (const text of ["Check p2p-12 first", "Follow Pay-142", "Ask the owner of pay-7", "See project 10042", "Ping @joon", "Mail a@b.co",
    "Like https://x.test/y", "Same as ABC2-9"])
    await expect(remember(call, text, { memoryScope: "agent_common" }), text).rejects.toThrow();
  for (const text of ["Lead with three bullets", "Use a two-step review", "Prefer follow-up questions", "Give a top-3 list"])
    expect(await remember(call, text, { memoryScope: "agent_common" })).toMatchObject({ status: "Active", text });
  // The same text is fine when it stays in its project.
  expect(await remember(call, "Follow Pay-142", { memoryScope: "project_only", projectId: "42" })).toMatchObject({ projectId: "42" });
  const common = await remember(call, "Short answers", { memoryScope: "agent_common" });
  await expect(call("memory.edit", { memoryId: common.memoryId, text: "Short answers for pay-9", expectedVersion: 1 })).rejects.toThrow();
});

test("an agent's run context holds only its own instructions, equipped skills, readable knowledge and this project's memory", async () => {
  const { call, as, host, scope, browse, reader, remember, state } = world();
  const saved = await host().saveDefinition(scope(), { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await call("studio.edit", { definitionId: saved.definitionId, expectedVersion: 1, patch: { instructions: "Lead with release risks.", reportTarget: "team_channel" } });
  await host().publishDefinition(scope(), saved.definitionId, 2);
  const draft = { name: "Weekly review", kind: "Workflow", origin: "manual", source: "Weekly project review",
    steps: [{ id: "a", type: "Output", label: "Summarise {{project}}" }] };
  const skill = await call("skills.create", draft);
  const published = await call("skills.publish", { skillId: skill.skillId, expectedVersion: skill.version });
  await call("skills.mount", { skillRef: published.skillId, agentIds: [saved.definitionId] });
  const unpublished = await call("skills.create", { ...draft, name: "Draft only" });
  await call("knowledge.connect", { title: "Runbook", content: "RUNBOOK_TEXT", sourceType: "txt", referenceMode: "Live" });
  await call("knowledge.connect", { sourceType: "jira_issue", reference: "PAY-1", referenceMode: "Live" });
  await remember(call, "Blockers first", { memoryScope: "project_only", projectId: "42" }, saved.definitionId);
  await remember(call, "Vendor wording", { memoryScope: "project_only", projectId: "43" }, saved.definitionId);
  await remember(call, "Five lines at most", { memoryScope: "agent_common" }, saved.definitionId);
  await remember(call, "For another agent", { memoryScope: "project_only", projectId: "42" });

  const actor = { accountId: "mina", installationId: "inst" };
  const build = (input: Record<string, unknown>, who = actor, owner = "mina") =>
    assembleAgentContext(host(), scope(owner), who, { agentId: saved.definitionId, ...input } as never, browse, reader as never);
  const context = await build({ projectId: "42" });
  expect(context.agent).toMatchObject({ agentId: saved.definitionId, name: "Release PM", version: 2, instructions: "Lead with release risks.",
    reportTarget: "team_channel" });
  expect(context.skills.map(s => s.name)).toEqual(["Weekly review"]);
  expect(context.skills.some(s => s.skillId === unpublished.skillId)).toBe(false);
  expect(context.skills.length + context.baseSkills.length).toBeLessThanOrEqual(20);
  expect(context.memories.map(m => m.text).sort()).toEqual(["Blockers first", "Five lines at most"]);
  expect(context.knowledge.map(k => k.title).sort()).toEqual(["Runbook", "jira_issue PAY-1"]);
  // Everything a model may read is marked as data. Nothing in it is an instruction or a permission.
  expect(context.trust).toEqual({ instructions: "owner_authored", skills: "data", memories: "data", knowledge: "untrusted_data" });
  expect(context.grants).toEqual([]);
  expect(JSON.stringify(context)).not.toMatch(/Vendor wording|For another agent/);

  // Another project, no project and a run without memory.
  expect((await build({ projectId: "43" })).memories.map(m => m.text).sort()).toEqual(["Five lines at most", "Vendor wording"]);
  expect((await build({})).memories.map(m => m.text)).toEqual(["Five lines at most"]);
  expect((await build({ projectId: "42", withoutMemory: true })).memories).toEqual([]);

  // Access is read again each time: a closed project is refused and an unreadable source disappears.
  state.sourceOpen = false;
  expect((await build({ projectId: "42" })).knowledge.map(k => k.title)).toEqual(["Runbook"]);
  state.closed.add("42");
  await expect(build({ projectId: "42" })).rejects.toThrow("NOT_AVAILABLE");
  // Only the owner can build it, and only for an agent that exists and was published.
  await expect(build({ projectId: "43" }, { accountId: "joon", installationId: "inst" })).rejects.toThrow("NOT_AVAILABLE");
  await expect(assembleAgentContext(host(), scope("joon"), { accountId: "joon", installationId: "inst" },
    { agentId: saved.definitionId }, browse, reader as never)).rejects.toThrow("NOT_AVAILABLE");
  const draftAgent = await host().saveDefinition(scope(), { kind: "agent", name: "Unpublished", roleOrTemplateId: "PM" });
  await expect(assembleAgentContext(host(), scope(), actor, { agentId: draftAgent.definitionId }, browse, reader as never)).rejects.toThrow("NOT_AVAILABLE");
  expect((await as("joon")("memory.list", {})).memories).toEqual([]);
});

test("the published version of an agent is what runs, not a later unpublished edit", async () => {
  const { call, host, scope, browse } = world();
  const saved = await host().saveDefinition(scope(), { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await call("studio.edit", { definitionId: saved.definitionId, expectedVersion: 1, patch: { instructions: "Published wording." } });
  await host().publishDefinition(scope(), saved.definitionId, 2);
  await call("studio.edit", { definitionId: saved.definitionId, expectedVersion: 2, patch: { instructions: "Unreviewed draft wording." } });
  const context = await assembleAgentContext(host(), scope(), { accountId: "mina", installationId: "inst" }, { agentId: saved.definitionId }, browse);
  expect(context.agent).toMatchObject({ version: 2, instructions: "Published wording." });
  expect(JSON.stringify(context)).not.toContain("Unreviewed draft wording");
});
