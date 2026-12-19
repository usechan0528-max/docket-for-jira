import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { studioCall } from "../src/forge/studio-host";

// Synthetic accounts only. Jira is a mock that grants or refuses project permissions.
const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  getAppContext: vi.fn(),
  default: { asUser: () => ({ requestJira: request, requestConfluence: vi.fn() }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args)
}));
const grants = (admin: boolean) => ({ ok: true, json: async () => ({ permissions: {
  BROWSE_PROJECTS: { havePermission: true }, ADMINISTER_PROJECTS: { havePermission: admin } } }) });
beforeEach(() => { request.mockReset(); request.mockResolvedValue(grants(true)); });

const ctx = { accountId: "owner", cloudId: "site", installContext: "ari:cloud:jira::site/site",
  installation: { ari: { installationId: "install" } }, extension: { project: { id: "10" } } };
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let n = 0;
  const call = (scope: "personal" | "shared", name: string, fields: Record<string, unknown> = {}): Promise<any> =>
    studioCall(revisions, ctx, scope, { name, payload: { requestId: "r" + (++n), ...fields } });
  return { call };
}

test("a duplicate name is reported as such, ignoring case and spacing, for agents and teams", async () => {
  const { call } = setup();
  const agent = (name: string, key: string) => call("personal", "studio.save", { idempotencyKey: key, kind: "agent", roleId: "PM", name });
  expect(await agent("Release PM", "a")).toMatchObject({ ok: true });
  expect(await agent("  release   pm ", "b")).toMatchObject({ ok: false, code: "DUPLICATE_NAME", retryable: false });
  // A team may reuse an agent's name: uniqueness is per kind.
  const team = (name: string, key: string) => call("personal", "studio.save", { idempotencyKey: key, kind: "team", templateId: "TEAM-02", name });
  expect(await team("Release PM", "c")).toMatchObject({ ok: true });
  expect(await team("RELEASE PM", "d")).toMatchObject({ ok: false, code: "DUPLICATE_NAME" });
  expect(await agent("Support PM", "e")).toMatchObject({ ok: true, data: { definitionId: "agent-3" } });
  expect(await call("personal", "studio.edit", { definitionId: "agent-3", expectedVersion: 1, patch: { name: "release pm" } }))
    .toMatchObject({ ok: false, code: "DUPLICATE_NAME" });
  expect(await call("personal", "studio.duplicate", { definitionId: "agent-3", name: "Release  PM" }))
    .toMatchObject({ ok: false, code: "DUPLICATE_NAME" });
  expect((await call("personal", "studio.list")).data.items).toHaveLength(3);
});

test("a second shared team and a sixteenth AI member are reported as limits, and a non-admin learns nothing", async () => {
  const { call } = setup();
  const team = (name: string, key: string) => call("shared", "studio.save", { idempotencyKey: key, kind: "team", templateId: "TEAM-02", name });
  expect(await team("Project team", "a")).toMatchObject({ ok: true });
  expect(await team("Second team", "b")).toMatchObject({ ok: false, code: "LIMIT_REACHED" });

  const ids: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    const saved = await call("shared", "studio.save", { idempotencyKey: "m" + i, kind: "agent", roleId: "PM", name: "Agent " + i });
    await call("shared", "studio.publish", { idempotencyKey: "p" + i, definitionId: saved.data.definitionId, expectedVersion: 1 });
    ids.push(saved.data.definitionId);
  }
  expect(await call("shared", "studio.members", { definitionId: "team-1", expectedVersion: 1, add: ids.slice(0, 15) }))
    .toMatchObject({ ok: false, code: "LIMIT_REACHED" });

  // Without project administration the same requests are simply unavailable.
  request.mockResolvedValue(grants(false));
  expect(await team("Project team", "c")).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await team("Third team", "d")).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
});
