import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { AnalysisStatus, TestEvents } from "../ui/shell/ProjectPages";

const counts = { pending: 3, current: 20, stale: 0, held: 1, failed: 2, excluded: 1 };

test("M03: discovery, up to date, failed and limit hold are shown as separate states", () => {
  const html = renderToStaticMarkup(<AnalysisStatus value={{ state: "limit_reached", reasons: ["limit_reached", "initializing"],
    discovering: true, counts, targetTotal: 26, complete: false, lastCheckedAt: null }} />);
  expect(html).toContain("Daily limit reached");
  expect(html).toContain("Discovering issues · not complete yet");
  expect(html).toContain("20 of 26 tracked issues are up to date");
  expect(html).toContain("No full check yet");
  for (const row of ["Up to date</th><td>20", "Queued</th><td>3", "On hold · budget or authorization</th><td>1",
    "Failed</th><td>2", "Excluded by label</th><td>1"]) expect(html).toContain(row);
  expect(html).not.toContain("All tracked issues are up to date");
});

test("M03: a complete project says so, and a viewer without totals sees the operating state only", () => {
  const complete = renderToStaticMarkup(<AnalysisStatus value={{ state: "active", reasons: ["active"], discovering: false,
    counts: { ...counts, pending: 0, held: 0, failed: 0, current: 25 }, targetTotal: 25, complete: true,
    lastCheckedAt: "2026-12-19T07:00:00.000Z" }} />);
  expect(complete).toContain("All tracked issues are up to date");
  expect(complete).toContain('dateTime="2026-12-19T07:00:00.000Z"');
  const limited = renderToStaticMarkup(<AnalysisStatus value={{ state: "paused", reasons: ["paused", "manual"] }} />);
  expect(limited).toContain("Paused · no new analysis or results");
  expect(limited).toContain("Manual mode");
  expect(limited).not.toMatch(/<table|tracked issues/);
});

test("T06: the development test panel offers hold, replay and full-check controls and no Jira write", () => {
  const html = renderToStaticMarkup(<TestEvents call={async () => ({})} />);
  for (const label of ["Hold next delivery", "Release reversed twice", "Discard held", "Queue full check", "Refresh test log"])
    expect(html).toContain(label);
  expect(html).toContain("never writes to Jira or calls a model");
  expect(html).not.toMatch(/<table/);
});
