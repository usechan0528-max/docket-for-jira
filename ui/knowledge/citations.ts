export interface CitationRequest {
  readonly sourceId: string;
  readonly citedRevision: string;
}

const MAX_CITATIONS_PER_REQUEST = 100;

export const citationKey = (sourceId: string, revision: string) => JSON.stringify([sourceId, revision]);

// A citation is checked per source revision, so many chunks of one source need one
// entry. Batches stay within the knowledge.verifyCitations request limit.
export function citationBatches(chunks: readonly { sourceId: string; revision: string }[]): CitationRequest[][] {
  const unique = new Map<string, CitationRequest>();
  for (const chunk of chunks)
    unique.set(citationKey(chunk.sourceId, chunk.revision), { sourceId: chunk.sourceId, citedRevision: chunk.revision });
  const batches: CitationRequest[][] = [];
  const all = [...unique.values()];
  for (let i = 0; i < all.length; i += MAX_CITATIONS_PER_REQUEST) batches.push(all.slice(i, i + MAX_CITATIONS_PER_REQUEST));
  return batches;
}
