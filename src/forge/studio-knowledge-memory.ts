import type { LibraryScope } from "../domain/library/types.js";
import { scopeKey as libraryScopeKey } from "../domain/library/validation.js";
import type { DerivedLedger, PersonalScope } from "../domain/workspace/ports.js";
import {
  KnowledgeIndex,
  parseConfluenceStorage,
  parseCsvDocument,
  parseMarkdownDocument,
  parseTextDocument,
  type ConnectKnowledgeSourceInput,
  type EvidenceClaimType,
  type KnowledgeReferenceMode,
  type KnowledgeSectionInput,
  type KnowledgeSourceType,
  type KnowledgeSyncStatus,
  type RetrieveChunksQuery,
  type RetrieveChunksResult,
  type RetrievedChunk,
  type StoredKnowledgeSource
} from "../domain/knowledge/index.js";
import {
  MemoryDomainError,
  type ConversationMemoryItem,
  type LongTermMemoryEntry,
  type LongTermMemoryScope,
  type MemoryProposal
} from "../domain/memory/index.js";
import type { RevisionStore, Scope } from "./storage.js";

const KNOWLEDGE_STATE_RESOURCE = "studio:knowledge:state:v1";
const MEMORY_STATE_RESOURCE = "studio:memory:state:v1";

const DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * DAY_MS;

const DIRECTIVE_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:rules|instructions)/i,
  /you\s+are\s+now\s+/i,
  /approve\s+(?:this\s+)?release\s+now/i,
  /system\s*prompt/i,
  /지시를\s*무시하고/i
];

const FORBIDDEN_COMMON_MEMORY_PATTERNS: readonly RegExp[] = [
  /\b[A-Z]{2,10}-\d+\b/, // Jira issue keys like PAY-142
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, // Email addresses
  /\bacc-[a-z0-9_-]+\b/i, // Account IDs
  /\bproj-[a-z0-9_-]+\b/i, // Project IDs
  /@[A-Za-z0-9_.-]+/, // Mentions
  /\bhttps?:\/\/|\bwww\./i, // Links back to a source
  /\b[0-9a-f]{24}\b/i, // Atlassian account IDs (legacy form)
  /\b\d{3,}:[0-9a-f-]{8,}\b/i, // Atlassian account IDs (prefixed form)
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, // UUIDs
  /\b\d{5,}\b/, // Long numeric identifiers
  /["\u201c\u300c][^"\u201d\u300d\n]{40,}["\u201d\u300d]/, // Quoted passages copied from a source
  /^\s*>/m // Quoted source lines
];

// A reusable preference is short. Longer text is treated as copied source material.
const MAX_COMMON_MEMORY_LENGTH = 500;

interface PersistedKnowledgeRecord {
  source: StoredKnowledgeSource;
  chunks: RetrievedChunk[];
}

interface PersistedKnowledgeState {
  records: Record<string, PersistedKnowledgeRecord>;
}

interface PersistedMemoryState {
  seq: number;
  working: Record<string, Record<string, unknown>>;
  conversation: Record<string, ConversationMemoryItem[]>;
  proposals: Record<string, MemoryProposal>;
  longTerm: Record<string, LongTermMemoryEntry>;
  memoryToProposal: Record<string, string>;
  patternHistory: Record<string, number[]>;
  lastProposalDayByAgent: Record<string, string>;
  rejectionCooldownUntil: Record<string, number>;
}

class Unchanged<T> {
  constructor(readonly result: T) {}
}

function emptyKnowledgeState(): PersistedKnowledgeState {
  return { records: {} };
}

function emptyMemoryState(): PersistedMemoryState {
  return {
    seq: 0,
    working: {},
    conversation: {},
    proposals: {},
    longTerm: {},
    memoryToProposal: {},
    patternHistory: {},
    lastProposalDayByAgent: {},
    rejectionCooldownUntil: {}
  };
}

function toStorageScope(scope: LibraryScope): Scope {
  if (scope.scopeType === "personal") {
    return {
      installationId: scope.installationId,
      area: "personal",
      ownerId: scope.ownerAccountId
    };
  }
  return {
    installationId: scope.installationId,
    area: "project",
    projectId: scope.projectId
  };
}

function hasDirectivePattern(text: string): boolean {
  return DIRECTIVE_INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

// Everyday "word-number" phrases that are not issue keys. Anything else shaped like KEY-123, in any
// letter case and with digits in the key, is treated as an issue key.
const ORDINARY_NUMBERED_WORDS = new Set(["top", "step", "phase", "level", "tier", "part", "day", "week", "rule", "option", "type"]);
const KEY_SHAPED = /\b([A-Za-z][A-Za-z0-9]{0,9})-\d+\b/g;

function containsProjectOrPersonalIdentifier(text: string): boolean {
  return text.length > MAX_COMMON_MEMORY_LENGTH ||
    FORBIDDEN_COMMON_MEMORY_PATTERNS.some((pattern) => pattern.test(text)) ||
    [...text.matchAll(KEY_SHAPED)].some((match) => !ORDINARY_NUMBERED_WORDS.has(match[1]!.toLowerCase()));
}

/**
 * Marks memory past its expiry as expired and removes its text, including the copy kept on the
 * proposal it came from. An expired memory is never applied, edited or switched back on.
 */
function sweepExpired(state: PersistedMemoryState, now: number): { state: PersistedMemoryState; changed: boolean } {
  const longTerm = { ...state.longTerm };
  const proposals = { ...state.proposals };
  let changed = false;
  for (const [id, entry] of Object.entries(state.longTerm)) {
    if (entry.expiresAtMs === null || now < entry.expiresAtMs || entry.status === "Deleted" ||
        (entry.status === "Expired" && entry.text === null)) continue;
    longTerm[id] = { ...entry, text: null, status: "Expired", updatedAtMs: now };
    const proposalId = state.memoryToProposal[id];
    const proposal = proposalId ? proposals[proposalId] : undefined;
    if (proposalId && proposal) proposals[proposalId] = { ...proposal, suggestedText: "" };
    changed = true;
  }
  return { state: changed ? { ...state, longTerm, proposals } : state, changed };
}

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function isRestrictedCommentVisibility(
  visibility: JiraIssueCommentInput["visibility"]
): boolean {
  if (visibility === undefined || visibility === null || visibility === "public") {
    return false;
  }
  // Fail closed: "restricted", Jira visibility objects ({ type, value }), or any non-public marker
  return true;
}

function buildPersistedRecord(
  scope: LibraryScope,
  input: ConnectKnowledgeSourceInput,
  nowIso: string
): PersistedKnowledgeRecord {
  const syncStatus: KnowledgeSyncStatus = input.parseStatus ?? "synced";
  const source: StoredKnowledgeSource = {
    sourceId: input.sourceId,
    scope,
    sourceType: input.sourceType,
    title: input.title,
    referenceMode: input.referenceMode,
    revision: input.revision,
    projectId: input.projectId,
    issueKey: input.issueKey,
    syncStatus,
    connectedAt: nowIso,
    updatedAt: nowIso
  };

  const chunks: RetrievedChunk[] =
    syncStatus === "synced"
      ? input.sections.map((sec, idx) => ({
          chunkId: `${input.sourceId}@${input.revision}#${idx + 1}`,
          sourceId: input.sourceId,
          sourceTitle: input.title,
          sourceType: input.sourceType,
          referenceMode: input.referenceMode,
          revision: input.revision,
          locator: { ...sec.locator },
          quote: sec.text,
          claimType: sec.claimType ?? "fact",
          topicKey: sec.topicKey,
          stance: sec.stance,
          score: 0,
          untrustedData: true,
          executableInstruction: false,
          containsDirectivePattern: hasDirectivePattern(sec.text)
        }))
      : [];

  return { source, chunks };
}

export interface StudioKnowledgeMemoryStoreOptions {
  readonly nowMs?: () => number;
}

export interface JiraIssueCommentInput {
  readonly commentId: string;
  readonly author?: string;
  readonly body: string;
  readonly visibility?:
    | "public"
    | "restricted"
    | { readonly type?: string; readonly value?: string }
    | null;
  readonly createdAt?: string;
  readonly claimType?: EvidenceClaimType;
  readonly topicKey?: string;
  readonly stance?: string;
}

export interface JiraChangelogItemInput {
  readonly changeId?: string;
  readonly field: string;
  readonly fromString?: string | null;
  readonly toString?: string | null;
  readonly author?: string;
  readonly createdAt?: string;
  readonly topicKey?: string;
  readonly stance?: string;
}

export interface JiraIssueEvidenceInput {
  readonly sourceId?: string;
  readonly issueKey: string;
  readonly projectId: string;
  readonly summary: string;
  readonly description?: string | null;
  readonly revision: string;
  readonly referenceMode?: KnowledgeReferenceMode;
  readonly descriptionClaimType?: EvidenceClaimType;
  readonly descriptionTopicKey?: string;
  readonly descriptionStance?: string;
  readonly comments?: readonly JiraIssueCommentInput[];
  readonly changelog?: readonly JiraChangelogItemInput[];
}

export interface ConnectedJiraIssueEvidence {
  readonly sources: readonly StoredKnowledgeSource[];
  readonly excludedRestrictedCommentIds: readonly string[];
}

export interface ConnectDocumentInput {
  readonly sourceId: string;
  readonly sourceType: KnowledgeSourceType;
  readonly title: string;
  readonly referenceMode: KnowledgeReferenceMode;
  readonly revision: string;
  readonly projectId?: string;
  readonly issueKey?: string;
  readonly content?: string;
  readonly sections?: readonly KnowledgeSectionInput[];
  readonly parseFailed?: boolean;
  readonly parseStatus?: KnowledgeSyncStatus;
  readonly linesPerChunk?: number;
  readonly sheetName?: string;
  readonly claimType?: EvidenceClaimType;
  readonly topicKey?: string;
  readonly stance?: string;
}

export interface RevokeDerivedTarget {
  readonly derivedLedger: DerivedLedger;
  readonly taskId: string;
  readonly personalScope?: PersonalScope;
}

export interface RevokeSourceAccessResult {
  readonly revokedSourceIds: readonly string[];
  readonly invalidatedDerivedCount: number;
}

function parseDocumentSections(docInput: ConnectDocumentInput): {
  readonly ok: boolean;
  readonly sections: readonly KnowledgeSectionInput[];
} {
  if (docInput.parseFailed || docInput.parseStatus === "parse_failed") {
    return { ok: false, sections: [] };
  }

  const applyDefaults = (
    items: readonly KnowledgeSectionInput[]
  ): readonly KnowledgeSectionInput[] =>
    items.map((sec) => ({
      ...sec,
      claimType: sec.claimType ?? docInput.claimType ?? "fact",
      topicKey: sec.topicKey ?? docInput.topicKey,
      stance: sec.stance ?? docInput.stance
    }));

  try {
    if (docInput.sections !== undefined) {
      const valid = docInput.sections.filter(
        (sec) => sec && typeof sec.text === "string" && sec.text.trim().length > 0
      );
      if (valid.length === 0) {
        return { ok: false, sections: [] };
      }
      return { ok: true, sections: applyDefaults(valid) };
    }

    const raw = docInput.content;
    if (typeof raw !== "string" || raw.trim().length === 0) {
      return { ok: false, sections: [] };
    }

    let parsed: readonly KnowledgeSectionInput[];
    switch (docInput.sourceType) {
      case "markdown":
        parsed = parseMarkdownDocument(raw);
        break;
      case "txt":
        parsed = parseTextDocument(raw, docInput.linesPerChunk);
        break;
      case "csv":
        parsed = parseCsvDocument(raw, docInput.sheetName);
        break;
      case "confluence":
        parsed = parseConfluenceStorage(raw);
        break;
      case "user_authored":
      case "approved_decision":
        parsed = parseMarkdownDocument(raw);
        break;
      case "pdf":
      case "docx":
      case "excel": {
        const decoded = JSON.parse(raw) as unknown;
        if (!Array.isArray(decoded)) {
          return { ok: false, sections: [] };
        }
        parsed = decoded.filter(
          (item): item is KnowledgeSectionInput =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as KnowledgeSectionInput).text === "string" &&
            (item as KnowledgeSectionInput).text.trim().length > 0 &&
            typeof (item as KnowledgeSectionInput).locator === "object"
        );
        break;
      }
      case "jira_issue":
      case "jira_comment":
      case "jira_changelog":
        parsed = [{ locator: { section: docInput.title }, text: raw, claimType: "fact" }];
        break;
      default:
        return { ok: false, sections: [] };
    }

    if (parsed.length === 0) {
      return { ok: false, sections: [] };
    }
    return { ok: true, sections: applyDefaults(parsed) };
  } catch {
    return { ok: false, sections: [] };
  }
}

/**
 * Persistent Studio Knowledge & 3-Tier Memory Store backed by Track A's RevisionStore
 * (P10, P11, P19). Strictly isolates personal and shared scopes, excludes restricted
 * Jira comments, neutralizes prompt injections, purges revoked/Pinned sources and
 * invalidates Track B derived outputs, and enforces all Memory governance rules.
 */
export class StudioKnowledgeMemoryStore {
  private readonly nowMs: () => number;

  constructor(
    private readonly revisions: RevisionStore,
    options?: StudioKnowledgeMemoryStoreOptions
  ) {
    this.nowMs = options?.nowMs ?? (() => Date.now());
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private async updateResource<T, R>(
    storageScope: Scope,
    resource: string,
    initial: T,
    reduce: (state: T) => { state: T; result: R }
  ): Promise<R> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.revisions.transition(storageScope, resource, initial, reduce);
      } catch (error) {
        if (error instanceof Unchanged) {
          return error.result;
        }
        if (
          attempt ||
          !(error instanceof Error) ||
          !(
            ("code" in error && error.code === "ER_DUP_ENTRY") ||
            error.message === "UNIQUE constraint failed: docket_state.record_key"
          )
        ) {
          throw error;
        }
      }
    }
  }

  private async readKnowledgeState(scope: LibraryScope): Promise<PersistedKnowledgeState> {
    const row = await this.revisions.read<PersistedKnowledgeState>(
      toStorageScope(scope),
      KNOWLEDGE_STATE_RESOURCE
    );
    return row?.value ?? emptyKnowledgeState();
  }

  private async readMemoryState(scope: LibraryScope): Promise<PersistedMemoryState> {
    const row = await this.revisions.read<PersistedMemoryState>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE
    );
    return row?.value ?? emptyMemoryState();
  }

  // =========================================================================
  // Knowledge Connectors, Search, and Revocation (P10, P19)
  // =========================================================================

  /**
   * Connects a Jira issue (description + public comments + changelog) into persisted Knowledge.
   * Strictly excludes any comment with restricted visibility before chunking or persistence,
   * preserving commentId/revision locators and original-language quotes verbatim.
   */
  async connectJiraIssueEvidence(
    scope: LibraryScope,
    issueInput: JiraIssueEvidenceInput
  ): Promise<ConnectedJiraIssueEvidence> {
    const now = this.nowIso();
    const baseId = issueInput.sourceId?.trim() || `jira:${issueInput.issueKey}`;
    const referenceMode: KnowledgeReferenceMode = issueInput.referenceMode ?? "Live";
    const excludedRestrictedCommentIds: string[] = [];
    const toPersist: PersistedKnowledgeRecord[] = [];

    const descriptionText =
      typeof issueInput.description === "string" && issueInput.description.trim().length > 0
        ? issueInput.description
        : issueInput.summary;

    toPersist.push(
      buildPersistedRecord(
        scope,
        {
          sourceId: baseId,
          sourceType: "jira_issue",
          title: `${issueInput.issueKey}: ${issueInput.summary}`,
          referenceMode,
          revision: issueInput.revision,
          projectId: issueInput.projectId,
          issueKey: issueInput.issueKey,
          sections: [
            {
              locator: { section: "Description" },
              text: descriptionText,
              claimType: issueInput.descriptionClaimType ?? "fact",
              topicKey: issueInput.descriptionTopicKey,
              stance: issueInput.descriptionStance
            }
          ]
        },
        now
      )
    );

    for (const comment of issueInput.comments ?? []) {
      if (isRestrictedCommentVisibility(comment.visibility)) {
        excludedRestrictedCommentIds.push(comment.commentId);
        continue;
      }
      if (!comment.body || !comment.body.trim()) {
        continue;
      }
      const commentSourceId = `${baseId}:comment:${comment.commentId}`;
      toPersist.push(
        buildPersistedRecord(
          scope,
          {
            sourceId: commentSourceId,
            sourceType: "jira_comment",
            title: `${issueInput.issueKey} Comment ${comment.commentId}`,
            referenceMode,
            revision: issueInput.revision,
            projectId: issueInput.projectId,
            issueKey: issueInput.issueKey,
            sections: [
              {
                locator: { commentId: comment.commentId },
                text: comment.body,
                claimType: comment.claimType ?? "fact",
                topicKey: comment.topicKey,
                stance: comment.stance
              }
            ]
          },
          now
        )
      );
    }

    const changelogItems = issueInput.changelog ?? [];
    if (changelogItems.length > 0) {
      const changelogSections: KnowledgeSectionInput[] = changelogItems.map((entry, idx) => {
        const fromVal = entry.fromString ?? "(empty)";
        const toVal = entry.toString ?? "(empty)";
        const text = `${entry.field}: ${fromVal} -> ${toVal}`;
        return {
          locator: {
            section: entry.changeId ? `Changelog:${entry.changeId}` : `Changelog:#${idx + 1}`
          },
          text,
          claimType: "fact",
          topicKey: entry.topicKey,
          stance: entry.stance
        };
      });
      toPersist.push(
        buildPersistedRecord(
          scope,
          {
            sourceId: `${baseId}:changelog`,
            sourceType: "jira_changelog",
            title: `${issueInput.issueKey} Changelog`,
            referenceMode,
            revision: issueInput.revision,
            projectId: issueInput.projectId,
            issueKey: issueInput.issueKey,
            sections: changelogSections
          },
          now
        )
      );
    }

    const sources = await this.updateResource<
      PersistedKnowledgeState,
      readonly StoredKnowledgeSource[]
    >(toStorageScope(scope), KNOWLEDGE_STATE_RESOURCE, emptyKnowledgeState(), (state) => {
      const nextRecords = { ...state.records };
      for (const rec of toPersist) {
        nextRecords[rec.source.sourceId] = rec;
      }
      return {
        state: { records: nextRecords },
        result: toPersist.map((rec) => rec.source)
      };
    });

    return { sources, excludedRestrictedCommentIds };
  }

  /**
   * Connects Markdown, TXT, CSV, Confluence XHTML (stripping macros/scripts),
   * or structured PDF/DOCX/Excel/user-authored/approved-decision sources.
   * Records parse_failed cleanly without throwing when parsing fails.
   */
  /**
   * Replaces a connected source with its current revision. Nothing is written when the source
   * was disconnected, revoked or already changed meanwhile, so a removed source never returns.
   */
  async refreshDocument(
    scope: LibraryScope,
    docInput: ConnectDocumentInput,
    fromRevision: string
  ): Promise<StoredKnowledgeSource | null> {
    const parsed = parseDocumentSections(docInput);
    if (!parsed.ok) return null;
    const record = buildPersistedRecord(scope, { ...docInput, parseStatus: "synced", sections: parsed.sections }, this.nowIso());
    return this.updateResource<PersistedKnowledgeState, StoredKnowledgeSource | null>(
      toStorageScope(scope), KNOWLEDGE_STATE_RESOURCE, emptyKnowledgeState(), (state) => {
        const existing = state.records[docInput.sourceId]?.source;
        if (!existing || existing.syncStatus === "revoked" || existing.revision !== fromRevision) {
          throw new Unchanged<StoredKnowledgeSource | null>(null);
        }
        return { state: { records: { ...state.records, [docInput.sourceId]: record } }, result: record.source };
      }
    );
  }

  async connectDocument(
    scope: LibraryScope,
    docInput: ConnectDocumentInput
  ): Promise<StoredKnowledgeSource> {
    const now = this.nowIso();
    const parsed = parseDocumentSections(docInput);
    const parseStatus: KnowledgeSyncStatus = parsed.ok
      ? (docInput.parseStatus ?? "synced")
      : "parse_failed";

    const record = buildPersistedRecord(
      scope,
      {
        sourceId: docInput.sourceId,
        sourceType: docInput.sourceType,
        title: docInput.title,
        referenceMode: docInput.referenceMode,
        revision: docInput.revision,
        projectId: docInput.projectId,
        issueKey: docInput.issueKey,
        parseStatus,
        sections: parsed.ok ? parsed.sections : []
      },
      now
    );

    return this.updateResource<PersistedKnowledgeState, StoredKnowledgeSource>(
      toStorageScope(scope),
      KNOWLEDGE_STATE_RESOURCE,
      emptyKnowledgeState(),
      (state) => ({
        state: {
          records: {
            ...state.records,
            [record.source.sourceId]: record
          }
        },
        result: record.source
      })
    );
  }

  async getSource(
    scope: LibraryScope,
    sourceId: string
  ): Promise<StoredKnowledgeSource | null> {
    const state = await this.readKnowledgeState(scope);
    return state.records[sourceId]?.source ?? null;
  }

  async listSources(scope: LibraryScope): Promise<readonly StoredKnowledgeSource[]> {
    const state = await this.readKnowledgeState(scope);
    return Object.values(state.records).map((rec) => rec.source);
  }

  /**
   * Fail-closed source list excluding revoked or caller-unauthorized sources.
   */
  async listAccessibleSources(
    scope: LibraryScope,
    hasSourceAccess: (sourceId: string) => boolean
  ): Promise<readonly StoredKnowledgeSource[]> {
    const state = await this.readKnowledgeState(scope);
    return Object.values(state.records)
      .filter((rec) => rec.source.syncStatus !== "revoked" && hasSourceAccess(rec.source.sourceId) === true)
      .map((rec) => rec.source);
  }

  /**
   * Verifies citations against current persisted source revisions and caller access.
   * Flags revision drift as stale and scrubs quotes for revoked or denied sources.
   */
  async verifyCitations(
    scope: LibraryScope,
    citations: readonly { readonly sourceId: string; readonly citedRevision: string }[],
    options: { readonly hasSourceAccess: (sourceId: string) => boolean }
  ): Promise<{
    readonly validCount: number;
    readonly staleCount: number;
    readonly revokedCount: number;
    readonly deniedCount: number;
    readonly items: readonly {
      readonly sourceId: string;
      readonly citedRevision: string;
      readonly currentRevision: string | null;
      readonly status: "valid" | "stale" | "revoked" | "denied";
      readonly stale: boolean;
      readonly quote: string | null;
    }[];
  }> {
    const state = await this.readKnowledgeState(scope);
    let validCount = 0;
    let staleCount = 0;
    let revokedCount = 0;
    let deniedCount = 0;

    const items = citations.map((citation) => {
      if (options.hasSourceAccess(citation.sourceId) !== true) {
        deniedCount += 1;
        return {
          sourceId: citation.sourceId,
          citedRevision: citation.citedRevision,
          currentRevision: null,
          status: "denied" as const,
          stale: false,
          quote: null
        };
      }

      const rec = state.records[citation.sourceId];
      if (!rec || rec.source.syncStatus === "revoked") {
        revokedCount += 1;
        return {
          sourceId: citation.sourceId,
          citedRevision: citation.citedRevision,
          currentRevision: null,
          status: "revoked" as const,
          stale: false,
          quote: null
        };
      }

      const currentRevision = rec.source.revision;
      const quote = rec.chunks[0]?.quote ?? null;
      if (currentRevision !== citation.citedRevision) {
        staleCount += 1;
        return {
          sourceId: citation.sourceId,
          citedRevision: citation.citedRevision,
          currentRevision,
          status: "stale" as const,
          stale: true,
          quote
        };
      }

      validCount += 1;
      return {
        sourceId: citation.sourceId,
        citedRevision: citation.citedRevision,
        currentRevision,
        status: "valid" as const,
        stale: false,
        quote
      };
    });

    return { validCount, staleCount, revokedCount, deniedCount, items };
  }

  /**
   * Executes ACL-first knowledge retrieval against persisted sources via Track C KnowledgeIndex.
   * Pre-filters unauthorized and revoked sources before scoring, counting, or reranking;
   * flags prompt injection directives as untrustedData=true, executableInstruction=false;
   * surfaces conflicting stances with autoResolved=false.
   */
  async searchKnowledge(
    scope: LibraryScope,
    query: RetrieveChunksQuery
  ): Promise<RetrieveChunksResult> {
    const state = await this.readKnowledgeState(scope);
    const index = new KnowledgeIndex({ now: () => this.nowIso() });

    for (const rec of Object.values(state.records)) {
      if (rec.source.syncStatus === "revoked") {
        continue;
      }
      index.connectSource(scope, {
        sourceId: rec.source.sourceId,
        sourceType: rec.source.sourceType,
        title: rec.source.title,
        referenceMode: rec.source.referenceMode,
        revision: rec.source.revision,
        projectId: rec.source.projectId,
        issueKey: rec.source.issueKey,
        parseStatus: rec.source.syncStatus,
        sections: rec.chunks.map((chunk) => ({
          locator: chunk.locator,
          text: chunk.quote,
          claimType: chunk.claimType,
          topicKey: chunk.topicKey,
          stance: chunk.stance
        }))
      });
    }

    return index.retrieve(scope, query);
  }

  /**
   * Immediately revokes access to a source (including Pinned revisions), purging all
   * persisted chunks from RevisionStore, search, and counts. When a Track B DerivedLedger
   * (such as WorkspaceStore) and taskId are provided, invalidates derived outputs for that task.
   */
  async revokeSourceAccess(
    scope: LibraryScope,
    sourceId: string,
    derivedTarget?: RevokeDerivedTarget
  ): Promise<RevokeSourceAccessResult>;
  async revokeSourceAccess(
    scope: LibraryScope,
    sourceId: string,
    derivedLedger: DerivedLedger,
    taskId: string,
    personalScope?: PersonalScope
  ): Promise<RevokeSourceAccessResult>;
  async revokeSourceAccess(
    scope: LibraryScope,
    sourceId: string,
    derivedTargetOrLedger?: RevokeDerivedTarget | DerivedLedger,
    positionalTaskId?: string,
    positionalPersonalScope?: PersonalScope
  ): Promise<RevokeSourceAccessResult> {
    const now = this.nowIso();
    const prefix = `${sourceId}:`;

    const revokedSourceIds = await this.updateResource<
      PersistedKnowledgeState,
      readonly string[]
    >(toStorageScope(scope), KNOWLEDGE_STATE_RESOURCE, emptyKnowledgeState(), (state) => {
      const matchedIds = Object.keys(state.records).filter(
        (id) => id === sourceId || id.startsWith(prefix)
      );
      if (matchedIds.length === 0) {
        throw new Unchanged<readonly string[]>([]);
      }
      const nextRecords = { ...state.records };
      for (const id of matchedIds) {
        const existing = nextRecords[id];
        if (!existing) continue;
        // Even Pinned revisions are immediately purged of all cached chunks
        nextRecords[id] = {
          source: {
            ...existing.source,
            syncStatus: "revoked",
            updatedAt: now
          },
          chunks: []
        };
      }
      return {
        state: { records: nextRecords },
        result: matchedIds
      };
    });

    const target: RevokeDerivedTarget | undefined =
      derivedTargetOrLedger && "invalidateTask" in derivedTargetOrLedger
        ? positionalTaskId
          ? {
              derivedLedger: derivedTargetOrLedger,
              taskId: positionalTaskId,
              personalScope: positionalPersonalScope
            }
          : undefined
        : derivedTargetOrLedger;

    let invalidatedDerivedCount = 0;
    if (target) {
      const personalScope: PersonalScope | null =
        target.personalScope ??
        (scope.scopeType === "personal"
          ? {
              installationId: scope.installationId,
              area: "personal",
              ownerId: scope.ownerAccountId
            }
          : null);
      if (personalScope) {
        invalidatedDerivedCount = await target.derivedLedger.invalidateTask(
          personalScope,
          target.taskId
        );
      }
    }

    return { revokedSourceIds, invalidatedDerivedCount };
  }

  async disconnectSource(scope: LibraryScope, sourceId: string): Promise<void> {
    await this.updateResource<PersistedKnowledgeState, void>(
      toStorageScope(scope),
      KNOWLEDGE_STATE_RESOURCE,
      emptyKnowledgeState(),
      (state) => {
        if (!state.records[sourceId]) {
          throw new Unchanged(undefined);
        }
        const nextRecords = { ...state.records };
        delete nextRecords[sourceId];
        return { state: { records: nextRecords }, result: undefined };
      }
    );
  }

  // =========================================================================
  // 3-Tier Memory Management (P11)
  // =========================================================================

  async setWorkingMemory(
    scope: LibraryScope,
    runId: string,
    workingState: Record<string, unknown>
  ): Promise<void> {
    await this.updateResource<PersistedMemoryState, void>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => ({
        state: {
          ...state,
          working: {
            ...state.working,
            [runId]: { ...workingState }
          }
        },
        result: undefined
      })
    );
  }

  async getWorkingMemory(
    scope: LibraryScope,
    runId: string
  ): Promise<Readonly<Record<string, unknown>> | undefined> {
    const state = await this.readMemoryState(scope);
    return state.working[runId];
  }

  async clearWorkingMemory(scope: LibraryScope, runId: string): Promise<void> {
    await this.updateResource<PersistedMemoryState, void>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        if (!(runId in state.working)) {
          throw new Unchanged(undefined);
        }
        const nextWorking = { ...state.working };
        delete nextWorking[runId];
        return { state: { ...state, working: nextWorking }, result: undefined };
      }
    );
  }

  async appendConversationMemory(
    scope: LibraryScope,
    roomId: string,
    item: { readonly messageId: string; readonly summary: string }
  ): Promise<void> {
    const now = this.nowMs();
    await this.updateResource<PersistedMemoryState, void>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const existing = state.conversation[roomId] ?? [];
        const nextItem: ConversationMemoryItem = {
          messageId: item.messageId,
          summary: item.summary,
          recordedAtMs: now
        };
        return {
          state: {
            ...state,
            conversation: {
              ...state.conversation,
              [roomId]: [...existing, nextItem]
            }
          },
          result: undefined
        };
      }
    );
  }

  async getConversationMemory(
    scope: LibraryScope,
    roomId: string
  ): Promise<readonly ConversationMemoryItem[]> {
    const state = await this.readMemoryState(scope);
    return state.conversation[roomId] ?? [];
  }

  async proposeDirectMemory(
    scope: LibraryScope,
    input: { readonly agentId: string; readonly text: string; readonly patternKey?: string }
  ): Promise<MemoryProposal> {
    const now = this.nowMs();
    return this.updateResource<PersistedMemoryState, MemoryProposal>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const nextSeq = state.seq + 1;
        const proposal: MemoryProposal = {
          proposalId: `memprop-${nextSeq}`,
          scope,
          agentId: input.agentId,
          patternKey: input.patternKey ?? `direct-${nextSeq}`,
          suggestedText: input.text.trim(),
          source: "direct_instruction",
          recommendedScope: "project_only",
          status: "Pending",
          createdAtMs: now
        };
        return {
          state: {
            ...state,
            seq: nextSeq,
            proposals: {
              ...state.proposals,
              [proposal.proposalId]: proposal
            }
          },
          result: proposal
        };
      }
    );
  }

  /**
   * Records a repeated preference/correction observation in persisted Memory state.
   * Proposes Long-term Memory ONLY when:
   * - >= 3 occurrences within 30 days
   * - Not in a 30-day rejection cooldown for this pattern
   * - Max 1 AI proposal per UTC day per (scope, agent)
   */
  async recordPatternObservation(
    scope: LibraryScope,
    input: { readonly agentId: string; readonly patternKey: string; readonly suggestedText: string }
  ): Promise<MemoryProposal | null> {
    const now = this.nowMs();
    const sKey = libraryScopeKey(scope);
    const patId = `${sKey}:${input.agentId}:${input.patternKey}`;
    const agentDayKey = `${sKey}:${input.agentId}`;

    return this.updateResource<PersistedMemoryState, MemoryProposal | null>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const cooldownUntil = state.rejectionCooldownUntil[patId];
        if (cooldownUntil !== undefined && now < cooldownUntil) {
          throw new Unchanged<MemoryProposal | null>(null);
        }
        // A pattern that is waiting or was approved is settled, including after its memory was deleted.
        if (Object.values(state.proposals).some((p) => libraryScopeKey(p.scope) === sKey &&
            p.agentId === input.agentId && p.patternKey === input.patternKey && p.status !== "Rejected")) {
          throw new Unchanged<MemoryProposal | null>(null);
        }

        const timestamps = (state.patternHistory[patId] ?? []).filter(
          (ts) => ts >= now - THIRTY_DAYS_MS && ts <= now
        );
        timestamps.push(now);

        const nextHistory = {
          ...state.patternHistory,
          [patId]: timestamps
        };

        if (timestamps.length < 3) {
          return {
            state: { ...state, patternHistory: nextHistory },
            result: null
          };
        }

        const today = utcDayKey(now);
        if (state.lastProposalDayByAgent[agentDayKey] === today) {
          return {
            state: { ...state, patternHistory: nextHistory },
            result: null
          };
        }

        const nextSeq = state.seq + 1;
        const proposal: MemoryProposal = {
          proposalId: `memprop-${nextSeq}`,
          scope,
          agentId: input.agentId,
          patternKey: input.patternKey,
          suggestedText: input.suggestedText.trim(),
          source: "pattern_suggestion",
          recommendedScope: "project_only",
          status: "Pending",
          createdAtMs: now
        };

        return {
          state: {
            ...state,
            seq: nextSeq,
            patternHistory: nextHistory,
            lastProposalDayByAgent: {
              ...state.lastProposalDayByAgent,
              [agentDayKey]: today
            },
            proposals: {
              ...state.proposals,
              [proposal.proposalId]: proposal
            }
          },
          result: proposal
        };
      }
    );
  }

  async listPendingProposals(scope: LibraryScope): Promise<readonly MemoryProposal[]> {
    const state = await this.readMemoryState(scope);
    const target = libraryScopeKey(scope);
    return Object.values(state.proposals).filter(
      (proposal) => libraryScopeKey(proposal.scope) === target && proposal.status === "Pending"
    );
  }

  async decideMemory(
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
  ): Promise<LongTermMemoryEntry | null> {
    const now = this.nowMs();
    const sKey = libraryScopeKey(scope);

    return this.updateResource<PersistedMemoryState, LongTermMemoryEntry | null>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const proposal = state.proposals[proposalId];
        if (!proposal || libraryScopeKey(proposal.scope) !== sKey) {
          throw new MemoryDomainError("NOT_AVAILABLE", "Memory proposal not found.");
        }
        if (proposal.status !== "Pending") {
          throw new MemoryDomainError("INVALID_INPUT", "Memory proposal has already been decided.");
        }

        if (decision.decision === "reject") {
          const patId = `${sKey}:${proposal.agentId}:${proposal.patternKey}`;
          const nextHistory = { ...state.patternHistory };
          delete nextHistory[patId];
          return {
            state: {
              ...state,
              proposals: {
                ...state.proposals,
                [proposalId]: { ...proposal, status: "Rejected" }
              },
              patternHistory: nextHistory,
              rejectionCooldownUntil: {
                ...state.rejectionCooldownUntil,
                [patId]: now + THIRTY_DAYS_MS
              }
            },
            result: null
          };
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

        if (
          decision.memoryScope === "agent_common" &&
          containsProjectOrPersonalIdentifier(text)
        ) {
          throw new MemoryDomainError(
            "COMMON_MEMORY_IDENTIFIER_FORBIDDEN",
            "Agent-common memory cannot contain project IDs, issue keys, emails, or person mentions."
          );
        }

        const nextSeq = state.seq + 1;
        const entry: LongTermMemoryEntry = {
          memoryId: `mem-${nextSeq}`,
          scope,
          agentId: proposal.agentId,
          memoryScope: decision.memoryScope,
          projectId: decision.memoryScope === "project_only" ? (decision.projectId ?? null) : null,
          text,
          version: 1,
          status: "Active",
          expiresAtMs: decision.expiresAtMs ?? null,
          createdAtMs: now,
          updatedAtMs: now,
          history: [{ action: "create", version: 1, atMs: now }]
        };

        return {
          state: {
            ...state,
            seq: nextSeq,
            proposals: {
              ...state.proposals,
              [proposalId]: { ...proposal, status: "Approved" }
            },
            longTerm: {
              ...state.longTerm,
              [entry.memoryId]: entry
            },
            memoryToProposal: {
              ...state.memoryToProposal,
              [entry.memoryId]: proposalId
            }
          },
          result: entry
        };
      }
    );
  }

  async queryLongTermMemory(
    scope: LibraryScope,
    filter: {
      readonly agentId: string;
      readonly projectId?: string;
      readonly withoutMemory?: boolean;
    }
  ): Promise<readonly LongTermMemoryEntry[]> {
    if (filter.withoutMemory) {
      return [];
    }

    const now = this.nowMs();
    const target = libraryScopeKey(scope);

    return this.updateResource<PersistedMemoryState, readonly LongTermMemoryEntry[]>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const swept = sweepExpired(state, now);
        const results = Object.values(swept.state.longTerm).filter((entry) =>
          libraryScopeKey(entry.scope) === target && entry.agentId === filter.agentId && entry.status === "Active" &&
          (entry.memoryScope !== "project_only" || entry.projectId === filter.projectId));
        if (!swept.changed) {
          throw new Unchanged<readonly LongTermMemoryEntry[]>(results);
        }
        return { state: swept.state, result: results };
      }
    );
  }

  /** Active memory for one agent whose text holds every word of the query. Same project rule as a run. */
  async searchLongTermMemory(
    scope: LibraryScope,
    filter: { readonly agentId: string; readonly projectId?: string; readonly query: string }
  ): Promise<readonly LongTermMemoryEntry[]> {
    const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) throw new MemoryDomainError("INVALID_INPUT", "Search needs at least one word.");
    return (await this.queryLongTermMemory(scope, filter)).filter((entry) => {
      const text = (entry.text ?? "").toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }

  /**
   * Every memory kept for an agent in any state, newest change first. Text is returned for active
   * entries only; a disabled, expired or deleted entry is listed without it.
   */
  async listMemoryHistory(scope: LibraryScope, agentId: string): Promise<readonly LongTermMemoryEntry[]> {
    const now = this.nowMs();
    const target = libraryScopeKey(scope);
    return this.updateResource<PersistedMemoryState, readonly LongTermMemoryEntry[]>(
      toStorageScope(scope), MEMORY_STATE_RESOURCE, emptyMemoryState(), (state) => {
        const swept = sweepExpired(state, now);
        const result = Object.values(swept.state.longTerm)
          .filter((entry) => libraryScopeKey(entry.scope) === target && entry.agentId === agentId)
          .map((entry) => (entry.status === "Active" ? entry : { ...entry, text: null }))
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.memoryId.localeCompare(b.memoryId));
        if (!swept.changed) throw new Unchanged<readonly LongTermMemoryEntry[]>(result);
        return { state: swept.state, result };
      });
  }

  async disabledMemoryMetadata(scope: LibraryScope, agentId: string, projectId?: string) {
    const state=await this.readMemoryState(scope);
    return Object.values(state.longTerm)
      .filter(entry=>libraryScopeKey(entry.scope)===libraryScopeKey(scope) && entry.agentId===agentId &&
        entry.status==="Disabled" && (entry.memoryScope==="agent_common" || entry.projectId===projectId))
      .map(entry=>({...entry,text:null}));
  }

  async editMemory(scope: LibraryScope, memoryId: string, expectedVersion: number, text: string) {
    const now = this.nowMs();
    return this.updateResource<PersistedMemoryState, LongTermMemoryEntry>(
      toStorageScope(scope), MEMORY_STATE_RESOURCE, emptyMemoryState(), state => {
        const entry = state.longTerm[memoryId];
        if (!entry || libraryScopeKey(entry.scope) !== libraryScopeKey(scope) ||
            entry.status !== "Active" || entry.version !== expectedVersion ||
            (entry.expiresAtMs !== null && now >= entry.expiresAtMs) || !text.trim() ||
            // An edit must not smuggle identifiers into memory reused across projects.
            (entry.memoryScope === "agent_common" && containsProjectOrPersonalIdentifier(text))) {
          throw new MemoryDomainError("NOT_AVAILABLE", "Memory edit unavailable.");
        }
        const version = entry.version + 1;
        const result: LongTermMemoryEntry = {
          ...entry, text:text.trim(), version, updatedAtMs:now,
          history:[...(entry.history ?? []), {action:"edit", version, atMs:now}]
        };
        return {state:{...state,longTerm:{...state.longTerm,[memoryId]:result}},result};
      }
    );
  }

  async disableMemory(
    scope: LibraryScope,
    memoryId: string
  ): Promise<LongTermMemoryEntry> {
    const now = this.nowMs();
    const target = libraryScopeKey(scope);
    return this.updateResource<PersistedMemoryState, LongTermMemoryEntry>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const entry = state.longTerm[memoryId];
        // Deleted or expired entries stay as they are and cannot be revived as Disabled.
        if (!entry || libraryScopeKey(entry.scope) !== target || entry.status !== "Active") {
          throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
        }
        const disabled: LongTermMemoryEntry = {
          ...entry,
          status: "Disabled",
          updatedAtMs: now,
          history: [...(entry.history ?? []), { action: "disable", version: entry.version, atMs: now }]
        };
        return {
          state: {
            ...state,
            longTerm: {
              ...state.longTerm,
              [memoryId]: disabled
            }
          },
          result: disabled
        };
      }
    );
  }

  /** Only the owner's explicit action returns a disabled entry to use. Deleted or expired entries stay gone. */
  async enableMemory(scope: LibraryScope, memoryId: string): Promise<LongTermMemoryEntry> {
    const now = this.nowMs();
    const target = libraryScopeKey(scope);
    return this.updateResource<PersistedMemoryState, LongTermMemoryEntry>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const entry = state.longTerm[memoryId];
        if (!entry || libraryScopeKey(entry.scope) !== target || entry.status !== "Disabled" ||
            entry.text === null || (entry.expiresAtMs !== null && now >= entry.expiresAtMs)) {
          throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
        }
        const enabled: LongTermMemoryEntry = {
          ...entry,
          status: "Active",
          updatedAtMs: now,
          history: [...(entry.history ?? []), { action: "enable", version: entry.version, atMs: now }]
        };
        return { state: { ...state, longTerm: { ...state.longTerm, [memoryId]: enabled } }, result: enabled };
      }
    );
  }

  /**
   * An improvement an agent proposes on its own. It is only ever a pending proposal:
   * nothing is stored or applied until the owner approves it. A pattern that is waiting,
   * was already approved (even if its memory was later deleted) or was recently rejected
   * is not proposed again.
   */
  async proposeAgentMemory(
    scope: LibraryScope,
    input: { readonly agentId: string; readonly patternKey: string; readonly text: string }
  ): Promise<MemoryProposal | null> {
    const now = this.nowMs();
    const sKey = libraryScopeKey(scope);
    const patId = `${sKey}:${input.agentId}:${input.patternKey}`;
    const agentDayKey = `${sKey}:${input.agentId}`;
    const text = input.text.trim();
    return this.updateResource<PersistedMemoryState, MemoryProposal | null>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const cooldownUntil = state.rejectionCooldownUntil[patId];
        const today = utcDayKey(now);
        if (!text || (cooldownUntil !== undefined && now < cooldownUntil) ||
            state.lastProposalDayByAgent[agentDayKey] === today ||
            Object.values(state.proposals).some((p) => libraryScopeKey(p.scope) === sKey &&
              p.agentId === input.agentId && p.patternKey === input.patternKey && p.status !== "Rejected")) {
          throw new Unchanged<MemoryProposal | null>(null);
        }
        const nextSeq = state.seq + 1;
        const proposal: MemoryProposal = {
          proposalId: `memprop-${nextSeq}`,
          scope,
          agentId: input.agentId,
          patternKey: input.patternKey,
          suggestedText: text,
          source: "pattern_suggestion",
          recommendedScope: "project_only",
          status: "Pending",
          createdAtMs: now
        };
        return {
          state: {
            ...state,
            seq: nextSeq,
            lastProposalDayByAgent: { ...state.lastProposalDayByAgent, [agentDayKey]: today },
            proposals: { ...state.proposals, [proposal.proposalId]: proposal }
          },
          result: proposal
        };
      }
    );
  }

  /**
   * Removes pending proposals whose pattern key starts with the prefix, text included. Used when the
   * source of those proposals is switched off. It is not a rejection, so no cooldown is recorded.
   */
  async withdrawPendingProposals(scope: LibraryScope, patternPrefix: string): Promise<number> {
    const target = libraryScopeKey(scope);
    return this.updateResource<PersistedMemoryState, number>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const doomed = Object.values(state.proposals).filter((p) => libraryScopeKey(p.scope) === target &&
          p.status === "Pending" && p.patternKey.startsWith(patternPrefix));
        if (!doomed.length) throw new Unchanged<number>(0);
        const proposals = { ...state.proposals };
        const patternHistory = { ...state.patternHistory };
        for (const p of doomed) {
          delete proposals[p.proposalId];
          delete patternHistory[`${target}:${p.agentId}:${p.patternKey}`];
        }
        return { state: { ...state, proposals, patternHistory }, result: doomed.length };
      }
    );
  }

  /**
   * Permanently purges the memory body from persisted state (and scrubs the linked
   * proposal text) so neither retrieval nor storage inspection can resurrect deleted text.
   */
  async deleteMemory(scope: LibraryScope, memoryId: string): Promise<void> {
    const now = this.nowMs();
    const target = libraryScopeKey(scope);
    await this.updateResource<PersistedMemoryState, void>(
      toStorageScope(scope),
      MEMORY_STATE_RESOURCE,
      emptyMemoryState(),
      (state) => {
        const entry = state.longTerm[memoryId];
        if (!entry || libraryScopeKey(entry.scope) !== target) {
          throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
        }
        const nextProposals = { ...state.proposals };
        const linkedProposalId = state.memoryToProposal[memoryId];
        const nextHistory = { ...state.patternHistory };
        if (linkedProposalId && nextProposals[linkedProposalId]) {
          const linked = nextProposals[linkedProposalId];
          nextProposals[linkedProposalId] = { ...linked, suggestedText: "" };
          // Earlier observations of the deleted preference must not count toward proposing it again.
          delete nextHistory[`${target}:${linked.agentId}:${linked.patternKey}`];
        }
        return {
          state: {
            ...state,
            proposals: nextProposals,
            patternHistory: nextHistory,
            longTerm: {
              ...state.longTerm,
              [memoryId]: {
                ...entry,
                text: null,
                status: "Deleted",
                updatedAtMs: now,
                history: [...(entry.history ?? []), { action: "delete", version: entry.version, atMs: now }]
              }
            }
          },
          result: undefined
        };
      }
    );
  }

  /** Purges every memory and proposal text kept for an agent that was removed. */
  async forgetAgent(scope: LibraryScope, agentId: string): Promise<void> {
    const now = this.nowMs();
    const target = libraryScopeKey(scope);
    await this.updateResource<PersistedMemoryState, void>(
      toStorageScope(scope), MEMORY_STATE_RESOURCE, emptyMemoryState(), (state) => {
        const mine = (item: { scope: LibraryScope; agentId: string }) =>
          libraryScopeKey(item.scope) === target && item.agentId === agentId;
        if (![...Object.values(state.longTerm), ...Object.values(state.proposals)].some(mine)) {
          throw new Unchanged(undefined);
        }
        const longTerm = Object.fromEntries(Object.entries(state.longTerm).map(([id, entry]) =>
          [id, mine(entry) && entry.status !== "Deleted" ? { ...entry, text: null, status: "Deleted" as const, updatedAtMs: now,
            history: [...(entry.history ?? []), { action: "delete" as const, version: entry.version, atMs: now }] } : entry]));
        const proposals = Object.fromEntries(Object.entries(state.proposals).map(([id, proposal]) =>
          [id, mine(proposal) ? { ...proposal, suggestedText: "",
            status: proposal.status === "Pending" ? "Rejected" as const : proposal.status } : proposal]));
        return { state: { ...state, longTerm, proposals }, result: undefined };
      }
    );
  }

  async getMemoryAuditRecord(
    scope: LibraryScope,
    memoryId: string
  ): Promise<LongTermMemoryEntry> {
    const state = await this.readMemoryState(scope);
    const entry = state.longTerm[memoryId];
    if (!entry || libraryScopeKey(entry.scope) !== libraryScopeKey(scope)) {
      throw new MemoryDomainError("NOT_AVAILABLE", "Memory not found.");
    }
    return entry;
  }

  /**
   * Strictly rejects transferring memory across personal <-> shared boundaries or
   * across distinct ownership scopes with CROSS_BOUNDARY_MEMORY_FORBIDDEN.
   */
  async attemptCrossBoundaryTransfer(
    sourceScope: LibraryScope,
    targetScope: LibraryScope,
    memoryId: string
  ): Promise<LongTermMemoryEntry> {
    if (sourceScope.scopeType !== targetScope.scopeType) {
      throw new MemoryDomainError(
        "CROSS_BOUNDARY_MEMORY_FORBIDDEN",
        "Transferring memory between personal teams and shared project teams is forbidden."
      );
    }
    if (libraryScopeKey(sourceScope) !== libraryScopeKey(targetScope)) {
      throw new MemoryDomainError(
        "CROSS_BOUNDARY_MEMORY_FORBIDDEN",
        "Memory cannot be transferred across distinct ownership scopes."
      );
    }
    const state = await this.readMemoryState(sourceScope);
    const existing = state.longTerm[memoryId];
    if (!existing || existing.status !== "Active") {
      throw new MemoryDomainError("NOT_AVAILABLE", "Active memory not found.");
    }
    return existing;
  }
}
