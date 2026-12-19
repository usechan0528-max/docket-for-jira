import { SLASH_COMMANDS } from "../src/domain/overview/index";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { App } from "../ui/shell/App";
import { OverviewView } from "../ui/overview/OverviewView";
import { SkillsView } from "../ui/skills/SkillsView";

test("workspace destinations explain scope without requesting private data", () => {
  const html = renderToStaticMarkup(<App state={{status:"ready",surface:"global",canManage:false}}
    onLookup={vi.fn()} onSettings={vi.fn()} onRetry={vi.fn()}/>);
  expect(html).toContain("Plan your day");
  expect(html).toContain("Build and learn");
  expect(html).not.toContain("Waiting On");
});

test("overview formats authorized metrics and never dumps unknown fields", () => {
  const html = renderToStaticMarkup(<OverviewView overview={{
    viewKind:"personal_workspace", scope:{scopeType:"personal",ownerAccountId:"me",installationId:"test"},
    density:"Comfortable", navigationLinks:[], commands:SLASH_COMMANDS,
    widgets:[{id:"work_status",title:"Work Status",targetSurface:"my_tasks",count:2,
      items:[{myDayCount:2,waitingCount:1},{internal:"hidden-value"}]}]
  }} onMoveWidget={vi.fn()} onToggleWidget={vi.fn()} onNavigate={vi.fn()} onChangeDensity={vi.fn()}/>);
  expect(html).toContain("2 today");
  expect(html).not.toMatch(/hidden-value|myDayCount/);
  expect(html).toContain("Customize");
});

test("skill search has an accessible empty state", () => {
  const html = renderToStaticMarkup(<SkillsView scopeLabel="Personal" density="comfortable"
    skills={[]} onSaveDraft={vi.fn()} onExportJson={vi.fn()} onExportMarkdown={vi.fn()}/>);
  expect(html).toContain("Search skills");
  expect(html).toContain("No matching skills");
});

test("project home puts issue lookup before navigation and keeps private setup separate", () => {
  const html = renderToStaticMarkup(<App state={{status:"ready",surface:"project",canManage:false,projectKey:"PAY"}}
    onLookup={vi.fn()} onSettings={vi.fn()} onRetry={vi.fn()}/>);
  expect(html.indexOf("Open issue check")).toBeLessThan(html.indexOf("Track project work"));
  expect(html).not.toContain("My Tasks");
});

test("overview links only open matching personal item IDs",()=>{
  const html=renderToStaticMarkup(<OverviewView overview={{
    viewKind:"personal_workspace",scope:{scopeType:"personal",ownerAccountId:"me",installationId:"test"},
    density:"Comfortable",navigationLinks:[],commands:SLASH_COMMANDS,
    widgets:[{id:"approval_inbox",title:"Approval Inbox",targetSurface:"approval_inbox",count:2,
      items:[{approvalId:"a",issueKey:"PAY-1",route:"/approvals/a"},{approvalId:"b",issueKey:"PAY-2",route:"/tasks/a"}]}]
  }} onMoveWidget={vi.fn()} onToggleWidget={vi.fn()} onNavigate={vi.fn()} onChangeDensity={vi.fn()}/>);
  expect(html.match(/>Open approval</g)).toHaveLength(1);
});
