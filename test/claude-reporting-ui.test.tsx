import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { decideReport, defaultReportingSettings, type ReportRecipients, type ReportSubject } from "../src/domain/reports";
import { ReportingSettingsForm, ReportingSettingsPanel, describeDecision } from "../ui/studio/ReportingSettings";
import { TrackCWorkspace } from "../ui/studio/TrackCWorkspace";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

// Synthetic settings only.
const NOW = Date.parse("2026-12-18T12:00:00Z");
const view = (over = {}) => ({ version: 2, updatedAt: "2026-12-18T10:00:00.000Z",
  settings: { ...defaultReportingSettings(), ...over } });
const never = async (): Promise<never> => { throw Error("unused"); };
const client = { getReportingSettings: never, saveReportingSettings: never, snoozeReports: never, previewReport: never } as unknown as TrackCBridgeClient;

test("the form covers events, destinations, timing, conditions, quiet hours, repeats, watching and the leader fallback", () => {
  const html = renderToStaticMarkup(<ReportingSettingsForm now={NOW} onSave={() => {}} onSnooze={() => {}} view={view({
    conditions: [{ id: "c1", when: { eventType: "approval_needed", watchedOnly: true }, destination: "personal" }],
    watchedIssues: ["PAY-1", "PAY-2"], snoozeUntil: NOW + 3_600_000 })} />);
  for (const text of ["Report these events", "An approval was withdrawn", "Destination and timing by severity", "Critical destination",
    "Grouped every 15 minutes", "Once a day", "Activity record only", "Conditions (1)", "watched issues only", "Remove condition 1",
    "If the team leader is not available", "A redirected report always says so", "Quiet hours", "Critical reports still come through",
    "Do not repeat the same report within", "Remind when nobody responded", "Bring it to me when nobody responded",
    "Report watched issues only", "Saved version 2", "Snoozed until 2026-12-18 13:00 UTC", "End snooze", "Critical reports are never snoozed"])
    expect(html).toContain(text);
  expect(html).toContain('value="PAY-1, PAY-2"');
  expect(html).toContain('value="22:00"');
  // Every field has a label or an accessible name.
  expect(html.match(/<select(?![^>]*(aria-label|id)=)/g)).toBeNull();

  const fresh = renderToStaticMarkup(<ReportingSettingsForm now={NOW} onSave={() => {}} onSnooze={() => {}}
    view={{ version: 0, updatedAt: null, settings: defaultReportingSettings() }} />);
  expect(fresh).toContain("Using the defaults");
  expect(fresh).toContain("Reports are not snoozed");
  expect(fresh).not.toContain("End snooze");
});

test("a decision is described in plain words, and a fallback is always named", () => {
  const subject: ReportSubject = { incidentId: "i", version: 1, eventType: "waiting_overdue", severity: "High", sourceRefs: ["PAY-1"], createdAt: NOW };
  const people = (over: Partial<ReportRecipients> = {}): ReportRecipients => ({ owner: "mina", leader: null, channel: "room", permitted: () => true, ...over });
  const at = { now: NOW, offsetMinutes: 0 };
  expect(describeDecision(decideReport(defaultReportingSettings(), subject, people(), at)))
    .toBe("Sent now to: Me (direct message). It was meant for team leader, but the team has no available leader.");
  expect(describeDecision(decideReport({ ...defaultReportingSettings(), leaderFallback: "activity_only" }, subject, people(), at)))
    .toContain("Written to the activity record only.");
  expect(describeDecision(decideReport(defaultReportingSettings(), { ...subject, severity: "Normal" }, people(), at)))
    .toBe("Held for: Team channel. It is grouped with other reports.");
  expect(describeDecision(decideReport(defaultReportingSettings(), subject, people({ permitted: () => false }), at)))
    .toBe("Not sent. Nobody who would receive it can open the evidence.");
  expect(describeDecision(decideReport(defaultReportingSettings(), { ...subject, acknowledged: true }, people(), at)))
    .toContain("Not sent again");
});

test("reporting settings load in the personal Studio only and are absent for a client without them", () => {
  expect(renderToStaticMarkup(<ReportingSettingsPanel client={client} />)).toContain("Loading your reporting settings");
  const ready = renderToStaticMarkup(<ReportingSettingsPanel client={client} initial={view()} />);
  expect(ready).toContain("Save reporting settings");
  expect(ready).toContain("Try a report");
  expect(ready).toContain("Nothing is sent.");
  expect(renderToStaticMarkup(<ReportingSettingsPanel client={{} as TrackCBridgeClient} />)).toBe("");

  const base = { listDefinitions: never, listDeployments: never } as unknown as TrackCBridgeClient;
  const personal = renderToStaticMarkup(<TrackCWorkspace scope="personal" density="comfortable" page="Studio" client={{ ...base, ...client }} />);
  const shared = renderToStaticMarkup(<TrackCWorkspace scope="shared" density="comfortable" page="Studio" client={{ ...base, ...client }} />);
  expect(personal).toContain("Loading your reporting settings");
  expect(shared).not.toContain("reporting settings");
});
