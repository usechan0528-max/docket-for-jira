import {expect,test} from "vitest";
import {actionCode} from "../src/forge/hosts/jira-actions";
import {fail} from "../src/forge/hosts/common";
import {approvalRequestFailure,confirmFailure} from "../ui/shell/PersonalPages";
import {createFields} from "../src/forge/hosts/jira-write-forge";

test("converted issues send user fields as account references and keep project and type fixed",()=>{
  const fields=createFields("22","10001",{summary:"Ship",assignee:"5b10ac8d82e05b22cc7d4ef5",
    project:"99",issuetype:"1"});
  expect(fields.assignee).toEqual({accountId:"5b10ac8d82e05b22cc7d4ef5"});
  expect(fields.summary).toBe("Ship");
  expect(fields.project).toEqual({id:"22"});
  expect(fields.issuetype).toEqual({id:"10001"});
});

test("a write Jira explicitly refused is reported as refused, not as a stale or unknown result",()=>{
  expect(actionCode("WRITE_FAILED")).toBe("WRITE_FAILED");
  expect(fail("WRITE_FAILED")).toMatchObject({retryable:false,safeMessage:expect.stringMatching(/nothing was applied/i)});
  // An unknown result still only allows reconciliation.
  expect(actionCode("WRITE_UNKNOWN")).toBe("RESULT_UNKNOWN");
});

test("the Jira change panel keeps the draft after a refusal and reconciles only an unknown result",()=>{
  expect(approvalRequestFailure("RESULT_UNKNOWN")).toMatch(/inbox/i);
  expect(approvalRequestFailure("STALE_DRAFT")).toMatch(/preview/i);
  expect(approvalRequestFailure("NOT_AVAILABLE")).toMatch(/access/i);
  expect(confirmFailure("confirm","WRITE_FAILED")).toBe("refused");
  expect(confirmFailure("reconcile","WRITE_FAILED")).toBe("refused");
  expect(confirmFailure("confirm","STALE_DRAFT")).toBe("blocked");
  expect(confirmFailure("confirm","APPROVAL_REQUIRED")).toBe("approval");
  expect(confirmFailure("confirm","RESULT_UNKNOWN")).toBe("unknown");
  expect(confirmFailure("confirm","Network error")).toBe("unknown");
});
