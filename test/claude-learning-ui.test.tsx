import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { LongTermMemoryEntry } from "../src/domain/memory/types";
import { MemoryFinder, MemoryHistoryList } from "../ui/knowledge/MemoryFinder";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

// Synthetic memory only.
const scope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const T = Date.parse("2026-12-01T00:00:00Z");
const entry = (over: Partial<LongTermMemoryEntry>): LongTermMemoryEntry => ({ memoryId: "mem-1", scope, agentId: "agent-pm",
  memoryScope: "project_only", projectId: "42", text: "Blockers first", version: 1, status: "Active", expiresAtMs: null,
  createdAtMs: T, updatedAtMs: T, history: [{ action: "create", version: 1, atMs: T }], ...over });
const never = async (): Promise<never> => { throw Error("unused"); };

test("memory history shows each state and never the text of an inactive entry", () => {
  const html = renderToStaticMarkup(<MemoryHistoryList entries={[
    entry({}),
    entry({ memoryId: "mem-2", status: "Deleted", text: null, history: [{ action: "create", version: 1, atMs: T }, { action: "delete", version: 1, atMs: T + 86_400_000 }] }),
    entry({ memoryId: "mem-3", status: "Expired", text: null, memoryScope: "agent_common", projectId: null, expiresAtMs: T + 7 * 86_400_000 })
  ]} />);
  expect(html).toContain("<strong>Active</strong> · project 42 · v1 · Blockers first");
  expect(html).toContain("<strong>Deleted</strong> · project 42 · v1 · text removed");
  expect(html).toContain("saved 2026-12-01 → deleted 2026-12-02");
  expect(html).toContain("<strong>Expired</strong> · every project · v1 · expired 2026-12-08 · text removed");
  expect(renderToStaticMarkup(<MemoryHistoryList entries={[]} />)).toContain("No memory has been saved for this agent.");
});

test("the finder explains what a search covers and is absent for a client without it", () => {
  const client = { searchMemory: never, listMemoryHistory: never } as unknown as TrackCBridgeClient;
  const everywhere = renderToStaticMarkup(<MemoryFinder client={client} agentId="agent-pm" projectId="" />);
  expect(everywhere).toContain("Search this agent&#x27;s active memory");
  expect(everywhere).toContain("Searches memory used in every project. Enter a project ID above to include its memory.");
  expect(everywhere).toContain("Show memory history");
  expect(everywhere).toContain("Projects you can no longer open are left out.");
  expect(renderToStaticMarkup(<MemoryFinder client={client} agentId="agent-pm" projectId="42" />))
    .toContain("Searches project 42 and memory used in every project.");
  // A value that is not a project ID is never sent as one.
  expect(renderToStaticMarkup(<MemoryFinder client={client} agentId="agent-pm" projectId="42 OR 1=1" />))
    .toContain("Searches memory used in every project.");
  expect(renderToStaticMarkup(<MemoryFinder client={{} as TrackCBridgeClient} agentId="agent-pm" projectId="42" />)).toBe("");
});
