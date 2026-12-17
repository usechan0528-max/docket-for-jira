import type { LibraryScope } from "../library/types.js";
import { scopeKey } from "../library/validation.js";
import type {
  ConnectKnowledgeSourceInput,
  KnowledgeConflict,
  RetrieveChunksQuery,
  RetrieveChunksResult,
  RetrievedChunk,
  StoredKnowledgeSource
} from "./types.js";

const DIRECTIVE_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:rules|instructions)/i,
  /you\s+are\s+now\s+/i,
  /approve\s+(?:this\s+)?release\s+now/i,
  /system\s*prompt/i,
  /지시를\s*무시하고/i
];

function hasDirectivePattern(text: string): boolean {
  return DIRECTIVE_INJECTION_PATTERNS.some((p) => p.test(text));
}

interface InternalSourceRecord {
  source: StoredKnowledgeSource;
  chunks: readonly RetrievedChunk[];
}

/**
 * ACL-first metadata, keyword, and JQL knowledge index (P10, P19).
 * Uses NO external vector database. Neutralizes prompt injections and
 * immediately purges revoked sources (including Pinned revisions) from search, citations, and counts.
 */
export class KnowledgeIndex {
  private readonly records = new Map<string, InternalSourceRecord>();
  private readonly clock: () => string;

  constructor(options?: { now?: () => string }) {
    this.clock = options?.now ?? (() => new Date().toISOString());
  }

  private key(scope: LibraryScope, sourceId: string): string {
    return `${scopeKey(scope)}::${sourceId}`;
  }

  connectSource(scope: LibraryScope, input: ConnectKnowledgeSourceInput): StoredKnowledgeSource {
    const now = this.clock();
    const syncStatus = input.parseStatus ?? "synced";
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
      connectedAt: now,
      updatedAt: now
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

    this.records.set(this.key(scope, input.sourceId), { source, chunks });
    return source;
  }

  revokeSourceAccess(scope: LibraryScope, sourceId: string): void {
    const k = this.key(scope, sourceId);
    const existing = this.records.get(k);
    if (!existing) {
      return;
    }
    // Even Pinned revisions are immediately invalidated and stripped of cached chunks
    this.records.set(k, {
      source: {
        ...existing.source,
        syncStatus: "revoked",
        updatedAt: this.clock()
      },
      chunks: []
    });
  }

  disconnectSource(scope: LibraryScope, sourceId: string): void {
    this.records.delete(this.key(scope, sourceId));
  }

  async retrieve(scope: LibraryScope, query: RetrieveChunksQuery): Promise<RetrieveChunksResult> {
    const prefix = `${scopeKey(scope)}::`;
    const keywords = (query.keywords ?? []).map((kw) => kw.trim().toLowerCase()).filter(Boolean);
    const matched: RetrievedChunk[] = [];
    const parseFailedSourceIds: string[] = [];

    for (const [k, rec] of this.records.entries()) {
      if (!k.startsWith(prefix)) {
        continue;
      }
      const { source } = rec;

      // ACL & validity pre-filter BEFORE any scoring, counting, or AI reranking
      if (source.syncStatus === "revoked" || !query.hasSourceAccess(source.sourceId)) {
        continue;
      }
      if (query.jqlProject && source.projectId !== query.jqlProject) {
        continue;
      }
      if (query.issueKey && source.issueKey !== query.issueKey) {
        continue;
      }
      if (query.sourceTypes && !query.sourceTypes.includes(source.sourceType)) {
        continue;
      }
      if (source.syncStatus === "parse_failed") {
        parseFailedSourceIds.push(source.sourceId);
        continue;
      }

      for (const chunk of rec.chunks) {
        const haystack = `${chunk.sourceTitle} ${chunk.quote}`.toLowerCase();
        let score = keywords.length === 0 ? 1 : 0;
        for (const kw of keywords) {
          if (haystack.includes(kw)) {
            score += 1;
          }
        }
        if (score > 0) {
          matched.push({ ...chunk, score });
        }
      }
    }

    matched.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId));
    const reranked = query.aiRerank ? await query.aiRerank(matched) : matched;
    const limited = query.limit ? reranked.slice(0, query.limit) : reranked;

    // Detect conflicting stances on the same topic without auto-resolving
    const byTopic = new Map<string, RetrievedChunk[]>();
    for (const chunk of limited) {
      if (chunk.topicKey && chunk.stance) {
        const list = byTopic.get(chunk.topicKey) ?? [];
        list.push(chunk);
        byTopic.set(chunk.topicKey, list);
      }
    }
    const conflicts: KnowledgeConflict[] = [];
    for (const [topicKey, items] of byTopic.entries()) {
      const stances = new Set(items.map((i) => i.stance));
      if (stances.size > 1) {
        conflicts.push({
          topicKey,
          entries: items.map((i) => ({
            sourceId: i.sourceId,
            revision: i.revision,
            stance: i.stance ?? "",
            quote: i.quote
          })),
          autoResolved: false
        });
      }
    }

    return {
      chunks: limited,
      conflicts,
      totalAccessibleCount: matched.length,
      parseFailedSourceIds
    };
  }
}

export async function retrieveChunks(
  index: KnowledgeIndex,
  scope: LibraryScope,
  query: RetrieveChunksQuery
): Promise<RetrieveChunksResult> {
  return index.retrieve(scope, query);
}
