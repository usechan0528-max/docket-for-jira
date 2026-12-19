import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { studioAgentContextPort, type OwnerReferences } from "../src/forge/studio-agent-runtime";
import { readableDocuments, type ReadReference } from "../src/forge/studio-references";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

// Synthetic library and a fake reference reader. No Jira, Confluence or model is called.
type Page = { title: string; revision: string; sections: { locator: { section: string }; text: string }[] };
const page = (revision: string, text: string): Page => ({ title: "Release runbook", revision, sections: [{ locator: { section: "Rollback" }, text }] });

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const state = { now: Date.parse("2026-12-19T09:00:00Z"), pages: new Map<string, Page>(), failing: false };
  const reader: ReadReference = async (_type, reference) => {
    if (state.failing) throw Error("TIMEOUT");
    return state.pages.get(reference) ?? null;
  };
  const host = () => new TrackCPersistentHost(revisions, { nowMs: () => state.now });
  const scope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
  const actor = { accountId: "mina", installationId: "inst", canManageProject: false };
  const call = (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    liveOperation(host(), scope, actor, name, fields, async () => true, reader);
  async function deployed() {
    const h = host();
    const agent = await h.saveDefinition(scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
    await h.publishDefinition(scope, agent.definitionId, agent.version);
    const team = await h.saveDefinition(scope, { kind: "team", name: "Release", roleOrTemplateId: "TEAM-02" });
    await h.publishDefinition(scope, team.definitionId, team.version);
    await call("studio.members", { definitionId: team.definitionId, expectedVersion: 1, add: [agent.definitionId] });
    const published = await h.publishDefinition(scope, team.definitionId, 2);
    const result = await h.deployments.deploy(actor, scope, published as never, { overrides: { projectIds: [] } });
    return { agentId: agent.definitionId, deploymentId: result.deployment.deploymentId };
  }
  /** The owner connects one local and one linked source interactively, as themselves. */
  async function library() {
    const ids = await deployed();
    state.pages.set("PAGE-1", page("7", "Rollback steps: Revert the release tag and redeploy the previous build."));
    await call("knowledge.connect", { title: "Local notes", sourceType: "markdown", referenceMode: "Live", content: "# Notes\nRollback owner is Ops." });
    await call("knowledge.connect", { sourceType: "confluence", reference: "PAGE-1", referenceMode: "Live" });
    return ids;
  }
  const background = (references?: OwnerReferences) => studioAgentContextPort(revisions, async () => true, references, () => state.now);
  const room = { area: "personal" as const, installationId: "inst", ownerId: "mina" };
  const run = (port: ReturnType<typeof background>, ids: { agentId: string; deploymentId: string }, who = "mina", scopeOf: any = room) =>
    port({ actor: { installationId: "inst", accountId: who }, scope: scopeOf, ...ids, rootTaskId: "root", topic: ["rollback"] });
  return { state, reader, host, scope, library, background, run };
}
const titles = (input: Awaited<ReturnType<ReturnType<typeof world>["run"]>>) => input?.knowledge.map(k => k.title).sort();

test("a background run without owner authorization cites local sources only", async () => {
  const w = world();
  const ids = await w.library();
  const input = await w.run(w.background(), ids);
  expect(titles(input)).toEqual(["Local notes"]);
  expect(JSON.stringify(input)).not.toContain("Revert the release tag");
  expect(input!.grants).toEqual([]);
});

test("authorization that is absent, refused or failing leaves linked sources unavailable and the run intact", async () => {
  const w = world();
  const ids = await w.library();
  const cases: OwnerReferences[] = [async () => null, async () => { throw Error("NO_GRANT"); }, async () => undefined as never,
    () => { throw Error("SYNC_FAILURE"); },
    async () => "reader" as never];
  for (const references of cases) expect(titles(await w.run(w.background(references), ids))).toEqual(["Local notes"]);
});

test("authorization is asked for the room's owner only, once per resolution", async () => {
  const w = world();
  const ids = await w.library();
  const references = vi.fn<OwnerReferences>(async () => w.reader);
  const input = await w.run(w.background(references), ids);
  expect(references.mock.calls).toEqual([[{ installationId: "inst", accountId: "mina" }]]);
  expect(titles(input)).toEqual(["Local notes", "Release runbook"]);
  const linked = input!.knowledge.find(k => k.title === "Release runbook")!;
  expect(linked).toMatchObject({ sourceType: "confluence", revision: "7" });
  expect(linked.excerpts?.[0]?.text).toContain("Revert the release tag");
});

test("another account, another installation and a project room never establish it", async () => {
  const w = world();
  const ids = await w.library();
  const references = vi.fn<OwnerReferences>(async () => w.reader);
  const port = w.background(references);
  // Someone else running in the owner's personal area.
  expect(await w.run(port, ids, "joon")).toBeNull();
  // A personal area that names another owner than the actor.
  expect(await w.run(port, ids, "mina", { area: "personal", installationId: "inst", ownerId: "joon" })).toBeNull();
  // A project room: no single owner whose authorization could stand for every member.
  await w.run(port, ids, "mina", { area: "project", installationId: "inst", projectId: "10" });
  await w.run(port, ids, "mina", { area: "personal", installationId: "other", ownerId: "mina" });
  expect(references).not.toHaveBeenCalled();
});

test("a failing remote read removes the source from the run and changes the digest; recovery restores it", async () => {
  const w = world();
  const ids = await w.library();
  const port = w.background(async () => w.reader);
  const before = await w.run(port, ids);
  w.state.failing = true;
  const during = await w.run(port, ids);
  expect(titles(during)).toEqual(["Local notes"]);
  expect(during!.digest).not.toBe(before!.digest);
  // Nothing was purged by the failure: the stored source is still the owner's to see again.
  w.state.failing = false;
  const after = await w.run(port, ids);
  expect(after!.digest).toBe(before!.digest);
});

test("access withdrawn upstream or a changed page is never quoted from the stored copy", async () => {
  const w = world();
  const ids = await w.library();
  const port = w.background(async () => w.reader);
  // The owner can no longer open the page (the reader reports it as not found).
  w.state.pages.delete("PAGE-1");
  const denied = await w.run(port, ids);
  expect(titles(denied)).toEqual(["Local notes"]);
  expect(JSON.stringify(denied)).not.toContain("Revert the release tag");
  expect((await readableDocuments(w.host(), w.scope, w.reader)).listed.map(d => d.title)).toEqual(["Local notes"]);
  // The page is readable again at a new revision: a live source follows it and the old text is gone.
  w.state.pages.set("PAGE-1", page("8", "Roll forward with the hotfix build instead."));
  const refreshed = await w.run(port, ids);
  expect(refreshed!.knowledge.find(k => k.title === "Release runbook")).toMatchObject({ revision: "8" });
  expect(JSON.stringify(refreshed)).not.toContain("Revert the release tag");
});
