import type { LibraryScope } from "../library/types.js";

export type LongTermMemoryScope = "project_only" | "agent_common";

export type MemoryStatus = "Active" | "Disabled" | "Expired" | "Deleted";

export interface MemoryProposal {
  readonly proposalId: string;
  readonly scope: LibraryScope;
  readonly agentId: string;
  readonly patternKey: string;
  readonly suggestedText: string;
  readonly source: "direct_instruction" | "pattern_suggestion";
  readonly recommendedScope: LongTermMemoryScope;
  readonly status: "Pending" | "Approved" | "Rejected";
  readonly createdAtMs: number;
}

export interface MemoryHistoryEntry {
  readonly action: "create" | "edit" | "disable" | "enable" | "delete";
  readonly version: number;
  readonly atMs: number;
}

export interface MemoryAgent {
  readonly agentId: string;
  readonly name: string;
}

export interface LongTermMemoryEntry {
  readonly memoryId: string;
  readonly history?: readonly MemoryHistoryEntry[];
  readonly scope: LibraryScope;
  readonly agentId: string;
  readonly memoryScope: LongTermMemoryScope;
  readonly projectId: string | null;
  readonly text: string | null;
  readonly version: number;
  readonly status: MemoryStatus;
  readonly expiresAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface ConversationMemoryItem {
  readonly messageId: string;
  readonly summary: string;
  readonly recordedAtMs: number;
}

export class MemoryDomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "MemoryDomainError";
    this.code = code;
  }
}
