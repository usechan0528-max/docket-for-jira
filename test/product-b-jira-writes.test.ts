import {expect,test} from "vitest";
import {actionCode} from "../src/forge/hosts/jira-actions";
import {fail} from "../src/forge/hosts/common";
import {confirmFailure} from "../ui/shell/PersonalPages";

test("a write Jira explicitly refused is reported as refused, not as a stale or unknown result",()=>{
  expect(actionCode("WRITE_FAILED")).toBe("WRITE_FAILED");
  expect(fail("WRITE_FAILED")).toMatchObject({retryable:false,safeMessage:expect.stringMatching(/nothing was applied/i)});
  // An unknown result still only allows reconciliation.
  expect(actionCode("WRITE_UNKNOWN")).toBe("RESULT_UNKNOWN");
});

test("the Jira change panel keeps the draft after a refusal and reconciles only an unknown result",()=>{
  expect(confirmFailure("confirm","WRITE_FAILED")).toBe("refused");
  expect(confirmFailure("reconcile","WRITE_FAILED")).toBe("refused");
  expect(confirmFailure("confirm","STALE_DRAFT")).toBe("blocked");
  expect(confirmFailure("confirm","APPROVAL_REQUIRED")).toBe("approval");
  expect(confirmFailure("confirm","RESULT_UNKNOWN")).toBe("unknown");
  expect(confirmFailure("confirm","Network error")).toBe("unknown");
});
