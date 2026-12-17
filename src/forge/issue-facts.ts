import type { IssueFacts, SourceRecord } from "../contracts.js";
import { collectEvidence, type EvidencePort } from "./evidence.js";

type Scope = Pick<IssueFacts, "installationId" | "projectId" | "issueId">;

/** dispatches is scoped to this issue in the server's confirmed dispatch ledger. */
export async function collectIssueFacts(
  scope: Scope, port: EvidencePort, dispatches: ReadonlyMap<string, string> = new Map()
): Promise<IssueFacts | null> {
  const { installationId, projectId, issueId } = scope;
  if (!installationId.trim()) return null;
  let metadata: Pick<IssueFacts, "issueKey" | "status"> | undefined;
  let stage = "issue";
  const result = await collectEvidence(scope, {
    issue(id) {
      stage = metadata ? "revalidation" : "issue";
      return port.issue(id);
    },
    comments(id, cursor) {
      stage = "comments";
      return port.comments(id, cursor);
    }
  }, ({ key, status }) => {
    if (status) metadata = { issueKey: key, status: { name: status.name, category: status.statusCategory.key } };
  });
  if (!metadata || (!result.ok && result.code === "NOT_AVAILABLE")) return null;
  const header = { installationId, projectId, issueId, ...metadata };
  if (!result.ok) return { ...header, sources: [], complete: false, failedStage: stage };
  const sources = result.sources.map((source): SourceRecord => {
    const { sourceId, kind, authorId, revision, blocks, mentions, references } = source;
    const dispatchId = kind === "comment" ? dispatches.get(sourceId.slice("comment:".length)) : undefined;
    return {
      id: sourceId, issueId, kind, authorId, revision, createdAt: source.created, visibility: "public",
      blocks, mentions, references, ...(dispatchId ? { appAuthored: { dispatchId } } : {})
    };
  });
  return { ...header, sources, complete: true };
}
