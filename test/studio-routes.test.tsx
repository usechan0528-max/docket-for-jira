import React from "react";
import { StudioView } from "../ui/studio/StudioView";
import { SkillsView } from "../ui/skills/SkillsView";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StudioRoutes, callStudio, readDefinitions } from "../ui/shell/StudioRoutes";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@forge/bridge", () => ({ invoke }));

function render(page: React.ComponentProps<typeof StudioRoutes>["page"], scope: "personal" | "shared" = "personal") {
  return renderToStaticMarkup(<StudioRoutes scope={scope} page={page} density="compact" />);
}

test("Studio waits for scoped data before exposing any builder actions", () => {
  for (const scope of ["shared", "personal"] as const) {
    const html = render("Studio", scope);
    expect(html).toContain("Loading");
    expect(html).not.toMatch(/Save draft|Deploy|Publish version/);
  }
});

test("only personal routes show the skill validator and private previews", () => {
  expect(render("Skills")).toContain("Validate skill");
  for (const page of ["Skills", "Knowledge", "Coach"] as const) {
    expect(render(page, "shared")).not.toMatch(/Validate skill|Opt in|Save draft|memory proposals/i);
  }
  for (const page of ["Knowledge", "Coach", "Overview"] as const) {
    const html = render(page);
    expect(html).toContain("Preview only");
    expect(html).toContain("<fieldset disabled");
    expect(html).toContain('data-density="compact"');
  }
});

test("Forge calls bind responses to requests, tolerate body envelopes and omit authority fields", async () => {
  invoke.mockImplementationOnce((_, {payload}) => ({ body: {ok:true,requestId:payload.requestId,data:{items:[]}} }));
  await expect(callStudio("studio.list")).resolves.toEqual({items:[]});
  expect(invoke).toHaveBeenCalledWith("studio.call", {name:"studio.list",payload:{requestId:expect.any(String)}});
  invoke.mockResolvedValueOnce({ok:true,requestId:"stale",data:{items:[]}});
  await expect(callStudio("studio.list")).rejects.toThrow();
  invoke.mockImplementationOnce((_, {payload}) => ({ok:false,requestId:payload.requestId}));
  await expect(callStudio("studio.list")).rejects.toThrow();
});

test("a mixed scope or malformed list is never presented as an empty or authorized library", () => {
  const item = {definitionId:"a",version:1,name:"Reviewer",kind:"agent",status:"Draft",scope:{scopeType:"personal"}};
  expect(readDefinitions({items:[item]}, "personal")).toHaveLength(1);
  expect(() => readDefinitions({items:[item]}, "shared")).toThrow();
  expect(() => readDefinitions({items:[{...item,version:0}]}, "personal")).toThrow();
  expect(() => readDefinitions({}, "personal")).toThrow();
});

test("embedded views omit unavailable controls and standalone defaults stay intact", () => {
  const studio = {scopeLabel:"Personal",density:"compact" as const, roles:[],teamTemplates:[],
    onSaveDraft:vi.fn(),onPublish:vi.fn(),onDeploy:vi.fn(),onRunPreview:vi.fn()};
  const skills = {...studio,skills:[],onExportJson:vi.fn(),onExportMarkdown:vi.fn()};
  expect(renderToStaticMarkup(<StudioView {...studio} />)).toContain("Confirm deploy");
  expect(renderToStaticMarkup(<StudioView {...studio} enableDeploy={false} enableAdvanced={false} />))
    .not.toMatch(/Deploy|Advanced/);
  expect(renderToStaticMarkup(<SkillsView {...skills} />)).toContain("Save draft");
  expect(render("Skills")).not.toMatch(/Save draft|Export JSON|Advanced/);
});
