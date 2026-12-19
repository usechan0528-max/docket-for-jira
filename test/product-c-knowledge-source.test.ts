import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryScope } from "../src/domain/library/types";
import { RevisionStore, schema } from "../src/forge/storage";
import { readableDocuments, connectSource } from "../src/forge/studio-references";
import { sourceReader } from "../src/forge/studio-source-reader";
import { TrackCPersistentHost } from "../src/forge/track-c-host";

const mockRequestJira = vi.fn();
vi.mock("@forge/api", () => ({
  default: {
    asUser: () => ({ requestJira: mockRequestJira }),
  },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (values[i] ?? ""), ""),
}));

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
  });
  const host = new TrackCPersistentHost(revisions);
  const scope: LibraryScope = { scopeType: "personal", installationId: "inst-c", ownerAccountId: "usr-mina" };
  return { db, revisions, host, scope };
}

beforeEach(() => {
  mockRequestJira.mockReset();
});

describe("product-c remote knowledge retrieval, restricted comment guard, and memory boundaries", () => {
  it("excludes restricted Jira comments when reading in project/shared context", async () => {
    const { db, revisions } = setup();
    mockRequestJira.mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "501",
        body: "INTERNAL_ADMIN_ONLY: restricted comment sentinel",
        updated: "2026-12-19T12:00:00.000Z",
        visibility: { type: "role", value: "Administrators" },
      }),
    });

    const reader = sourceReader(revisions, {
      installationId: "inst-c",
      accountId: "usr-mina",
      cloudId: "cloud-c",
      moduleKey: "docket-project",
      projectId: "10420",
    });

    const result = await reader("jira_comment", "REL-101:501");
    expect(result).toBeNull();
    db.close();
  });

  it("refreshes Live remote source on revision change, marks Pinned as stale, and purges on revocation", async () => {
    const { db, host, scope } = setup();
    let rev = "rev-1";
    let text = "Rollback procedure version 1.";
    let accessible = true;

    const reader = async () => {
      if (!accessible) return null;
      return {
        title: "Release Runbook",
        revision: rev,
        sections: [{ locator: { section: "Rollback" }, text }],
      };
    };

    const liveDoc = await connectSource(
      host,
      scope,
      { sourceType: "jira_issue", reference: "REL-101", referenceMode: "Live" },
      reader
    );
    const pinnedDoc = await connectSource(
      host,
      scope,
      { sourceType: "jira_issue", reference: "REL-102", referenceMode: "Pinned" },
      reader
    );

    // Advance upstream revision
    rev = "rev-2";
    text = "Rollback procedure version 2.";
    const afterUpdate = await readableDocuments(host, scope, reader);

    const refreshedLive = afterUpdate.citable.find((d) => d.sourceId === liveDoc.sourceId);
    expect(refreshedLive?.revision).toBe("rev-2");
    expect(afterUpdate.citable.some((d) => d.sourceId === pinnedDoc.sourceId)).toBe(false);
    expect(afterUpdate.listed.find((d) => d.sourceId === pinnedDoc.sourceId)?.syncStatus).toBe("stale");

    // Revoke upstream access -> removed from both listed and citable
    accessible = false;
    const afterRevoke = await readableDocuments(host, scope, reader);
    expect(afterRevoke.listed).toHaveLength(0);
    expect(afterRevoke.citable).toHaveLength(0);

    db.close();
  });

  it("enforces memory expiration, agent_common identifier refusal, and withoutMemory opt-out", async () => {
    const { db, host, scope } = setup();

    const p1 = await host.knowledgeMemory.proposeDirectMemory(scope, {
      agentId: "agent-pm",
      text: "Prefer concise bullet summaries.",
    });
    const approved = await host.knowledgeMemory.decideMemory(scope, p1.proposalId, {
      decision: "approve",
      memoryScope: "project_only",
      projectId: "10420",
      expiresAtMs: Date.now() - 1000, // already expired
    });
    expect(approved).not.toBeNull();
    // Expired memory must not be returned
    expect(
      await host.knowledgeMemory.queryLongTermMemory(scope, { agentId: "agent-pm", projectId: "10420" })
    ).toHaveLength(0);

    // agent_common refuses issue keys / emails / identifiers
    const p2 = await host.knowledgeMemory.proposeDirectMemory(scope, {
      agentId: "agent-pm",
      text: "For REL-101 contact admin@example.com",
    });
    await expect(
      host.knowledgeMemory.decideMemory(scope, p2.proposalId, {
        decision: "approve",
        memoryScope: "agent_common",
      })
    ).rejects.toThrow();

    // Valid non-expired memory suppressed when withoutMemory=true
    const p3 = await host.knowledgeMemory.proposeDirectMemory(scope, {
      agentId: "agent-pm",
      text: "Start summaries with risks first.",
    });
    await host.knowledgeMemory.decideMemory(scope, p3.proposalId, {
      decision: "approve",
      memoryScope: "project_only",
      projectId: "10420",
    });
    expect(
      await host.knowledgeMemory.queryLongTermMemory(scope, { agentId: "agent-pm", projectId: "10420", withoutMemory: true })
    ).toHaveLength(0);
    expect(
      await host.knowledgeMemory.queryLongTermMemory(scope, { agentId: "agent-pm", projectId: "10420" })
    ).toHaveLength(1);

    db.close();
  });
});
