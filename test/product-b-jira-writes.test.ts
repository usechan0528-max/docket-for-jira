import {expect,test} from "vitest";
import {actionCode} from "../src/forge/hosts/jira-actions";
import {fail} from "../src/forge/hosts/common";
import {approvalRequestFailure,blockedNotice,confirmFailure,postingStatus} from "../ui/shell/PersonalPages";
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

test("a held change and a disabled preview tell the user why nothing was sent",()=>{
  expect(blockedNotice("BUDGET_HELD")).toMatch(/limit/i);
  expect(blockedNotice("BUDGET_HELD")).toMatch(/nothing was sent/i);
  expect(blockedNotice("STALE_DRAFT")).toMatch(/access/i);
  expect(confirmFailure("confirm","DUPLICATE")).toBe("blocked");
  expect(blockedNotice("DUPLICATE")).toMatch(/pending changes/i);
  const base={writesEnabled:true,stale:false,permitted:true,canConfirm:false,limitReached:false};
  expect(postingStatus({...base,limitReached:true})).toMatch(/limit/i);
  expect(postingStatus({...base,writesEnabled:false})).toMatch(/not enabled/i);
  expect(postingStatus({...base,stale:true})).toMatch(/changed/i);
  expect(postingStatus({...base,permitted:false})).toMatch(/permission/i);
  expect(postingStatus(base)).toMatch(/disabled/i);
});
