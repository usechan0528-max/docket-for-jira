import { expect, test } from "vitest";
import { resolveReportRoute } from "../src/domain/routing/index.js";
import { computeInsights } from "../src/domain/insights/index.js";

test("C-017 a missing leader has no implicit fallback recipient", () => {
  const input = { leaderMode: "leaderless", ownerAccountId: "Mina", leaderAgentId: null,
    severity: "Normal", configuredTarget: "team_leader" } as const;
  for (const route of [input, {...input, leaderMode:"ai_leader",leaderAgentId:"PM",leaderActive:false} as const]) {
    expect(resolveReportRoute(route)).toMatchObject({ recipientType:"activity_log", deliveryMode:"log_only" });
    expect(resolveReportRoute({...route, fallbackTarget:"owner_dm"}))
      .toEqual({ recipientType:"user", recipientId:"Mina", deliveryMode:"batched" });
    expect(resolveReportRoute({...route, severity:"Critical"}))
      .toMatchObject({ recipientType:"user", recipientId:"Mina", deliveryMode:"immediate" });
  }
});

test("C-036 expose UTC source filters and sample IDs only to consenting owners", () => {
  const endMs = Date.parse("2026-12-19T01:00:00Z");
  const day = 86_400_000;
  const range = { startMs:endMs - 30*day, endMs };
  const consent = { ownerAccountId:"mina", viewerAccountId:"mina", active:true, consentVersion:1 };
  const sample = Array.from({length:10}, (_, i) => ({
    taskId:"t"+i, ownerAccountId:i===9 ? "other" : "mina",
    createdAtMs:endMs - (i + 1 + (i>=5 ? 30 : 0))*day,
    completedAtMs:null, planned:false, initialDueMs:null, currentDueMs:null, aiAssisted:false, loggedIntervals:[]
  }));
  const result = computeInsights(consent, range, sample, {updatedAtMs:endMs + 1000});
  expect(result.metrics?.currentPeriod.sampleTaskIds).toEqual(["t0","t1","t2","t3","t4"]);
  expect(result.metrics?.previousPeriod.sampleTaskIds).toEqual(["t5","t6","t7","t8"]);
  expect(result.provenance).toEqual({source:"My Tasks", filter:"Created date", timeZone:"UTC", current:range,
    previous:{startMs:endMs-60*day,endMs:range.startMs-1}, updatedAtMs:endMs + 1000});
  for (const denied of [{...consent,active:false},{...consent,viewerAccountId:"other"}]) {
    expect(computeInsights(denied,range,sample).provenance).toBeUndefined();
  }
});
