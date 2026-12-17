import { expect, test, vi } from "vitest";
import { project, settings, global as personal, issue } from "../src/index";

vi.mock("../src/forge/database",()=>({revisions:{read:async()=>null}}));
const jira = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: jira }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args)
}));

const runtime = { installation:{ari:{installationId:"i1"}}, installContext: "ari:cloud:jira::site/site", principal: { accountId: "member" } };
const request = (payload: object = {}) => ({
  call: { functionKey: "resolveSurface", payload },
  context: { cloudId: "site", extension: {
    project: { id: "42", key: "PAY" }, issue: { id: "55", key: "PAY-8" }
  }}
});
const reply = (body: object) => ({ ok: true, json: async () => body });

test("the server selects each entry point and only returns verified Jira references", async () => {
  jira.mockImplementation(async (path: string) => {
    if (path === "/rest/api/3/project/42") return reply({ id: "42", key: "PAY", description: "private" });
    if (path === "/rest/api/3/mypermissions?projectId=42&permissions=ADMINISTER_PROJECTS")
      return reply({ permissions: { ADMINISTER_PROJECTS: { havePermission: false } } });
    if (path === "/rest/api/3/issue/PAY-8?fields=project")
      return reply({ id: "55", key: "PAY-8", fields: { project: { id: "42" } } });
    throw Error("Unexpected Jira request");
  });
  expect(await personal(request(), runtime)).toEqual({ status: "ready", surface: "global", canManage: false });
  expect(await personal(request(), { ...runtime, installation: undefined })).toEqual({ status: "unavailable" });
  expect(jira).not.toHaveBeenCalled();
  expect(await settings(request(), runtime)).toEqual({ status: "unavailable" });
  const result = await project(request({ issueKey: "PAY-8" }), runtime);
  expect(result).toEqual({ status: "ready", surface: "issue", projectKey: "PAY", issueKey: "PAY-8", canManage: false });
  expect(await issue(request(), runtime)).toEqual(result);
  expect(await project(request({ settings: true }), runtime)).toEqual({ status: "unavailable" });
  expect(await project(request(), {})).toEqual({ status: "unavailable" });
  jira.mockResolvedValue({ ok: false });
  expect(await issue(request(), runtime)).toEqual({ status: "unavailable" });
});

test("chat entry points never accept a browser-selected identity or project",async()=>{
  const call=(functionKey:string,payload:object={})=>({...request(),call:{functionKey,payload}});
  expect(await personal(call("messenger.rooms",{accountId:"someone"}),runtime)).toBeNull();
  expect(await personal(call("messenger.rooms"),{})).toBeNull();
  expect(await personal(call("messenger.rooms"),runtime)).toMatchObject({rooms:[]});
  expect(await project(call("messenger.rooms"),runtime)).toBeNull();
  expect(await personal(call("messenger.apply",{roomId:"unlisted"}),runtime)).toMatchObject({ok:false});
});
