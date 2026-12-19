import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { KnowledgeMemoryView } from "../ui/knowledge/KnowledgeMemoryView";
import type { LongTermMemoryEntry, MemoryProposal } from "../src/domain/memory/types";

const scope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const proposal = (patch: Partial<MemoryProposal>): MemoryProposal => ({
  proposalId: "memprop-1", scope, agentId: "agent-pm", patternKey: "direct-1", suggestedText: "Lead with three bullets",
  source: "direct_instruction", recommendedScope: "project_only", status: "Pending", createdAtMs: 1, ...patch
});
const memory = (patch: Partial<LongTermMemoryEntry>): LongTermMemoryEntry => ({
  memoryId: "mem-1", scope, agentId: "agent-pm", memoryScope: "project_only", projectId: "43", text: "Lead with three bullets",
  version: 2, status: "Active", expiresAtMs: null, createdAtMs: 1, updatedAtMs: 2, ...patch
});

function render(props: Partial<React.ComponentProps<typeof KnowledgeMemoryView>>) {
  const noop = () => undefined;
  return renderToStaticMarkup(React.createElement(KnowledgeMemoryView, {
    scopeLabel: "Personal", density: "compact", sources: [], proposals: [], memories: [], projectId: "43",
    onToggleRunWithoutMemory: noop, onApproveProposal: noop, onRejectProposal: noop, onDisableMemory: noop,
    onDeleteMemory: noop, onDisconnectSource: noop, ...props
  }));
}

test("a proposal names who proposed it and agent-common approval is a separate confirmed choice", () => {
  const html = render({
    agentNames: { "default-work-coach": "Work Coach", "agent-pm": "PM agent" },
    proposals: [proposal({}), proposal({ proposalId: "memprop-2", agentId: "default-work-coach", source: "pattern_suggestion" })]
  });
  expect(html).toContain("You asked PM agent to remember this");
  expect(html).toContain("Proposed by Work Coach");
  expect(html).toContain("Save this preference for project 43 only?");
  // The project-only choice is the primary action. Agent common opens a confirmation first.
  expect(html).toMatch(/class="docket-primary"[^>]*>Approve \(Project only\)/);
  expect(html).toContain("Approve (Agent common)");
  expect(render({ projectId: "", proposals: [proposal({})] })).toMatch(/disabled=""[^>]*>Approve \(Project only\)/);
});

test("a disabled memory offers re-enable and shows its full history without its text", () => {
  const html = render({
    onEnableMemory: () => undefined,
    memories: [
      memory({ history: [{ action: "create", version: 1, atMs: 1 }, { action: "edit", version: 2, atMs: 2 }] }),
      memory({ memoryId: "mem-2", status: "Disabled", text: null,
        history: [{ action: "create", version: 1, atMs: 1 }, { action: "disable", version: 1, atMs: 3 }] })
    ]
  });
  expect(html).toContain("Approved · v1");
  expect(html).toContain("Edited · v2");
  expect(html).toContain("Disabled · v1");
  expect(html).toContain("Disabled memory");
  expect(html.match(/>Re-enable</g)).toHaveLength(1);
  expect(render({ memories: [memory({ status: "Disabled", text: null })] })).not.toContain("Re-enable");
});

test("a pinned source that changed explains why it is not quoted", () => {
  const source = { sourceId: "doc-ref:x:PAY-1:7", scope, sourceType: "jira_comment" as const, title: "PAY-1:7", referenceMode: "Pinned" as const,
    revision: "c1", syncStatus: "stale" as const, chunkCount: 1, connectedAt: "2026-12-19T00:00:00Z", updatedAt: "2026-12-19T00:00:00Z" };
  const html = render({ sources: [source as never] });
  expect(html).toContain("jira_comment · Pinned · stale");
  expect(html).toContain("It is not quoted until you disconnect it");
  expect(render({ sources: [{ ...source, syncStatus: "synced" } as never] })).not.toContain("It is not quoted");
});
