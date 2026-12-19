import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { StudioRoutes } from "../ui/shell/StudioRoutes";
import { MyTasks, ApprovalInbox } from "../ui/shell/PersonalPages";
import { ReleaseRoom } from "../ui/messenger/ReleaseRoom";
import { Activity, WaitingOn, ReviewItems, IssueResult, ProjectSettings } from "../ui/shell/ProjectPages";

function expectLoading(view: React.ReactElement, layout: string) {
  const html = renderToStaticMarkup(view);
  expect(html).toContain('data-skeleton="' + layout + '"');
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('role="status"');
  expect(html).not.toMatch(/role="alert"|No visible items|No current assessment/);
}

for (const page of ["Overview", "Studio", "Skills", "Knowledge", "Coach"] as const) {
  test(page + " reserves space before the first response", () => {
    expectLoading(<StudioRoutes page={page} scope="personal" density="comfortable" />, page);
  });
}

test("personal and project lists show placeholders before access is verified", () => {
  for (const view of [<MyTasks />, <ApprovalInbox />, <Activity />, <WaitingOn />,
    <ReviewItems reports />, <ReviewItems reports={false} />]) expectLoading(view, "list");
  expectLoading(<IssueResult issueKey="PAY-42" />, "panel");
  expectLoading(<ReleaseRoom />, "panel");
  expectLoading(<ProjectSettings />, "panel");
});
