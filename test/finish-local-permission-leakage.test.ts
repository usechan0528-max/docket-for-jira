import { describe, expect, it } from "vitest";
import { authorize, parseIdentity, visiblePage, type AccessContext, type Resource } from "../src/domain/access";
import { KnowledgeIndex } from "../src/domain/knowledge/knowledge";
import { MemoryManager } from "../src/domain/memory/memory";
import { modelSources, shareableSources } from "../src/domain/requests/sources";
import type { AssessedRequest, IssueFacts } from "../src/domain/requests/types";
import { waitingOn } from "../src/domain/requests/views";
import { aiTaskView, decideAiAccess, isNarrowing, teamMayUse } from "../src/domain/workspace/access";
import type { AiAccess, AiPrincipal, PersonalTask, TeamInfo } from "../src/domain/workspace/types";

const BASE_ISO = "2026-12-21T14:00:00.000Z";
const BASE_MS = Date.parse(BASE_ISO);

function makeIdentity(accountId: string, deploymentId?: string) {
  const parsed = parseIdentity({
    accountId,
    cloudId: "cloud-rel",
    installContext: "ari:cloud:jira::site/cloud-rel",
    installation: { ari: { installationId: "inst-rel" } },
  });
  if (!parsed) throw new Error("Expected valid synthetic identity");
  return deploymentId ? { ...parsed, deploymentId } : parsed;
}

function makeResource(id: string, overrides: Partial<Resource> = {}): Resource {
  return {
    id,
    teamId: "team-rel-shared",
    scope: "shared",
    installationId: "inst-rel",
    cloudId: "cloud-rel",
    projectId: "10420",
    accessVersion: 3,
    fields: ["summary", "status"],
    sources: [`issue:${id}`],
    ...overrides,
  };
}

function makeAccess(readableSources: string[], overrides: Partial<AccessContext> = {}): AccessContext {
  return {
    projectId: "10420",
    projectMember: true,
    projectAdmin: false,
    allowedActions: ["read"],
    readableSources,
    deployments: [
      { deploymentId: "dep-shared-rel", teamId: "team-rel-shared", scope: "shared", active: true },
    ],
    ...overrides,
  };
}

describe("finish-local permission leakage regression suite", () => {
  it("blocks open detail view after access withdrawal and revokes permission between list and detail", () => {
    const sam = makeIdentity("user-sam", "dep-shared-rel");
    const rel101 = makeResource("REL-101");
    const rel108 = makeResource("REL-108");

    // Step 1: List initially includes REL-101 and REL-108 while permitted
    const listBefore = visiblePage(
      sam,
      [rel101, rel108],
      makeAccess(["issue:REL-101", "issue:REL-108"]),
      { scopeRef: "team-rel-shared", cursor: 0, limit: 10 }
    );
    expect(listBefore.items.map((r) => r.id)).toEqual(["REL-101", "REL-108"]);
    expect(authorize(sam, "read", rel108, makeAccess(["issue:REL-101", "issue:REL-108"]))).toBe(true);

    // Step 2: Access to REL-108 is withdrawn between list load and opening detail
    const revokedCtx = makeAccess(["issue:REL-101"]);
    expect(authorize(sam, "read", rel108, revokedCtx)).toBe(false);

    // Step 3: Aggregate count excludes REL-108 without leaking hidden existence
    const listAfter = visiblePage(
      sam,
      [rel101, rel108],
      revokedCtx,
      { scopeRef: "team-rel-shared", cursor: 0, limit: 10 }
    );
    expect(listAfter.items.map((r) => r.id)).toEqual(["REL-101"]);
    expect(listAfter.total).toBe(1);
  });

  it("prevents hidden information from leaking into Waiting On aggregate counts", () => {
    const makeReq = (id: string, issueId: string, label: string): AssessedRequest => ({
      id,
      issueId,
      sourceId: `CMT-${label}`,
      unit: 1,
      kind: "approval",
      requesterId: "user-mina",
      responderIds: ["user-priya"],
      assignment: "single",
      deliverable: `Approve ${label}`,
      target: { subject: `${label} release` },
      requestedAt: BASE_ISO,
      due: null,
      state: "waiting",
      reasons: ["acknowledged"],
      risks: [],
      replyLinked: true,
      outcome: null,
      fulfilledBy: null,
      promisedDate: null,
      evidence: [],
    });

    const allRequests = [
      makeReq("REQ-101-APP", "20101", "REL-101"),
      makeReq("REQ-108-SEC", "20108", "REL-108"),
    ];

    const samVisible = new Set(["20101"]);
    const samTeamWaiting = waitingOn(
      allRequests.filter((r) => samVisible.has(r.issueId)),
      "user-sam",
      "team",
      { now: BASE_ISO }
    );

    const totalEntries = samTeamWaiting.reduce((acc, g) => acc + g.requests.length, 0);
    expect(totalEntries).toBe(1);
    expect(JSON.stringify(samTeamWaiting)).not.toContain("REL-108");
  });

  it("excludes restricted comments from both shareableSources and modelSources", () => {
    const facts: IssueFacts = {
      installationId: "inst-rel",
      projectId: "10420",
      issueId: "20101",
      issueKey: "REL-101",
      status: { name: "Done", category: "done" },
      complete: true,
      sourceVersion: 1,
      sources: [
        {
          id: "CMT-101-4",
          issueId: "20101",
          kind: "comment",
          revision: "1",
          authorId: "user-priya",
          createdAt: BASE_ISO,
          visibility: "public",
          blocks: [{ kind: "text", text: "Saw the security and QA updates—will check after 2 PM sync." }],
          mentions: [],
          references: [],
        },
        {
          id: "CMT-101-5",
          issueId: "20101",
          kind: "comment",
          revision: "1",
          authorId: "user-mina",
          createdAt: BASE_ISO,
          visibility: "restricted",
          blocks: [{ kind: "text", text: "INTERNAL_ADMIN_NOTE: rollback token secret-xyz" }],
          mentions: [],
          references: [],
        },
      ],
    };

    const shared = shareableSources(facts);
    const forModel = modelSources(shared);

    expect(shared.map((s) => s.id)).toEqual(["CMT-101-4"]);
    expect(forModel.map((s) => s.id)).toEqual(["CMT-101-4"]);
    expect(JSON.stringify(forModel)).not.toContain("INTERNAL_ADMIN_NOTE");
  });

  it("handles access loss during pagination without leaking revoked items or stale totals", () => {
    const sam = makeIdentity("user-sam", "dep-shared-rel");
    const items = [1, 2, 3, 4].map((n) => makeResource(`REL-10${n}`));

    const page1 = visiblePage(
      sam,
      items,
      makeAccess(["issue:REL-101", "issue:REL-102", "issue:REL-103", "issue:REL-104"]),
      { scopeRef: "team-rel-shared", cursor: 0, limit: 2 }
    );
    expect(page1.items.map((i) => i.id)).toEqual(["REL-101", "REL-102"]);
    expect(page1.total).toBe(4);
    expect(page1.nextCursor).toBe(2);

    // Access to REL-103 and REL-104 is revoked before page 2 is fetched
    const page2 = visiblePage(
      sam,
      items,
      makeAccess(["issue:REL-101", "issue:REL-102"]),
      { scopeRef: "team-rel-shared", cursor: 2, limit: 2 }
    );
    expect(page2.items).toEqual([]);
    expect(page2.total).toBe(2);
    expect(page2.nextCursor).toBeNull();
  });

  it("rejects old detail links with stale accessVersion or inactive deployment", () => {
    const samOldLink = makeIdentity("user-sam", "dep-old-revoked");
    const rel101 = makeResource("REL-101", { accessVersion: 3 });

    expect(
      authorize(
        samOldLink,
        "read",
        rel101,
        makeAccess(["issue:REL-101"], {
          deployments: [
            { deploymentId: "dep-old-revoked", teamId: "team-rel-shared", scope: "shared", active: false },
          ],
        })
      )
    ).toBe(false);

    // Personal resource with stale consent accessVersion (2 vs 3) must be denied
    const minaPersonal = makeIdentity("user-mina", "dep-personal-1");
    const privateRes = makeResource("PRIV-1", {
      scope: "personal",
      ownerId: "user-mina",
      teamId: "team-mina-personal",
      accessVersion: 3,
    });
    expect(
      authorize(
        minaPersonal,
        "read",
        privateRes,
        makeAccess(["issue:PRIV-1"], {
          deployments: [
            { deploymentId: "dep-personal-1", teamId: "team-mina-personal", scope: "personal", active: true },
          ],
          consent: {
            resourceId: "PRIV-1",
            accessVersion: 2,
            deployments: ["dep-personal-1"],
            fields: ["summary", "status"],
          },
        })
      )
    ).toBe(false);
  });

  it("enforces personal vs shared team boundaries and disabled AI access on personal tasks", () => {
    const personalTeam: TeamInfo = {
      teamId: "team-personal-mina",
      installationId: "inst-rel",
      scope: "personal",
      ownerId: "user-mina",
      active: true,
      members: [{ agentId: "agent-pm", role: "member", joinedAt: "2026-12-01T00:00:00.000Z" }],
    };
    const sharedTeam: TeamInfo = {
      teamId: "team-shared-rel",
      installationId: "inst-rel",
      scope: "shared",
      ownerId: "user-admin",
      active: true,
      members: [{ agentId: "agent-rel-lead", role: "leader", joinedAt: "2026-12-01T00:00:00.000Z" }],
    };

    const blockedAccess: AiAccess = {
      mode: "none",
      teamIds: [],
      agentIds: [],
      fields: { notes: false, attachments: false },
      grantedAt: {},
      consents: [],
    };

    const blockedTask: PersonalTask = {
      id: "PRIV-1",
      installationId: "inst-rel",
      ownerId: "user-mina",
      title: "Verify Q4 vendor checklist",
      description: "Private review",
      notes: "Confidential legal note",
      status: "open",
      priority: "high",
      startDate: null,
      dueDate: "2026-12-22",
      dueTime: null,
      tags: ["vendor"],
      checklist: [],
      attachments: [{ id: "att-1", name: "contract.pdf", objectKey: "obj-contract-1" }],
      estimateMinutes: 30,
      recurrence: null,
      occurrences: {},
      block: null,
      reminders: [],
      timeEntries: [],
      timer: null,
      jiraIssueId: null,
      seq: 1,
      accessVersion: 1,
      access: blockedAccess,
      createdAt: BASE_ISO,
      updatedAt: BASE_ISO,
      links: { issueIds: [], requestIds: [], candidateIds: [] },
    };

    const personalPrincipal: AiPrincipal = { teamId: "team-personal-mina", agentId: "agent-pm" };
    const sharedPrincipal: AiPrincipal = { teamId: "team-shared-rel", agentId: "agent-rel-lead" };

    expect(decideAiAccess(blockedTask, personalPrincipal, personalTeam)).toEqual({
      allowed: false,
      reason: "no_ai_access",
    });
    expect(decideAiAccess(blockedTask, sharedPrincipal, sharedTeam).allowed).toBe(false);
    expect(teamMayUse(blockedTask, personalTeam)).toBe(false);

    // Personal team granted access (without notes field) still blocks shared team and hides notes
    const personalAllowedAccess: AiAccess = {
      mode: "default_team",
      teamIds: ["team-personal-mina"],
      agentIds: [],
      fields: { notes: false, attachments: false },
      grantedAt: { "team-personal-mina": BASE_ISO },
      consents: [],
    };
    const personalAllowedTask: PersonalTask = {
      ...blockedTask,
      id: "PRIV-2",
      access: personalAllowedAccess,
    };

    expect(decideAiAccess(personalAllowedTask, personalPrincipal, personalTeam).allowed).toBe(true);
    expect(decideAiAccess(personalAllowedTask, personalPrincipal, personalTeam, "notes")).toEqual({
      allowed: false,
      reason: "field_protected",
    });
    expect(decideAiAccess(personalAllowedTask, sharedPrincipal, sharedTeam).allowed).toBe(false);
    expect(teamMayUse(personalAllowedTask, sharedTeam)).toBe(false);
    expect(aiTaskView(personalAllowedTask).notes).toBeUndefined();
    expect(isNarrowing(personalAllowedAccess, blockedAccess)).toBe(true);
  });

  it("enforces memory withdrawal and knowledge source revocation immediately", async () => {
    const scope = {
      installationId: "inst-rel",
      scopeType: "personal" as const,
      ownerAccountId: "user-mina",
    };

    // Memory withdrawal (delete immediately removes from long-term query)
    const memory = new MemoryManager({ nowMs: () => BASE_MS });
    const proposal = memory.proposeDirectMemory(scope, {
      agentId: "agent-pm",
      text: "Exclude weekends from release reminders",
    });
    const approved = memory.decideMemory(scope, proposal.proposalId, {
      decision: "approve",
      memoryScope: "project_only",
      projectId: "10420",
    });
    expect(approved).not.toBeNull();
    expect(
      memory.queryLongTermMemory(scope, { agentId: "agent-pm", projectId: "10420" }).map((e) => e.memoryId)
    ).toContain(approved!.memoryId);

    memory.deleteMemory(scope, approved!.memoryId);
    expect(
      memory.queryLongTermMemory(scope, { agentId: "agent-pm", projectId: "10420" })
    ).toHaveLength(0);

    // Knowledge withdrawal (revokeSourceAccess purges pinned chunks and blocks retrieval)
    const knowledge = new KnowledgeIndex({ now: () => BASE_ISO });
    const src = knowledge.connectSource(scope, {
      sourceId: "doc-rollback-1",
      title: "Release Rollback Checklist.md",
      sourceType: "markdown",
      referenceMode: "Pinned",
      revision: "rev-1",
      sections: [
        {
          locator: { section: "Rollback" },
          text: "Always verify webhook idempotency before cutover.",
        },
      ],
    });

    const beforeRevoke = await knowledge.retrieve(scope, {
      keywords: ["idempotency"],
      hasSourceAccess: () => true,
    });
    expect(beforeRevoke.chunks.length).toBeGreaterThan(0);

    knowledge.revokeSourceAccess(scope, src.sourceId);
    const afterRevoke = await knowledge.retrieve(scope, {
      keywords: ["idempotency"],
      hasSourceAccess: () => true,
    });
    expect(afterRevoke.chunks).toHaveLength(0);
  });
});
