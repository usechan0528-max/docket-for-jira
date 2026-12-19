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
  expectLoading(<MyTasks />, "tasks");
  expectLoading(<ApprovalInbox />, "approvals");
  expectLoading(<Activity />, "activity");
  expectLoading(<WaitingOn />, "waitingOn");
  expectLoading(<ReviewItems reports />, "reports");
  expectLoading(<ReviewItems reports={false} />, "risks");
  expectLoading(<IssueResult issueKey="PAY-42" />, "issue");
  expectLoading(<ReleaseRoom />, "release");
  expectLoading(<ProjectSettings />, "settings");
});

test("overview reserves its toolbar, navigation, six default widgets and commands", () => {
  const html = renderToStaticMarkup(<StudioRoutes page="Overview" scope="personal" density="comfortable" />);
  expect(html.match(/class="skeleton-card"/g)).toHaveLength(6);
  expect(html).toContain("skeleton-tabs");
  expect(html).toContain("skeleton-commands");
  const project = renderToStaticMarkup(<StudioRoutes page="Overview" scope="shared" density="comfortable" />);
  expect(project.match(/class="skeleton-card"/g)).toHaveLength(5);
});

test("task placeholders reserve input and action rows without exposing controls", () => {
  const html = renderToStaticMarkup(<MyTasks />);
  expect(html).toContain("skeleton-task");
  expect(html).not.toMatch(/<input|<select|<textarea/);
});

test("builder and library views reserve their own panels before data arrives", () => {
  for (const [page, count] of [["Studio", 4], ["Skills", 8], ["Knowledge", 4], ["Coach", 1]] as const) {
    const html = renderToStaticMarkup(<StudioRoutes page={page} scope="personal" density="comfortable" />);
    expect(html.match(/class="skeleton-panel/g)).toHaveLength(count);
    expect(html).not.toMatch(/<button|<input|<textarea/);
  }
});
