import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { buildCoachBrief, type CoachBriefMetrics } from "../src/domain/coach";
import { CoachBriefView, CoachSettingsForm } from "../ui/coach/CoachBrief";

// Synthetic metrics only.
const metrics = (over: Partial<CoachBriefMetrics>): { currentPeriod: CoachBriefMetrics } => ({ currentPeriod: {
  createdCount: 12, completedCount: 8, overdueCount: 4, unplannedCount: 2, currentDueOnTimeRate: 0.75, medianResponseMinutes: null,
  responseSampleCount: 0, waitingMinutesUnion: 0, openUnansweredCount: 0, heatmapBuckets: {}, recurringBottlenecks: [],
  sampleTaskIds: [], ...over } });

test("the brief shows observations with their sample, labels inferences and states what Docket will not do", () => {
  const html = renderToStaticMarkup(<CoachBriefView brief={{ status: "ok", ...buildCoachBrief(metrics({}), { periodDays: 30 }) }} />);
  expect(html).toContain("What the last 30 days show");
  expect(html).toContain("Based on 12 of your own items.");
  expect(html).toContain("never compared with other people or sent to a manager");
  expect(html).toContain("4 of 12 items are open past their current due date.");
  expect(html).toContain("Sample: 12");
  expect(html).toContain("Inference · medium confidence · from: 4 of 12 items are open past their current due date. (12 in sample)");
  expect(html).toContain("<strong>Scheduling</strong>");
  expect(html).toContain("Docket does not change your schedule, memory or permissions.");
  // Observed facts come before anything inferred.
  expect(html.indexOf("Observed")).toBeLessThan(html.indexOf("Possible reading"));
});

test("too little data is said plainly and no advice is rendered", () => {
  const html = renderToStaticMarkup(<CoachBriefView brief={{ status: "ok",
    ...buildCoachBrief(metrics({ createdCount: 1, completedCount: 0, overdueCount: 1 }), { periodDays: 30 }) }} />);
  expect(html).toContain("Not enough data yet");
  expect(html).toContain("There is 1 item in this period. At least 5 are needed before anything is inferred or suggested.");
  expect(html).not.toContain("You could try");
  expect(html).not.toContain("Possible reading");
  expect(renderToStaticMarkup(<CoachBriefView brief={{ status: "consent_required" }} />)).toBe("");
});

test("coach settings offer frequency, a custom weekly count and quiet hours", () => {
  const html = renderToStaticMarkup(<CoachSettingsForm mode="Custom" weeklyCap={2} quietHoursUtc={{ startHour: 22, endHour: 7 }} onSave={() => {}} />);
  expect(html).toContain("How often the coach may suggest something");
  expect(html).toContain("Suggestions per week");
  expect(html).toMatch(/id="coach-cap"[^>]*value="2"/);
  expect(html).toContain("Stay quiet during set hours");
  expect(html).toMatch(/<option value="22" selected="">22:00 UTC<\/option>/);
  const plain = renderToStaticMarkup(<CoachSettingsForm mode="Balanced" weeklyCap={3} onSave={() => {}} />);
  expect(plain).not.toContain("Suggestions per week");
  expect(plain).not.toContain("Quiet from");
});
