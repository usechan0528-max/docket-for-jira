import { expect, test, vi } from "vitest";
import { jiraEvidence } from "../src/forge/jira-evidence";

const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: request }) },
  route: (strings: TemplateStringsArray, ...args: unknown[]) => String.raw(strings, ...args)
}));

test("the interactive port only reads as the caller and hides inaccessible issue status", async () => {
  for (const status of [401, 403, 404]) {
    request.mockResolvedValueOnce({ status, ok: false });
    expect(await jiraEvidence.issue("27")).toBeNull();
  }
  request.mockResolvedValueOnce({ status: 429, ok: false });
  await expect(jiraEvidence.comments("27", 100)).rejects.toThrow("Jira read failed");
  expect(request).toHaveBeenLastCalledWith("/rest/api/3/issue/27/comment?startAt=100&maxResults=100&orderBy=created");
});
test("the as-user adapter requests the issue status for the shared facts projection", async () => {
  request.mockResolvedValueOnce({status:200,ok:true,json:async()=>({id:"27"})});
  expect(await jiraEvidence.issue("27")).toEqual({id:"27"});
  expect(request).toHaveBeenLastCalledWith("/rest/api/3/issue/27?fields=project,description,creator,created,updated,status");
});
