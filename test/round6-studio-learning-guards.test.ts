import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { studioCall } from "../src/forge/studio-host";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { citationBatches } from "../ui/knowledge/citations";
import { ConnectedStudio } from "../ui/studio/ConnectedStudio";
import { LeadershipControls, leadershipPatch } from "../ui/studio/LeadershipControls";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: async () => ({ ok: false }) }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args)
}));

function store() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  return { revisions, snapshot: () => JSON.stringify(db.prepare("SELECT record_key, body FROM docket_state").all()) };
}

function live() {
  const { revisions, snapshot } = store();
  const actor = { accountId: "owner", installationId: "inst" };
  const scope = { scopeType: "personal" as const, ownerAccountId: "owner", installationId: "inst" };
  const call = async (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(new TrackCPersistentHost(revisions), scope, actor, name, fields, async () => true,
      async (type, reference) => ({ title: type, revision: "r1", approved: true, sections: [{ text: "REF " + reference, locator: { section: reference } }] }));
  return { call, snapshot };
}

const ctx = {
  accountId: "owner", cloudId: "site", installContext: "ari:cloud:jira::site/site",
  installation: { ari: { installationId: "install" } }, extension: { project: { id: "10" } }
};

test("a deployment can return to an AI leader by naming a current AI member", async () => {
  const { revisions } = store();
  const call = (name: string, fields = {}): Promise<any> =>
    studioCall(revisions, ctx, "personal", { name, payload: { requestId: "q", ...fields } });
  await call("studio.save", { idempotencyKey: "one", kind: "team", templateId: "TEAM-02", name: "Release" });
  await call("studio.publish", { definitionId: "team-1", expectedVersion: 1, idempotencyKey: "p" });
  const deployed = await call("studio.deploy", { teamDefinitionId: "team-1", projectIds: [] });
  expect(deployed).toMatchObject({ ok: true, data: { leaderMode: "ai_leader" } });
  const { deploymentId, leaderAgentId, members } = deployed.data;
  expect(members.some((m: { agentId: string }) => m.agentId === leaderAgentId)).toBe(true);

  const user = await call("studio.leadership", { deploymentId, expectedVersion: 1, patch: { leaderMode: "user_leader", leaderPreset: "Manager" } });
  expect(user).toMatchObject({ ok: true, data: { leaderMode: "user_leader", leaderAgentId: null } });
  const version = user.data.deploymentVersion;
  // Without a named member the request stays denied; nothing is guessed.
  expect(await call("studio.leadership", { deploymentId, expectedVersion: version, patch: { leaderMode: "ai_leader", leaderPreset: "Manager" } }))
    .toMatchObject({ ok: false });
  expect(await call("studio.leadership", { deploymentId, expectedVersion: version,
    patch: { leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId: "not-a-member" } })).toMatchObject({ ok: false });
  expect(await call("studio.leadership", { deploymentId, expectedVersion: version,
    patch: { leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId } }))
    .toMatchObject({ ok: true, data: { leaderMode: "ai_leader", leaderAgentId } });
});

test("editing agent-common memory cannot add project or personal identifiers", async () => {
  const { call } = live();
  const { proposalId } = await call("memory.propose", { agentId: "agent-pm", text: "Lead with three bullets" });
  const { memoryId } = await call("memory.decide", { proposalId, decision: "approve", memoryScope: "agent_common" });
  await expect(call("memory.edit", { memoryId, text: "For PAY-142 ping mina@example.com", expectedVersion: 1 })).rejects.toThrow();
  expect((await call("memory.list", { projectId: "43" })).memories).toMatchObject([{ version: 1, text: "Lead with three bullets" }]);
  expect(await call("memory.edit", { memoryId, text: "Lead with two bullets", expectedVersion: 1 })).toMatchObject({ version: 2 });
});

test("a deleted memory cannot be revived as a disabled entry", async () => {
  const { call } = live();
  const { proposalId } = await call("memory.propose", { agentId: "agent-pm", text: "Lead with three bullets" });
  const { memoryId } = await call("memory.decide", { proposalId, decision: "approve", memoryScope: "agent_common" });
  await call("memory.delete", { memoryId });
  await expect(call("memory.disable", { memoryId })).rejects.toThrow();
  expect(await call("memory.list", {})).toMatchObject({ memories: [], disabled: [] });
});

test("disconnect only acts on one exact connected source", async () => {
  const { call } = live();
  await call("knowledge.connect", { sourceType: "jira_issue", reference: "PAY-1", referenceMode: "Live" });
  await call("knowledge.connect", { sourceType: "jira_issue", reference: "PAY-2", referenceMode: "Pinned" });
  for (const revoke of [true, false])
    await expect(call("knowledge.disconnect", { sourceId: "doc-ref", revoke })).rejects.toThrow();
  const listed = await call("knowledge.list");
  expect(listed).toHaveLength(2);
  await call("knowledge.disconnect", { sourceId: listed[0].sourceId, revoke: true });
  expect(await call("knowledge.list")).toHaveLength(1);
});

test("coach settings are not written before consent or after withdrawal", async () => {
  const { call, snapshot } = live();
  await expect(call("coach.mode", { mode: "Active" })).rejects.toThrow();
  expect(snapshot()).not.toContain("coach-state");
  await call("insights.consent", { active: true });
  // Evidence is unavailable in this fixture, so only the stored state is asserted.
  await call("coach.mode", { mode: "Light" }).catch(() => null);
  expect(snapshot()).toContain('\\"mode\\":\\"Light\\"');
  await call("insights.consent", { active: false });
  await expect(call("coach.mode", { mode: "Active" })).rejects.toThrow();
  expect(snapshot()).not.toContain('\\"mode\\":\\"Active\\"');
});

test("citation checks send each source revision once and stay within the request limit", () => {
  const chunks = Array.from({ length: 501 }, (_, i) => ({ sourceId: i < 300 ? "doc-a" : "doc-b", revision: "rev-1" }));
  expect(citationBatches(chunks)).toEqual([[{ sourceId: "doc-a", citedRevision: "rev-1" }, { sourceId: "doc-b", citedRevision: "rev-1" }]]);
  const many = Array.from({ length: 250 }, (_, i) => ({ sourceId: "doc-" + i, revision: "rev-1" }));
  expect(citationBatches(many).map(batch => batch.length)).toEqual([100, 100, 50]);
  expect(citationBatches([])).toEqual([]);
});

const deployment = (patch: Record<string, unknown> = {}) => ({
  deploymentId: "asgn-1", teamDefinitionId: "team-1", definitionVersion: 1, deploymentVersion: 1,
  scope: { installationId: "inst", scopeType: "personal" as const, ownerAccountId: "owner" },
  status: "Active" as const, name: "Release", leaderMode: "user_leader" as const, leaderAgentId: null,
  leaderPreset: "Advisor" as const,
  members: [
    { agentId: "human-1", roleId: "PM" as const, isHuman: true, groups: [] },
    { agentId: "a-pm", roleId: "PM" as const, isHuman: false, groups: [] },
    { agentId: "a-wc", roleId: "Work Coach" as const, isHuman: false, groups: [], requiresConsent: true }
  ],
  groups: [], aiMemberCount: 2, connectedProjectIds: [], filters: {}, agentOverrides: {},
  deployedAt: "2026-12-19T00:00:00Z", updatedAt: "2026-12-19T00:00:00Z", ...patch
});

test("leadership controls start from the saved leadership and name the AI leader explicitly", () => {
  expect(leadershipPatch("ai_leader", "Manager", "a-pm")).toEqual({ leaderMode: "ai_leader", leaderPreset: "Manager", leaderAgentId: "a-pm" });
  expect(leadershipPatch("user_leader", "Manager", "a-pm")).toEqual({ leaderMode: "user_leader", leaderPreset: "Manager" });
  const user = renderToStaticMarkup(React.createElement(LeadershipControls, { dep: deployment(), onSave: () => undefined }));
  expect(user).toMatch(/<option value="user_leader" selected="">/);
  expect(user).toMatch(/<option value="Advisor" selected="">/);
  expect(user).not.toContain("AI leader for Release");
  const ai = renderToStaticMarkup(React.createElement(LeadershipControls,
    { dep: deployment({ leaderMode: "ai_leader", leaderAgentId: "a-wc" }), onSave: () => undefined }));
  expect(ai).toContain('aria-label="AI leader for Release"');
  expect(ai).toMatch(/<option value="a-wc" selected="">Work Coach<\/option>/);
  expect(ai).not.toContain('value="human-1"');
});

test("shared Studio does not offer the personal-only agent consent action", () => {
  const client = new Proxy({} as TrackCBridgeClient, { get: () => async () => ({}) });
  const render = (scope: "personal" | "shared") => renderToStaticMarkup(React.createElement(ConnectedStudio,
    { scope, density: "compact", client, initialDefinitions: [], initialDeployments: [deployment()] }));
  expect(render("personal")).toContain("Grant Work Coach consent");
  expect(render("shared")).not.toContain("Grant Work Coach consent");
  expect(render("shared")).toContain("Save leadership");
});
