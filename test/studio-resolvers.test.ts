import { describe, expect, test } from "vitest";
import { StudioResolverService } from "../src/forge/studio-resolvers.js";
import { sendMessage, type Room } from "../src/domain/messenger.js";
import {
  extractSkillFromMessengerRoom,
  deliverCoachReportToMessenger
} from "../src/domain/studio-bridge.js";
import { WorkCoachEngine, planCoaching } from "../src/domain/coach/index.js";

const minaCtx = {
  accountId: "acc-mina",
  cloudId: "site-1",
  installContext: "ari:cloud:jira::site/site-1",
  installation: { ari: { installationId: "inst-1" } }
};

describe("Track C Forge Resolver API suite (docs/API_SPEC.md)", () => {
  test("supports studio.save/publish/deploy/preview with idempotency and rejects non-admin shared mutations", async () => {
    const api = new StudioResolverService({
      ports: {
        isProjectMember: async () => true,
        isProjectAdmin: async (accountId) => accountId === "acc-admin"
      }
    });

    // Save personal team with idempotency key
    const save1 = await api.invoke("studio.save", minaCtx, {
      requestId: "req-1",
      idempotencyKey: "idem-team-1",
      kind: "team",
      templateId: "TEAM-02",
      name: "My Release Team"
    });
    expect(save1.ok).toBe(true);
    const savedTeam = (save1 as { ok: true; data: { definitionId: string; version: number } }).data;

    // Replay same key + same payload returns original result
    const replay = await api.invoke("studio.save", minaCtx, {
      requestId: "req-1",
      idempotencyKey: "idem-team-1",
      kind: "team",
      templateId: "TEAM-02",
      name: "My Release Team"
    });
    expect(replay.ok).toBe(true);

    // Same key + different payload -> IDEMPOTENCY_CONFLICT
    const conflict = await api.invoke("studio.save", minaCtx, {
      requestId: "req-2",
      idempotencyKey: "idem-team-1",
      kind: "team",
      templateId: "TEAM-03",
      name: "Different Name"
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");

    // Non-admin cannot create shared project team
    const nonAdminShared = await api.invoke("studio.save", minaCtx, {
      requestId: "req-3",
      scopeType: "shared",
      projectId: "proj-pay",
      kind: "team",
      templateId: "TEAM-02",
      name: "Unauthorized Shared Team"
    });
    expect(nonAdminShared.ok).toBe(false);
    if (!nonAdminShared.ok) expect(nonAdminShared.code).toBe("NOT_AVAILABLE");

    // Publish + Deploy + Playground preview
    const pub = await api.invoke("studio.publish", minaCtx, {
      requestId: "req-4",
      definitionId: savedTeam.definitionId,
      expectedVersion: savedTeam.version
    });
    expect(pub.ok).toBe(true);

    const dep = await api.invoke("studio.deploy", minaCtx, {
      requestId: "req-5",
      teamDefinitionId: savedTeam.definitionId,
      projectIds: ["proj-pay"]
    });
    expect(dep.ok).toBe(true);

    const preview = await api.invoke("studio.preview", minaCtx, {
      requestId: "req-6",
      definitionId: savedTeam.definitionId,
      prompt: "Check release blockers"
    });
    expect(preview.ok).toBe(true);
  });

  test("handles knowledge, memory approval/delete, insights consent/export, and overview resolvers", async () => {
    const nowMs = Date.parse("2026-12-18T10:00:00Z");
    const api = new StudioResolverService({ nowMs: () => nowMs });

    // Knowledge connect + search + revoke
    const conn = await api.invoke("knowledge.connect", minaCtx, {
      requestId: "k-1",
      source: {
        sourceId: "src-1",
        sourceType: "markdown",
        title: "Release Checklist",
        referenceMode: "Pinned",
        revision: "v1",
        sections: [{ locator: { section: "Gate" }, text: "Require QA report link" }]
      }
    });
    expect(conn.ok).toBe(true);

    const search1 = await api.invoke("knowledge.search", minaCtx, {
      requestId: "k-2",
      keywords: ["QA"]
    });
    expect(search1.ok).toBe(true);

    await api.invoke("knowledge.disconnect", minaCtx, {
      requestId: "k-3",
      sourceId: "src-1",
      revoke: true
    });
    const search2 = await api.invoke("knowledge.search", minaCtx, {
      requestId: "k-4",
      keywords: ["QA"]
    });
    expect((search2 as { ok: true; data: { chunks: unknown[] } }).data.chunks).toHaveLength(0);

    // Memory propose + approve + delete
    const prop = await api.invoke("memory.propose", minaCtx, {
      requestId: "m-1",
      agentId: "agent-pm",
      text: "Prefer bulleted summaries"
    });
    expect(prop.ok).toBe(true);
    const proposalId = (prop as { ok: true; data: { proposalId: string } }).data.proposalId;

    const approved = await api.invoke("memory.decide", minaCtx, {
      requestId: "m-2",
      proposalId,
      decision: "approve",
      memoryScope: "agent_common"
    });
    expect(approved.ok).toBe(true);
    const memoryId = (approved as { ok: true; data: { memoryId: string } }).data.memoryId;

    const del = await api.invoke("memory.delete", minaCtx, {
      requestId: "m-3",
      memoryId
    });
    expect(del.ok).toBe(true);

    // Insights consent + coach report export + overview
    await api.invoke("insights.consent", minaCtx, { requestId: "i-1", active: true });
    const coached = await api.invoke("insights.coach", minaCtx, {
      requestId: "i-2",
      mode: "Balanced",
      medianResponseMinutes: 240,
      goals: [{ goalId: "g1", title: "Faster reply", baselineValue: 240, targetValue: 120, checkInDate: "2026-12-25" }],
      exportFormat: "markdown"
    });
    expect(coached.ok).toBe(true);

    const overview = await api.invoke("overview.get", minaCtx, { requestId: "o-1" });
    expect(overview.ok).toBe(true);
  });

  test("wires Messenger Save-as-skill extraction and blocks Work Coach delivery into shared project rooms", () => {
    const dmRoom: Room = {
      id: "room-dm-1",
      teamId: "team-personal-1",
      installationId: "inst-1",
      kind: "dm",
      members: [
        { id: "acc-mina", kind: "human", name: "Mina" },
        { id: "agent-coach", kind: "agent", name: "Work Coach" }
      ],
      groups: {},
      messages: []
    };
    const msgCtx = {
      installationId: "inst-1",
      actorId: "acc-mina",
      roomIds: ["room-dm-1"],
      now: 1_700_000_000_000,
      messageId: "msg-1",
      allowedCommands: ["/skill", "/remember"] as const,
      canRead: () => true
    };
    const roomWithMsg = sendMessage(dmRoom, msgCtx, {
      text: "Review PAY issues from 2026-12-01..2026-12-07 for Mina Park"
    });

    const draft = extractSkillFromMessengerRoom(roomWithMsg, "msg-1", {
      title: "PAY Weekly Review",
      projectKey: "PAY",
      dateRange: "2026-12-01..2026-12-07",
      ownerName: "Mina Park"
    });
    expect(draft?.status).toBe("Draft");
    expect(JSON.stringify(draft?.steps)).not.toContain("Mina Park");

    const engine = new WorkCoachEngine();
    const consent = { ownerAccountId: "acc-mina", active: true, consentVersion: 1 };
    const plan = planCoaching(consent, { medianResponseMinutes: 220, sampleIds: ["t-1"] }, []);
    const report = engine.generateReport(consent, "weekly", plan, []);

    const deliveredDm = deliverCoachReportToMessenger(
      roomWithMsg,
      { ...msgCtx, messageId: "msg-2" },
      report
    );
    expect(deliveredDm.ok).toBe(true);

    const projectRoom: Room = { ...dmRoom, id: "room-proj-1", kind: "project" };
    const blockedProject = deliverCoachReportToMessenger(
      projectRoom,
      { ...msgCtx, roomIds: ["room-proj-1"], messageId: "msg-3" },
      report
    );
    expect(blockedProject.ok).toBe(false);
    if (!blockedProject.ok) expect(blockedProject.code).toBe("PERSONAL_DM_ONLY");
  });
});
