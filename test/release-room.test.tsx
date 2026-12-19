import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ReleaseRoom, ReleasePanel, ReviewStatus, readReleaseData } from "../ui/messenger/ReleaseRoom";

const fresh = { team: { teamId: null, name: "Release Review Team", reportFormat: "brief", version: null }, messages: [] };
const saved = {
  team: { ...fresh.team, teamId: "private-team", version: 3 },
  messages: [
    { id: "m1", text: "<script>never()</script>", sender: "user" },
    { id: "m2", text: "Waiting on QA", sender: "pm" }
  ]
};
function render(payload: unknown, busy = false) {
  const data = readReleaseData(payload);
  if (!data) throw new Error("Invalid test fixture");
  return renderToStaticMarkup(<ReleasePanel data={data} busy={busy} onSubmit={vi.fn()} />);
}

test("private release setup initially reveals no team data or actions", () => {
  const html = renderToStaticMarkup(<ReleaseRoom />);
  expect(html).toContain('role="status"');
  expect(html).not.toMatch(/<form|private-team|Waiting on QA/);
});

test("a new team shows PM and QA roles without an active composer", () => {
  const html = render({ ok: true, data: fresh });
  expect(html).toContain("Private");
  expect(html).toContain("PM");
  expect(html).toContain("QA");
  expect(html).toContain("Create team");
  expect(html).toContain("Model review is unavailable");
  expect(html).not.toContain("Send message");
});

test("saved conversations accept a Forge body envelope and escape all author content", () => {
  const html = render({ body: { ok: true, data: saved } }, true);
  expect(html).toContain("Save changes");
  expect(html).toContain("Send message");
  expect(html).toContain("Waiting on QA");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/<script>|private-team/);
  expect(html).toContain("disabled");
});

test("denied, malformed or mismatched team snapshots fail closed", () => {
  for (const value of [null, { ok: false, data: saved }, { ok: true, data: { ...fresh, messages: saved.messages } },
    { ok: true, data: { ...saved, messages: [{ id: "m", text: "secret", sender: "admin" }] } },
    { ok: true, data: { ...saved, team: { ...saved.team, version: null } } }
  ]) expect(readReleaseData(value)).toBeNull();
});

const partial = { phase: "partial", task: { taskId: "task-1", state: "partial", issueKey: "PAY-142", version: 4,
  reportId: "report-1", modelCalls: 1, actions: ["retry_qa"],
  stages: { qa: { status: "failed", attempts: 1, failure: "model_error", retryable: true }, pm: { status: "blocked", attempts: 0 } } } };

test("a partly failed review shows each step, its attempts and a retry for the failed step only", () => {
  const html = renderToStaticMarkup(<ReviewStatus data={partial} busy={false} onAction={vi.fn()} />);
  expect(html).toContain("PAY-142 · Partly failed");
  expect(html).toContain("The model did not respond");
  expect(html).toContain("Attempts 1");
  expect(html).toContain("Model attempts in this review · 1");
  expect(html).toContain("Retry QA check");
  expect(html).not.toContain("Retry PM report");
  expect(html).toContain("Open report");
  expect(html).not.toContain("Check model access again");
});

test("a review waiting for model access offers one access check and working shows no retry", () => {
  const waiting = { phase: "waiting", authorization: { teamId: "team-9", projectId: "10001", issueId: "10042" },
    task: { ...partial.task, state: "working", actions: [], reportId: null, modelCalls: 0,
      stages: { qa: { status: "pending", attempts: 0 }, pm: { status: "pending", attempts: 0 } } } };
  const html = renderToStaticMarkup(<ReviewStatus data={waiting} busy={false} onAction={vi.fn()} />);
  expect(html).toContain("Waiting for model access");
  expect(html).toContain("Check model access again");
  expect(html).toContain("Team team-9 · Project 10001 · Issue 10042");
  expect(html).not.toMatch(/Retry|Open report/);
  const working = renderToStaticMarkup(<ReviewStatus data={{ ...waiting, phase: "working", authorization: undefined }}
    busy={false} onAction={vi.fn()} />);
  expect(working).not.toMatch(/Check model access again|team-9|Retry/);
});

test("a report shows validated evidence with source links and never invents QA evidence", () => {
  const item = { itemId: "i1", kind: "approval", deliverable: "Release approval", state: "waiting", link: "/browse/PAY-142",
    question: null, citations: [{ quote: "<b>금요일 오전에 검토할게요.</b>", link: "/browse/PAY-142?focusedCommentId=10016",
      authorId: "jin", createdAt: "2026-12-17T00:15:00.000Z", relation: "promise" }] };
  const base = { reportId: "report-1", issueKey: "PAY-142", issueLink: "/browse/PAY-142", createdAt: "2026-12-17T01:00:00.000Z",
    freshness: { status: "current", label: null } };
  const done = renderToStaticMarkup(<ReviewStatus data={partial} busy={false} onAction={vi.fn()} report={{ ...base,
    readiness: "not_ready", reasons: ["unresolved_requests"], summary: "One approval is still open.",
    qa: { verdict: "pass", counts: { tests: 1, materials: 0 } }, unresolved: [item] }} />);
  expect(done).toContain("PAY-142 · Not ready");
  expect(done).toContain("QA verdict · pass · 1 test result(s)");
  expect(done).toContain("&lt;b&gt;금요일 오전에 검토할게요.&lt;/b&gt;");
  expect(done).toContain("Open source in Jira");
  const failed = renderToStaticMarkup(<ReviewStatus data={partial} busy={false} onAction={vi.fn()} report={{ ...base,
    readiness: "cannot_verify", reasons: ["qa_unavailable"], summary: null, qa: null, qaFailure: "model_error",
    unresolved: [], freshness: { status: "stale", label: "Source changed · Run again" } }} />);
  expect(failed).toContain("Cannot verify");
  expect(failed).toContain("No QA result is available (the model did not respond), so no evidence is reported.");
  expect(failed).toContain("Source changed · Run again");
  expect(failed).not.toMatch(/QA verdict|Open source in Jira/);
});
