import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import {
  ActivityRows, AnalysisStatus, DETAIL_ACTIONS, WaitingDetailView, WaitingOnDetail, type WaitingDetailData
} from "../ui/shell/ProjectPages";

const base: WaitingDetailData = {
  request: {
    id: "142/C1#2", kind: "approval", deliverable: "Release approval", responderIds: ["j"], issueKey: "PAY-142",
    state: "waiting", reasons: ["promised"], replyLinked: true, bucket: "none", assumedUtc: false, due: null,
    evidence: [
      { quote: "배포를 승인해 주세요", authorId: "m", createdAt: "2026-12-17T00:00:00.000Z", relation: "request" },
      { quote: "금요일 오전에 검토할게요", authorId: "j", createdAt: "2026-12-17T00:15:00.000Z", relation: "promise" }
    ]
  },
  jiraStatus: { name: "Done", category: "done" },
  reply: { linked: true, acknowledgedOnly: true },
  fulfilment: { state: "waiting", fulfilledBy: null },
  viewer: { hidden: false, canHide: true, canCorrect: false, canFollowUp: true },
  decisionVersion: 0, decisions: [],
  activity: [{ id: "142/C1#2@1", issueId: "142", change: "requested", requestId: "142/C1#2", at: "2026-12-17T01:00:00.000Z",
    from: "new", to: "waiting", policyVersion: "policy-1", resultVersion: 1 }],
  policyVersion: "policy-1", resultVersion: 1, basedOn: "Based on shared issue content"
};

test("P14: the detail shows Jira status, reply and Docket assessment as three separate facts", () => {
  const html = renderToStaticMarkup(<WaitingDetailView value={base} onAction={() => {}} />);
  expect(html).toContain("<dt>Jira status</dt><dd>Done</dd>");
  expect(html).toContain("<dt>Reply</dt><dd>Reply linked · not a fulfilment</dd>");
  expect(html).toContain("<dt>Docket assessment</dt><dd>waiting</dd>");
  expect(html).toContain("Jira shows this issue as done, but this request is not fulfilled.");
  // Quotes keep their original language; product text is English.
  expect(html).toContain("금요일 오전에 검토할게요");
  expect(html).toContain("Based on shared issue content");
  expect(html).toContain("Rule policy-1 · Result v1");
  // A requester may hide and report; reviewer-only corrections are not offered.
  expect(html).toContain("Hide for me");
  expect(html).toContain("Report a wrong result");
  expect(html).not.toMatch(/Exclude from tracking|Restore tracking|Set back to waiting/);
});

test("P14: reviewer actions depend on the current decision, and a withdrawn approval is called out", () => {
  const withdrawn: WaitingDetailData = {
    ...base,
    request: { ...base.request, state: "needs_review", reasons: ["approval_withdrawn"] },
    fulfilment: { state: "needs_review", fulfilledBy: null },
    viewer: { hidden: true, canHide: false, canCorrect: true, canFollowUp: false }
  };
  const html = renderToStaticMarkup(<WaitingDetailView value={withdrawn} onAction={() => {}} />);
  expect(html).toContain("The approval was withdrawn. The earlier approval no longer counts.");
  expect(html).toContain("Hidden from your personal tabs.");
  expect(html).toContain("Exclude from tracking");
  expect(html).toContain("Set back to waiting");
  expect(html).not.toMatch(/Hide for me|Show again|Restore tracking/);
  const excluded = renderToStaticMarkup(<WaitingDetailView onAction={() => {}} value={{ ...withdrawn,
    request: { ...withdrawn.request, state: "excluded" }, fulfilment: { state: "excluded", fulfilledBy: null },
    decisionVersion: 1, decisions: [{ version: 1, action: "exclude", reason: "Tracked elsewhere", reviewerId: "a", at: "2026-12-17T02:00:00.000Z" }] }} />);
  expect(excluded).toContain("Restore tracking");
  expect(excluded).toContain("Reviewer · exclude");
  expect(excluded).not.toContain(">Exclude from tracking<");
  // Read-only rendering offers no actions at all.
  expect(renderToStaticMarkup(<WaitingDetailView value={withdrawn} />)).not.toContain("<button");
});

test("P14: every change states who it affects before it runs", () => {
  expect(DETAIL_ACTIONS.hide.scope).toMatch(/Only your own Waiting On tabs/);
  for (const action of ["exclude", "restore", "set_waiting"] as const) {
    expect(DETAIL_ACTIONS[action].scope).toMatch(/everyone who can read this issue/);
    expect(DETAIL_ACTIONS[action].reason).toBe(true);
  }
  expect(DETAIL_ACTIONS.set_waiting.scope).toContain("does not approve anything");
  expect(DETAIL_ACTIONS.report.scope).toContain("does not change until a reviewer decides");
});

test("P14: before the server answers, the detail frame holds no request content", () => {
  const html = renderToStaticMarkup(<WaitingOnDetail requestId="142/C1#2" call={async () => { throw Error("NOT_AVAILABLE"); }} />);
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toMatch(/142|C1|PAY|role="alert"/);
});

test("P14: activity rows separate the recorded change from the current state", () => {
  const rows = [
    { id: "r1", issueId: "142", change: "fulfilled", requestId: "142/C1#2", at: "2026-12-17T01:05:00.000Z", from: "waiting", to: "fulfilled", policyVersion: "policy-1", resultVersion: 2 },
    { id: "r2", issueId: "142", change: "excluded", requestId: "142/C1#1", at: "2026-12-17T01:06:00.000Z", from: "waiting", to: "excluded", policyVersion: "policy-1", actor: "reviewer", reason: "Duplicate" }
  ];
  const html = renderToStaticMarkup(<ActivityRows rows={rows} onCompare={() => {}} onIssue={() => {}}
    now={{ r1: { state: "needs_review", deliverable: "Release approval" }, r2: "unavailable" }} />);
  expect(html).toContain("Then · waiting → fulfilled");
  expect(html).toContain("Now · needs review");
  expect(html).toContain("Now · No longer available");
  expect(html).toContain("Reviewer");
  expect(html).toContain("Reason · Duplicate");
  expect(html.match(/Compare with now/g)).toHaveLength(2);
});

test("P19: a failed full check is shown as unverified, never as complete", () => {
  const html = renderToStaticMarkup(<AnalysisStatus value={{ state: "check_failed", reasons: ["check_failed"], discovering: false,
    counts: { pending: 0, current: 5, stale: 0, held: 0, failed: 0, excluded: 0 }, targetTotal: 5, complete: false,
    lastCheckedAt: "2026-12-19T07:00:00.000Z", checkFailedAt: "2026-12-19T08:00:00.000Z" }} />);
  expect(html).toContain("Last full check could not list the project");
  expect(html).not.toContain("All tracked issues are up to date");
});
