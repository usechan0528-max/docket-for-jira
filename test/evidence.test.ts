import { expect, test } from "vitest";
import { collectEvidence, verifyCitation, type EvidencePort } from "../src/forge/evidence";

const scope = { projectId: "12", issueId: "27" };
const created = "2026-12-17T10:30:00.000+0000";
const body = (text: string) => ({
  type: "doc", version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }]
});
const comment = {
  id: "100", author: { accountId: "user" }, created, updated: created, body: body("결과입니다.")
};
const issue = {
  id: scope.issueId, key: "ABC-12",
  fields: { project: { id: scope.projectId }, creator: comment.author,
    created, updated: created, description: body("Please share results.") }
};
const fixture = (comments: unknown[] = [comment]): EvidencePort => ({
  issue: async () => issue,
  comments: async (_id, startAt) => ({ startAt, total: comments.length, comments: comments.slice(startAt, startAt + 1) })
});

test("A36 excludes restricted comments before model input, hashing and coverage", async () => {
  const clean = await collectEvidence(scope, fixture());
  expect(clean.ok).toBe(true);
  const hidden = { ...comment, id: "101", body: body("secret"), visibility: { type: "role" } };
  const internal = { ...comment, id: "102", jsdPublic: false };
  const port = fixture([hidden, comment, internal]);
  port.issue = async () => ({ ...issue, fields: { ...issue.fields, updated: "2026-12-19T01:00:00Z" } });
  expect(await collectEvidence(scope, port)).toEqual(clean);
});

test("A07 protected text vanishes on restriction and a revoked issue is unavailable", async () => {
  const port = fixture([{ ...comment, visibility: { type: "group" } }]);
  const result = await collectEvidence(scope, port);
  expect(result.ok && result.sources.map(s => s.kind)).toEqual(["description"]);
  port.issue = async () => null;
  expect(await collectEvidence(scope, port)).toEqual({ ok: false, code: "NOT_AVAILABLE" });
});

test("A08 incomplete, unstable and malformed pages return no partial evidence", async () => {
  const base = fixture([comment, { ...comment, id: "102" }]);
  const incomplete = { ok: false, code: "SOURCE_INCOMPLETE" };
  const failure = async (id: string, offset: number) => {
    if (offset) throw new Error("sensitive");
    return base.comments(id, offset);
  };
  expect(await collectEvidence(scope, { ...base, comments: failure })).toEqual(incomplete);
  expect(await collectEvidence(scope, fixture([comment, comment]))).toEqual(incomplete);
  expect(await collectEvidence(scope, fixture([{ ...comment, visibility: null }]))).toEqual(incomplete);
  expect(await collectEvidence(scope, { ...base, comments: async () => ({ startAt: 0, total: 1, comments: [] }) }))
    .toEqual(incomplete);
});

test("A08 exact citation, account, revision and source must all match", async () => {
  const result = await collectEvidence(scope, fixture());
  if (!result.ok) throw new Error("Expected valid evidence");
  const source = result.sources[1]!;
  const cite = {
    sourceId: source.sourceId, revision: source.revision, authorId: "user",
    start: 0, end: 2, quote: "결과"
  };
  expect(verifyCitation(result.sources, cite)).toBe(true);
  for (const patch of [{sourceId:"forged"}, {authorId:"other"}, {revision:"old"}, {quote:"승인"}, {end:99}, {start:-1}]) {
    expect(verifyCitation(result.sources, { ...cite, ...patch })).toBe(false);
  }
});

test("A30 moving or deleting an issue during pagination invalidates the full snapshot", async () => {
  for (const last of [null, { ...issue, fields: { ...issue.fields, project: { id: "99" } } }]) {
    let reads = 0;
    const port = { ...fixture(), issue: async () => reads++ ? last : issue };
    expect(await collectEvidence(scope, port)).toEqual({ ok: false, code: "NOT_AVAILABLE" });
  }
});
