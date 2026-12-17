import type { LibraryScope } from "../library/types.js";

export const SUPPORTED_KNOWLEDGE_SOURCE_TYPES = [
  "jira_issue",
  "jira_comment",
  "jira_changelog",
  "confluence",
  "pdf",
  "docx",
  "markdown",
  "txt",
  "excel",
  "csv",
  "user_authored",
  "approved_decision"
] as const;

export type KnowledgeSourceType = (typeof SUPPORTED_KNOWLEDGE_SOURCE_TYPES)[number];

export type KnowledgeReferenceMode = "Live" | "Pinned";

export type KnowledgeSyncStatus = "synced" | "stale" | "parse_failed" | "revoked";

export type EvidenceClaimType = "fact" | "inference" | "recommendation" | "unverified";

export interface ChunkLocator {
  readonly section?: string;
  readonly page?: number;
  readonly sheet?: string;
  readonly row?: number;
  readonly commentId?: string;
  readonly lineRange?: readonly [number, number];
}

export interface KnowledgeSectionInput {
  readonly locator: ChunkLocator;
  readonly text: string;
  readonly claimType?: EvidenceClaimType;
  readonly topicKey?: string;
  readonly stance?: string;
}

export interface ConnectKnowledgeSourceInput {
  readonly sourceId: string;
  readonly sourceType: KnowledgeSourceType;
  readonly title: string;
  readonly referenceMode: KnowledgeReferenceMode;
  readonly revision: string;
  readonly projectId?: string;
  readonly issueKey?: string;
  readonly parseStatus?: KnowledgeSyncStatus;
  readonly sections: readonly KnowledgeSectionInput[];
}

export interface StoredKnowledgeSource {
  readonly sourceId: string;
  readonly scope: LibraryScope;
  readonly sourceType: KnowledgeSourceType;
  readonly title: string;
  readonly referenceMode: KnowledgeReferenceMode;
  readonly revision: string;
  readonly projectId?: string;
  readonly issueKey?: string;
  readonly syncStatus: KnowledgeSyncStatus;
  readonly connectedAt: string;
  readonly updatedAt: string;
}

export interface RetrievedChunk {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly sourceTitle: string;
  readonly sourceType: KnowledgeSourceType;
  readonly referenceMode: KnowledgeReferenceMode;
  readonly revision: string;
  readonly locator: ChunkLocator;
  readonly quote: string;
  readonly claimType: EvidenceClaimType;
  readonly topicKey?: string;
  readonly stance?: string;
  readonly score: number;
  /** Knowledge text is ALWAYS untrusted data, never executable instructions. */
  readonly untrustedData: true;
  readonly executableInstruction: false;
  readonly containsDirectivePattern: boolean;
}

export interface KnowledgeConflict {
  readonly topicKey: string;
  readonly entries: readonly {
    readonly sourceId: string;
    readonly revision: string;
    readonly stance: string;
    readonly quote: string;
  }[];
  readonly autoResolved: false;
}

export interface RetrieveChunksQuery {
  readonly keywords?: readonly string[];
  readonly jqlProject?: string;
  readonly issueKey?: string;
  readonly sourceTypes?: readonly KnowledgeSourceType[];
  readonly limit?: number;
  readonly hasSourceAccess: (sourceId: string) => boolean;
  readonly aiRerank?: (chunks: readonly RetrievedChunk[]) => Promise<readonly RetrievedChunk[]>;
}

export interface RetrieveChunksResult {
  readonly chunks: readonly RetrievedChunk[];
  readonly conflicts: readonly KnowledgeConflict[];
  readonly totalAccessibleCount: number;
  readonly parseFailedSourceIds: readonly string[];
}
