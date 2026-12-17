import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ReleaseRoom, ReleasePanel, readReleaseData } from "../ui/messenger/ReleaseRoom";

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
