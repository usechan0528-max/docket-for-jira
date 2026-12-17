import type { LibraryScope } from "../library/types.js";
import { scopeKey } from "../library/validation.js";
import {
  MemoryDomainError,
  type ConversationMemoryItem,
  type LongTermMemoryEntry,
  type LongTermMemoryScope,
  type MemoryProposal
} from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * DAY_MS;

const FORBIDDEN_COMMON_MEMORY_PATTERNS: readonly RegExp[] = [
  /\b[A-Z]{2,10}-\d+\b/, // Jira issue keys like PAY-142
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, // Email addresses
  /\bacc-[a-z0-9_-]+\b/i, // Account IDs
  /\bproj-[a-z0-9_-]+\b/i, // Project IDs
  /@[A-Za-z0-9_.-]+/ // Mentions
];

function containsProjectOrPersonalIdentifier(text: string): boolean {
  return FORBIDDEN_COMMON_MEMORY_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 3-tier Memory Manager (P11):
 * - Working Memory: ephemeral per-run checkpoints
 * - Conversation Memory: room/thread scoped
 * - Long-term Memory: explicit user approval required, 30d/3-repeat/1-per-day/30d-cooldown gating,
 *   strict identifier stripping for agent_common, zero personal<->shared auto-transfer,
 *   and permanent purge on deletion.
 */
export class MemoryManager {
  private readonly working = new Map<string, Record<string, unknown>>();
  private readonly conversation = new Map<string, ConversationMemoryItem[]>();
  private readonly proposals = new Map<string, MemoryProposal>();
  private readonly longTerm = new Map<string, LongTermMemoryEntry>();
  private readonly patternHistory = new Map<string, number[]>(); // `${scopeKey}:${agentId}:${patternKey}` -> timestamps
  private readonly lastProposalDayByScope = new Map<string, string>(); // `${scopeKey}:${agentId}` -> YYYY-MM-DD
  private readonly rejectionCooldownUntil = new Map<string, number>(); // `${scopeKey}:${agentId}:${patternKey}` -> ms
  private readonly clockMs: () => number;
  private seq = 0;

  constructor(options?: { nowMs?: () => number }) {
    this.clockMs = options?.nowMs ?? (() => Date.now());
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private utcDayKey(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
  }

  // --- Tier 1: Working Memory ---
  setWorkingMemory(runId: string, state: Record<string, unknown>): void {
    this.working.set(runId, { ...state });
  }

  getWorkingMemory(runId: string): Readonly<Record<string, unknown>> | undefined {
    return this.working.get(runId);
  }

  clearWorkingMemory(runId: string): void {
    this.working.delete(runId);
  }

  // --- Tier 2: Conversation Memory ---
  appendConversationMemory(
    roomId: string,
    item: { readonly messageId: string; readonly summary: string }
  ): void {
    const list = this.conversation.get(roomId) ?? [];
    list.push({ ...item, recordedAtMs: this.clockMs() });
    this.conversation.set(roomId, list);
  }

  getConversationMemory(roomId: string): readonly ConversationMemoryItem[] {
    return this.conversation.get(roomId) ?? [];
  }

  // --- Tier 3: Long-term Memory Proposals & Approval ---
  proposeDirectMemory(
    scope: LibraryScope,
    input: { readonly agentId: string; readonly text: string; readonly patternKey?: string }
  ): MemoryProposal {
    const proposal: MemoryProposal = {
      proposalId: this.nextId("memprop"),
      scope,
      agentId: input.agentId,
      patternKey: input.patternKey ?? `direct-${this.seq}`,
      suggestedText: input.text.trim(),
      source: "direct_instruction",
      recommendedScope: "project_only",
      status: "Pending",
      createdAtMs: this.clockMs()
    };
    this.proposals.set(proposal.proposalId, proposal);
    return proposal;
  }

  /**
   * Records a repeated preference/correction observation.
   * Creates a suggestion ONLY when:
   * - >=3 occurrences within 30 days
   * - Not in 30-day rejection cooldown for this pattern
   * - Max 1 AI suggestion per UTC day per (scope, agent)
   */
  recordPatternObservation(
    scope: LibraryScope,
    input: { readonly agentId: string; readonly patternKey: string; readonly suggestedText: string }
  ): MemoryProposal | null {
    const now = this.clockMs();
    const sKey = scopeKey(scope);
    const patId = `${sKey}:${input.agentId}:${input.patternKey}`;
    const agentDayKey = `${sKey}:${input.agentId}`;

    const cooldownUntil = this.rejectionCooldownUntil.get(patId);
    if (cooldownUntil !== undefined && now < cooldownUntil) {
      return null;
    }

    const timestamps = (this.patternHistory.get(patId) ?? []).filter(
      (ts) => ts >= now - THIRTY_DAYS_MS && ts <= now
    );
    timestamps.push(now);
    this.patternHistory.set(patId, timestamps);

    if (timestamps.length < 3) {
      return null;
    }

    const today = this.utcDayKey(now);
    if (this.lastProposalDayByScope.get(agentDayKey) === today) {
      return null;
    }

    this.lastProposalDayByScope.set(agentDayKey, today);
    const proposal: MemoryProposal = {
      proposalId: this.nextId("memprop"),
      scope,
      agentId: input.agentId,
      patternKey: input.patternKey,
      suggestedText: input.suggestedText.trim(),
      source: "pattern_suggestion",
      recommendedScope: "project_only",
      status: "Pending",
      createdAtMs: now
    };
    this.proposals.set(proposal.proposalId, proposal);
    return proposal;
  }

  listPendingProposals(scope: LibraryScope): readonly MemoryProposal[] {
    const target = scopeKey(scope);
    return [...this.proposals.values()].filter(
      (p) => scopeKey(p.scope) === target && p.status === "Pending"
    );
  }

  decideMemory(
    scope: LibraryScope,
    proposalId: string,
    decision:
      | { readonly decision: "reject" }
      | {
          readonly decision: "approve";
          readonly memoryScope: LongTermMemoryScope;
          readonly projectId?: string;
          readonly editedText?: string;
          readonly expiresAtMs?: number | null;
        }
  ): LongTermMemoryEntry | null {
    const proposal = this.proposals.get(proposalId);
    if (!proposal || scopeKey(proposal.scope) !== scopeKey(scope)) {
      throw new MemoryDomainError("NOT_AVAILABLE", "Memory proposal not found.");
    }
    if (proposal.status !== "Pending") {
      throw new MemoryDomainError("INVALID_INPUT", "Memory proposal has already been decided.");
    }

    const now = this.clockMs();
    if (decision.decision === "reject") {
      this.proposals.set(proposalId, { ...proposal, status: "Rejected" });
      const patId = `${scopeKey(scope)}:${proposal.agentId}:${proposal.patternKey}`;
      this.rejectionCooldownUntil.set(patId, now + THIRTY_DAYS_MS);
      this.patternHistory.delete(patId);
      return null;
    }

    const text = (decision.editedText ?? proposal.suggestedText).trim();
    if (!text) {
      throw new MemoryDomainError("INVALID_INPUT", "Memory text cannot be empty.");
    }

    if (decision.memoryScope === "project_only" && !decision.projectId) {
      throw new MemoryDomainError(
        "PROJECT_SCOPE_REQUIRED",
        "Project-scoped memory requires an explicit projectId."
      );
    }

    if (decision.memoryScope === "agent_common" && containsProjectOrPersonalIdentifier(text)) {
      throw new MemoryDomainError(
        "COMMON_MEMORY_IDENTIFIER_FORBIDDEN",
        "Agent-common memory cannot contain project IDs, issue keys, emails, or person mentions."
      );
    }

    this.proposals.set(proposalId, { ...proposal, status: "Approved" });
    const entry: LongTermMemoryEntry = {
      memoryId: this.nextId("mem"),
      scope,
      agentId: proposal.agentId,
      memoryScope: decision.memoryScope,
      projectId: decision.memoryScope === "project_only" ? (decision.projectId ?? null) : null,
      text,
      version: 1,
      status: "Active",
      expiresAtMs: decision.expiresAtMs ?? null,
      createdAtMs: now,
      updatedAtMs: now
    };
    this.longTerm.set(entry.memoryId, entry);
    return entry;
  }

  queryLongTermMemory(
    scope: LibraryScope,
    filter: { readonly agentId: string; readonly projectId?: string; readonly withoutMemory?: boolean }
  ): readonly LongTermMemoryEntry[] {
    if (filter.withoutMemory) {
      return [];
    }
    const now = this.clockMs();
    const target = scopeKey(scope);
    const results: LongTermMemoryEntry[] = [];

    for (const [id, entry] of this.longTerm.entries()) {
      if (scopeKey(entry.scope) !== target || entry.agentId !== filter.agentId) {
        continue;
      }
      if (entry.status !== "Active") {
        continue;
      }
      if (entry.expiresAtMs !== null && now >= entry.expiresAtMs) {
        // Expire and evict from active retrieval
        this.longTerm.set(id, { ...entry, status: "Expired", updatedAtMs: now });
        continue;
      }
      if (entry.memoryScope === "project_only" && entry.projectId !== filter.projectId) {
        continue;
      }
      results.push(entry);
    }
    return results;
  }

  disableMemory(scope: LibraryScope, memoryId: string): LongTermMemoryEntry {
    const entry = this.longTerm.get(memoryId);
    if (!entry || scopeKey(entry.scope) !== scopeKey(scope)) {
      throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
    }
    const disabled: LongTermMemoryEntry = {
      ...entry,
      status: "Disabled",
      updatedAtMs: this.clockMs()
    };
    this.longTerm.set(memoryId, disabled);
    return disabled;
  }

  deleteMemory(scope: LibraryScope, memoryId: string): void {
    const entry = this.longTerm.get(memoryId);
    if (!entry || scopeKey(entry.scope) !== scopeKey(scope)) {
      throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
    }
    // Permanently purge body so history cannot resurrect deleted content
    this.longTerm.set(memoryId, {
      ...entry,
      text: null,
      status: "Deleted",
      updatedAtMs: this.clockMs()
    });
  }

  getMemoryAuditRecord(scope: LibraryScope, memoryId: string): LongTermMemoryEntry {
    const entry = this.longTerm.get(memoryId);
    if (!entry || scopeKey(entry.scope) !== scopeKey(scope)) {
      throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
    }
    return entry;
  }

  /**
   * Explicitly forbids transferring memories across personal <-> shared boundaries.
   */
  transferMemory(
    sourceScope: LibraryScope,
    targetScope: LibraryScope,
    memoryId: string
  ): LongTermMemoryEntry {
    if (sourceScope.scopeType !== targetScope.scopeType) {
      throw new MemoryDomainError(
        "CROSS_BOUNDARY_MEMORY_FORBIDDEN",
        "Transferring memory between personal teams and shared project teams is forbidden."
      );
    }
    if (scopeKey(sourceScope) !== scopeKey(targetScope)) {
      throw new MemoryDomainError(
        "CROSS_BOUNDARY_MEMORY_FORBIDDEN",
        "Memory cannot be transferred across distinct ownership scopes."
      );
    }
    const existing = this.longTerm.get(memoryId);
    if (!existing || existing.status !== "Active") {
      throw new MemoryDomainError("NOT_AVAILABLE", "Active memory not found.");
    }
    return existing;
  }
}
