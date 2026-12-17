import api, { route } from "@forge/api";
import type { EvidencePort } from "./evidence.js";

async function read(response: { status: number; ok: boolean; json(): Promise<unknown> }) {
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error("Jira read failed");
  return response.json();
}

/** This adapter is intentionally limited to the current user's interactive reads. */
export const jiraEvidence: EvidencePort = {
  async issue(issueId) {
    return read(await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueId}?fields=project,description,creator,created,updated,status`
    ));
  },
  async comments(issueId, startAt) {
    return read(await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueId}/comment?startAt=${startAt}&maxResults=100&orderBy=created`
    ));
  }
};
