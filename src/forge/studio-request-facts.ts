import type { AssessedRequest } from "../domain/requests/types.js";

/**
 * Request facts for Work Insights (P15), read as the owner right now. The request IDs come from the
 * owner's stored task links, never from the browser, and are still not trusted as proof of anything:
 * each one is looked up through the owner's current Jira issue permission and then through the same
 * project host the Waiting On screen uses, which checks issue access again and applies team decisions.
 * A request the owner cannot read now is simply absent, so nothing about it is counted or derived.
 */
export interface RequestFactsDeps {
  /** The owner's live permission on one issue, with the project it is in. Null when it cannot be read. */
  readonly issue: (accountId: string, issueId: string) => Promise<{ browse: boolean; projectId: string } | null>;
  /** The assessed request as the project host shows it to the owner. Null when unavailable. */
  readonly detail: (projectId: string, requestId: string) => Promise<AssessedRequest | null>;
}

/** At most this many requests are looked up per snapshot; the rest stay unknown. */
export const MAX_REQUEST_FACTS = 100;
const REQUEST_ID = /^([1-9]\d{0,17})\/[^\s]{1,400}$/;

export function studioRequestFacts(deps: RequestFactsDeps) {
  return async (actor: { accountId: string }, requestIds: readonly string[]): Promise<ReadonlyMap<string, AssessedRequest>> => {
    const out = new Map<string, AssessedRequest>();
    const projects = new Map<string, string | null>();
    for (const requestId of [...new Set(requestIds)].slice(0, MAX_REQUEST_FACTS)) {
      const issueId = REQUEST_ID.exec(requestId)?.[1];
      if (!issueId) continue;
      if (!projects.has(issueId)) {
        // A failed permission read means "could not tell": stop, so the caller shows everything as unknown.
        const permission = await deps.issue(actor.accountId, issueId);
        projects.set(issueId, permission?.browse && /^[1-9]\d{0,254}$/.test(permission.projectId) ? permission.projectId : null);
      }
      const projectId = projects.get(issueId);
      if (!projectId) continue;
      const request = await deps.detail(projectId, requestId).catch(() => null);
      // The host must answer for this exact request on this exact issue.
      if (!request || request.id !== requestId || request.issueId !== issueId) continue;
      out.set(requestId, request);
    }
    return out;
  };
}
