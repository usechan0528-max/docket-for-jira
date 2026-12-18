import { expect, test } from "vitest";
import { callerFrom, fail, failFrom, guarded, ok, FIRST_INTEGRATION_GATES } from "../src/forge/hosts/common";

const base = {
  accountId: "acct-1", cloudId: "cloud-1", installContext: "ari:cloud:jira::site/cloud-1",
  installation: { ari: { installationId: "inst-1" } }
};

test("caller identity and project come only from the Forge context", () => {
  expect(callerFrom({ ...base, extension: { project: { id: "10001" } } }, "docket-project")).toEqual({
    accountId: "acct-1", cloudId: "cloud-1", installationId: "inst-1", moduleKey: "docket-project", projectId: "10001"
  });
  expect(callerFrom({ ...base, extension: { issue: { id: "22" }, project: { id: "12" } } }, "docket-issue"))
    .toMatchObject({ issueId: "22", projectId: "12" });
});

test("untrusted or mismatched contexts are rejected", () => {
  expect(callerFrom({ ...base, installContext: "ari:cloud:jira::site/other" }, "m")).toBeNull();
  expect(callerFrom({ ...base, extension: { project: { id: "PAY" } } }, "m")).toBeNull();
  expect(callerFrom({ accountId: "acct-1" }, "m")).toBeNull();
  expect(callerFrom(null, "m")).toBeNull();
});

test("failures never leak messages and unknown errors become NOT_AVAILABLE", async () => {
  expect(failFrom(Error("secret stack detail"))).toEqual(fail("NOT_AVAILABLE"));
  expect(failFrom(Error("VERSION_CONFLICT"))).toMatchObject({ code: "VERSION_CONFLICT", retryable: true });
  expect(failFrom(Object.assign(Error("dup"), { code: "ER_DUP_ENTRY" }))).toMatchObject({ code: "VERSION_CONFLICT" });
  expect(await guarded(async () => { throw Error("boom"); })).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  expect(await guarded(async () => ok(1))).toEqual({ ok: true, data: 1 });
});

test("Guardian and Jira writes stay off until the first integration passes", () => {
  expect(FIRST_INTEGRATION_GATES).toEqual({ guardian: false, jiraWrites: false });
  expect(Object.isFrozen(FIRST_INTEGRATION_GATES)).toBe(true);
});
