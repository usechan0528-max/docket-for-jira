import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ActivityRows, Requests, SourceLink, modelText, reasonText, ruleText } from "../ui/shell/ProjectPages";

// Judge install verification D-06, D-08, D-09: results showed internal codes and ids, and evidence
// could not be traced back to the Jira comment.
const row = {
  id: "10021/comment:10044#0", kind: "approval", deliverable: "Release approval", responderIds: ["acct-1", "acct-2"],
  state: "waiting", reasons: ["version_mismatch"], replyLinked: true, names: { "acct-1": "Alex Kim" },
  evidence: [{ quote: "Approved.", authorId: "acct-1", createdAt: "2026-12-17T00:00:00.000Z", sourceId: "comment:10044" }]
};

test("a request shows names, a plain reason and a link to the quoted comment", () => {
  const html = renderToStaticMarkup(<Requests rows={[row]} issueKey="DJV-3" />);
  expect(html).toContain("Responders · Alex Kim, acct-2");
  expect(html).toContain("Reply does not confirm the requested version");
  expect(html).not.toContain("version mismatch");
  expect(html).toContain("<footer>Alex Kim ");
  expect(html).toContain("Open comment in Jira");
});

test("only a plain issue key and comment id produce a link", () => {
  const render = (issueKey?: string, sourceId?: string) => renderToStaticMarkup(<SourceLink issueKey={issueKey} sourceId={sourceId} />);
  expect(render("DJV-3", "description:10021")).toContain("Open issue in Jira");
  for (const [key, source] of [[undefined, "comment:1"], ["DJV-3", undefined], ["DJV-3", "title"],
    ["DJV-3", "comment:1&x=1"], ["../x", "comment:1"], ["DJV-3?x", "comment:1"]] as const)
    expect(render(key, source)).toBe("");
});

test("labels use product wording", () => {
  expect(reasonText("approval_withdrawn")).toBe("Approval was withdrawn");
  expect(reasonText("some_new_code")).toBe("some new code");
  expect(modelText("gpt-6.2-sol:medium")).toBe("OpenAI GPT-6.2 Sol");
  expect(modelText("claude-opus-5-5:medium")).toBe("Claude Opus 5.5 (Anthropic)");
  expect(ruleText("policy-3")).toBe("Rules v3");
});

test("activity names the issue and request instead of the internal id", () => {
  const base = { change: "requested", requestId: "10021/comment:10044#0", at: "2026-12-17T01:00:00.000Z", from: "new", to: "waiting", policyVersion: "policy-1" };
  const named = renderToStaticMarkup(<ActivityRows rows={[{ ...base, issueKey: "DJV-3", deliverable: "Release approval" }]} />);
  expect(named).toContain("DJV-3 · Release approval");
  expect(named).not.toContain("10021/comment");
  expect(named).toContain("Rules v1");
  expect(renderToStaticMarkup(<ActivityRows rows={[base]} />)).toContain("10021/comment:10044#0");
});
