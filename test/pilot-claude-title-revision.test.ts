import { beforeEach, expect, test, vi } from "vitest";
import { issueFingerprint } from "../src/domain/requests/sources";
import { projectEvidence } from "../src/forge/project-evidence";

// Fake Jira responses only. A title-only issue has no description and no public comment.
const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: request }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args.map(encodeURIComponent))
}));

const scope = { installationId: "site", projectId: "12" };
const created = "2026-12-18T08:30:00.000+0900";
const later = "2026-12-19T10:00:00.000+0900";
const issue = (updated: string, summary = "Confirm the release window with Ops") => ({ id: "31", key: "PAY-31", fields: {
  status: { name: "Open", statusCategory: { key: "new" } }, labels: [], project: { id: "12" }, updated,
  creator: { accountId: "mina" }, created, description: null, summary } });
const restricted = (id: string) => ({ id, visibility: { type: "role", value: "Administrators" } });
const comments = (...rows: unknown[]) => ({ startAt: 0, total: rows.length, comments: rows });
const respond = (data: unknown) => request.mockResolvedValueOnce({ ok: true, status: 200, json: async () => data });
const interpreter = { role: "PM", modelVersion: "m1" };

async function read(data: ReturnType<typeof issue>, page: unknown) {
  respond(data); respond(page); respond(data);
  const result = await projectEvidence(scope).getIssue("31");
  if (result.kind !== "facts") throw Error("expected facts");
  return result.facts;
}
beforeEach(() => request.mockReset());

test("a restricted comment added to a title-only issue keeps the title revision and the reuse fingerprint", async () => {
  const before = await read(issue(created), comments());
  // Jira moves `updated` for the restricted comment, which no shared reader may learn about.
  const after = await read(issue(later), comments(restricted("900")));
  expect(before.sources).toHaveLength(1);
  expect(after.sources).toHaveLength(1);
  expect(after.sources[0]).toMatchObject({ id: "title", kind: "title", visibility: "public" });
  expect(after.sources[0]!.revision).toBe(before.sources[0]!.revision);
  expect(issueFingerprint(after, "policy-1", interpreter)).toBe(issueFingerprint(before, "policy-1", interpreter));
  // Display freshness still follows Jira, so a late result can be told from a fresh one.
  expect(after.sourceVersion).toBe(Date.parse(later));
});

test("editing or removing a restricted comment does not change it either", async () => {
  const one = await read(issue(later), comments(restricted("900")));
  const edited = await read(issue("2026-12-19T11:00:00.000+0900"), comments(restricted("900"), restricted("901")));
  const removed = await read(issue("2026-12-19T12:00:00.000+0900"), comments());
  expect(new Set([one, edited, removed].map(f => f.sources[0]!.revision)).size).toBe(1);
  expect(new Set([one, edited, removed].map(f => issueFingerprint(f, "policy-1", interpreter))).size).toBe(1);
});

test("a changed title is a new revision, and the revision carries no timestamp or title text", async () => {
  const before = await read(issue(created), comments());
  const renamed = await read(issue(later, "Confirm the release window with Security"), comments());
  expect(renamed.sources[0]!.revision).not.toBe(before.sources[0]!.revision);
  expect(issueFingerprint(renamed, "policy-1", interpreter)).not.toBe(issueFingerprint(before, "policy-1", interpreter));
  for (const facts of [before, renamed]) {
    const revision = facts.sources[0]!.revision;
    expect(revision).toMatch(/^[a-f0-9]{64}$/);
    expect(revision).not.toContain("Ops");
  }
});

test("the same title by another creator is a different revision", async () => {
  const base = await read(issue(created), comments());
  const other = { ...issue(created), fields: { ...issue(created).fields, creator: { accountId: "joon" } } };
  const byOther = await read(other, comments());
  expect(byOther.sources[0]!.revision).not.toBe(base.sources[0]!.revision);
});
