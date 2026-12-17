import type { IssueFacts, SourceRecord } from "../requests/index.js";
import type { DispatchRecord } from "./types.js";

export interface DispatchLedger {
  byDispatchId(dispatchId: string): Promise<DispatchRecord | null>;
}

/**
 * Keeps `appAuthored` only on comments the dispatch ledger confirms this app posted, so the
 * request engine never turns them into new requests (A17). A marker copied onto someone
 * else's comment, or onto another issue, is stripped so it cannot hide a real request.
 */
export async function verifyAppAuthored(facts: IssueFacts, ledger: DispatchLedger): Promise<IssueFacts> {
  const sources: SourceRecord[] = [];
  for (const source of facts.sources) {
    const marker = source.appAuthored?.dispatchId;
    if (!marker) {
      sources.push(source);
      continue;
    }
    const record = await ledger.byDispatchId(marker);
    const confirmed = !!record
      && record.installationId === facts.installationId
      && record.kind === "comment"
      && record.target.type === "issue" && record.target.issueId === facts.issueId
      && record.accountId === source.authorId
      && source.kind === "comment"
      && (record.status === "succeeded" ? record.resultId === source.id
        : record.status === "unknown" || record.status === "sending");
    if (confirmed) {
      sources.push(source);
    } else {
      const { appAuthored: _ignored, ...rest } = source;
      sources.push(rest);
    }
  }
  return { ...facts, sources };
}
