import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { SurfaceState } from "../src/surface-contract";
import { App } from "../ui/shell/App";

function render(state: SurfaceState, canGoBack = false) {
  return renderToStaticMarkup(
    <App state={state} canGoBack={canGoBack} onLookup={vi.fn()} onSettings={vi.fn()} onRetry={vi.fn()} />
  );
}

const project = { status: "ready", surface: "project", canManage: false, projectKey: "PAY" } as const;

test("a personal workspace has no project controls or simulated review results", () => {
  const html = render({ status: "ready", surface: "global", canManage: false });
  expect(html).toContain("My Workspace");
  expect(html).not.toMatch(/<form|Agent Settings|Approved/);
});

test("studio navigation separates personal coaching from project resources and issue panels",()=>{
  const personal=render({status:"ready",surface:"global",canManage:false});
  for(const name of ["Studio","Overview","Knowledge","Skills","Coach"]) expect(personal).toContain(">"+name+"<");
  expect(render(project)).toContain(">Studio<");
  expect(render(project)).not.toContain(">Coach<");
  expect(render({...project,surface:"issue",issueKey:"PAY-42"})).not.toContain(">Studio<");
});

test("project readers can look up an issue but only admins see settings", () => {
  const html = render(project);
  expect(html).toContain("Project AI Team");
  expect(html).toContain("PAY");
  expect(html).toContain("Issue key");
  expect(html).toContain('type="submit"');
  expect(html).not.toContain("Agent Settings");
  expect(render({ ...project, canManage: true })).toContain("Agent Settings");
});

test("the native panel and project fallback show the same access-checked issue view", () => {
  for (const surface of ["issue", "project"] as const) {
    const html = render({ ...project, surface, issueKey: "PAY-42" });
    expect(html).toContain("Completion Check");
    expect(html).toContain("PAY-42");
    expect(html).toContain("Checking issue access");
    expect(html).not.toMatch(/Approved|Fulfilled/);
  }
});

test("settings require admin access and disclose no project when denied", () => {
  const settings = { ...project, surface: "settings" } as const;
  expect(render(settings)).not.toMatch(/PAY|Agent Settings/);
  expect(render({ ...settings, canManage: true })).toContain("Agent Settings");
});

test("pending and unavailable surfaces disclose no controls except retry", () => {
  const pending = render({ status: "loading" });
  expect(pending).toContain('role="status"');
  expect(pending).toContain('data-skeleton="access"');
  expect(pending).not.toContain("<button");
  const denied = render({ status: "unavailable" });
  expect(denied).toContain("Try again");
  expect(denied).not.toMatch(/PAY|<form|Settings/);
});

test("only project-origin checks and settings provide a return path", () => {
  for (const surface of ["issue", "settings"] as const) {
    const state = { ...project, surface, issueKey: "PAY-42", canManage: true };
    expect(render(state)).not.toContain("Back to project");
    expect(render(state, true)).toContain("Back to project");
  }
});

test("Messenger is available only from a ready personal or project page", () => {
  expect(render(project)).toContain("Open Messenger");
  expect(render({ status: "ready", surface: "global", canManage: false })).toContain("Open Messenger");
  expect(render({ ...project, surface: "settings", canManage: true })).not.toContain("Open Messenger");
  expect(render({ ...project, surface: "issue", issueKey: "PAY-42" })).not.toContain("Open Messenger");
});

test("integrated navigation confines tasks to personal scope",()=>{
  const personal=render({status:"ready",surface:"global",canManage:false});
  expect(personal).toContain(">My Tasks<");
  expect(personal).toContain(">Approval Inbox<");
  expect(render(project)).not.toContain(">My Tasks<");
  for(const name of ["Overview","Waiting On","Agent Activity","Approval Inbox"])
    expect(render(project)).toContain(">"+name+"<");
});
