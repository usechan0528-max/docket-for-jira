import { DatabaseSync } from "node:sqlite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost } from "../src/forge/track-c-host";
import type { StoredDefinition } from "../src/domain/library/types";
import { ConnectedCoach } from "../ui/coach/ConnectedCoach";
import { ConnectedKnowledgeMemory } from "../ui/knowledge/ConnectedKnowledgeMemory";
import { ConnectedSkills } from "../ui/skills/ConnectedSkills";
import { ConnectedStudio } from "../ui/studio/ConnectedStudio";
import { DefinitionJourneys } from "../ui/studio/DefinitionJourneys";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

// Synthetic definitions only. No Jira or model is called.
const scope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const client = new Proxy({} as TrackCBridgeClient, { get: () => async () => ({}) });
const readOnly = { listDefinitions: async () => [], listDeployments: async () => [] } as unknown as TrackCBridgeClient;

async function library() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const host = new TrackCPersistentHost(revisions);
  const call = (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(new TrackCPersistentHost(revisions), scope, { accountId: "mina", installationId: "inst" }, name, fields, async () => true);
  const team = await host.saveDefinition(scope, { kind: "team", name: "Release", roleOrTemplateId: "TEAM-02" });
  await host.publishDefinition(scope, team.definitionId, 1);
  const agent = await host.saveDefinition(scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await host.publishDefinition(scope, agent.definitionId, 1);
  await host.saveDefinition(scope, { kind: "agent", name: "Draft PM", roleOrTemplateId: "PM" });
  return { call, host, definitions: async () => [...await host.listDefinitions(scope)] as StoredDefinition[] };
}

const journeys = (definition: StoredDefinition, definitions: readonly StoredDefinition[], extra = {}) =>
  renderToStaticMarkup(React.createElement(DefinitionJourneys,
    { scope: "personal", client, definition, definitions, onChanged: () => undefined, ...extra }));

test("a saved agent can be edited, compared, duplicated and removed from Studio", async () => {
  const { call, definitions } = await library();
  const agent = (await definitions()).find(d => d.name === "Release PM")!;
  const edited = await call("studio.edit", { definitionId: agent.definitionId, expectedVersion: 1, patch: { instructions: "Lead with risks." } });
  const { versions } = await call("studio.versions", { definitionId: agent.definitionId });
  const html = journeys(edited, await definitions(), { initialVersions: versions });

  expect(html).toContain("Agent · v2 · Draft · v1 is published");
  expect(html).toContain("Lead with risks.");
  expect(html).toContain("Save as draft v3");
  expect(html).toContain("Permissions and autonomy do not change when you edit.");
  expect(html).toContain("v2 · Draft · changed: instructions");
  expect(html.match(/>Restore v1</g)).toHaveLength(1);
  expect(html).toContain("Duplicate");
  expect(html).toContain("Remove agent");
  // An agent has no member list.
  expect(html).not.toContain("Add a published agent");
});

test("a team lists its members, marks the AI leader and only offers published agents", async () => {
  const { definitions } = await library();
  const all = await definitions();
  const team = all.find(d => d.kind === "team")!;
  const html = journeys(team, all);
  expect(html).toContain("· AI leader");
  expect(html).toMatch(/<option value="agent-2">Release PM<\/option>/);
  expect(html).not.toContain("Draft PM</option>");
  expect(html).toContain("Remove team");
  expect(html).toContain("Purpose");
});

test("a client without edit methods shows the definition as read only", async () => {
  const { definitions } = await library();
  const all = await definitions();
  const html = renderToStaticMarkup(React.createElement(DefinitionJourneys,
    { scope: "shared", client: readOnly, definition: all[0]!, definitions: all, onChanged: () => undefined }));
  expect(html).toContain("Editing is not available in this view.");
  expect(html).not.toContain("Save as draft");
  expect(html).not.toContain("Remove team");
});

test("a running team offers redeploy only when a newer published version exists", async () => {
  const { call, host, definitions } = await library();
  const team = (await definitions()).find(d => d.kind === "team")!;
  const deployment = await call("studio.deploy", { teamDefinitionId: team.definitionId, projectIds: [] });
  const render = async () => renderToStaticMarkup(React.createElement(ConnectedStudio, { scope: "personal", density: "compact", client,
    initialDefinitions: await definitions(), initialDeployments: [deployment] }));
  expect(await render()).not.toContain("Redeploy v");
  await call("studio.edit", { definitionId: team.definitionId, expectedVersion: 1, patch: { purpose: "December release" } });
  // A draft is not offered for deployment.
  expect(await render()).not.toContain("Redeploy v");
  await host.publishDefinition(scope, team.definitionId, 2);
  expect(await render()).toContain("Redeploy v2");
});

test("each workspace shows a loading state first and an empty state when nothing is saved", () => {
  const first = (element: React.ReactElement) => renderToStaticMarkup(element);
  expect(first(React.createElement(ConnectedStudio, { scope: "personal", density: "compact", client }))).toContain("Loading Studio workspace");
  expect(first(React.createElement(ConnectedKnowledgeMemory, { scope: "personal", density: "compact", client })))
    .toContain("Loading Knowledge &amp; Memory");
  expect(first(React.createElement(ConnectedSkills, { density: "compact", client }))).toMatch(/role="status"/);
  expect(first(React.createElement(ConnectedCoach, { density: "compact", client }))).toMatch(/role="status"/);

  const empty = first(React.createElement(ConnectedStudio, { scope: "personal", density: "compact", client, initialDefinitions: [], initialDeployments: [] }));
  expect(empty).toContain("No saved definitions");
  expect(empty).toContain("No teams deployed");
  expect(empty).not.toContain("Manage “");
  const knowledge = first(React.createElement(ConnectedKnowledgeMemory, { scope: "personal", density: "compact", client, initialSources: [] }));
  expect(knowledge).toContain("No knowledge connected");
  expect(knowledge).toContain("No approved long-term memories");
});
