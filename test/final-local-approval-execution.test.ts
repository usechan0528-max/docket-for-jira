import { describe, expect, it } from "vitest";
import { evaluateRequest } from "../src/domain/requests/evaluate";
import type { ClaimEvidence, RequestBase, RequestPolicy } from "../src/domain/requests/types";
import { parseMapping, VISIBILITY_MESSAGE } from "../src/domain/conversion/convert";

const REQ_TIME = "2026-12-17T00:00:00.000Z";
const T1 = "2026-12-17T00:10:00.000Z";
const T2 = "2026-12-17T00:20:00.000Z";
const T3 = "2026-12-17T00:30:00.000Z";

const baseApprovalRequest = (overrides: Partial<RequestBase> = {}): RequestBase => ({
  id: "PAY-142/C1#2",
  issueId: "PAY-142",
  sourceId: "C1",
  unit: 2,
  kind: "approval",
  requesterId: "m",
  responderIds: ["j"],
  assignment: "single",
  deliverable: "Release approval",
  target: { subject: "PAY-142 release" },
  requestedAt: REQ_TIME,
  due: null,
  origin: {
    sourceId: "C1",
    revision: "1",
    authorId: "m",
    createdAt: REQ_TIME,
    quote: "Jin, please approve the release.",
    relation: "request"
  },
  ...overrides
});

const claim = (overrides: Partial<ClaimEvidence> = {}): ClaimEvidence => ({
  sourceId: "C2",
  revision: "1",
  authorId: "j",
  createdAt: T1,
  quote: "Approved",
  relation: "fulfillment",
  outcome: "approved",
  references: [],
  ...overrides
});

const defaultPolicy: RequestPolicy = { version: "v1" };

describe("final-local priority 2: approval and execution correctness", () => {
  it("keeps approval waiting when only acknowledgment or promise is present (never treats as fulfilled)", () => {
    const req = baseApprovalRequest();

    const ackOnly = evaluateRequest(req, defaultPolicy, [
      claim({ relation: "acknowledgement", outcome: undefined, quote: "Got it, noted." })
    ]);
    expect(ackOnly.state).toBe("waiting");
    expect(ackOnly.reasons).toContain("acknowledged");
    expect(ackOnly.outcome).toBeNull();
    expect(ackOnly.fulfilledBy).toBeNull();

    const promiseOnly = evaluateRequest(req, defaultPolicy, [
      claim({ relation: "promise", outcome: undefined, quote: "금요일 오전에 검토할게요.", scheduledDate: "2026-12-18" })
    ]);
    expect(promiseOnly.state).toBe("waiting");
    expect(promiseOnly.reasons).toContain("promised");
    expect(promiseOnly.outcome).toBeNull();
  });

  it("never marks explicit rejection as approved", () => {
    const approvalReq = baseApprovalRequest();
    const rejected = evaluateRequest(approvalReq, defaultPolicy, [
      claim({ relation: "rejection", outcome: "rejected", quote: "반려합니다." })
    ]);
    expect(rejected.state).not.toBe("fulfilled");
    expect(rejected.outcome).toBe("rejected");
  });

  it("routes conditional approval and third-party assumptions to needs_review instead of auto-approval", () => {
    const req = baseApprovalRequest();

    const conditional = evaluateRequest(req, defaultPolicy, [
      claim({ relation: "conditional", outcome: undefined, quote: "Approved if security clears." })
    ]);
    expect(conditional.state).toBe("waiting");
    expect(conditional.reasons).toContain("conditional");
    expect(conditional.fulfilledBy).toBeNull();

    const thirdParty = evaluateRequest(req, defaultPolicy, [
      claim({ relation: "third_party_claim", authorId: "a", quote: "Jin probably approved this offline." })
    ]);
    expect(thirdParty.state).toBe("needs_review");
    expect(thirdParty.reasons).toContain("third_party_claim");
    expect(thirdParty.fulfilledBy).toBeNull();
  });

  it("accepts explicit approval from eligible responder and rejects non-responder approval", () => {
    const req = baseApprovalRequest();

    const fromWrongAuthor = evaluateRequest(req, defaultPolicy, [
      claim({ authorId: "a", quote: "I approve on behalf of Jin." })
    ]);
    expect(fromWrongAuthor.state).toBe("waiting");
    expect(fromWrongAuthor.fulfilledBy).toBeNull();

    const fromEligible = evaluateRequest(req, defaultPolicy, [
      claim({ authorId: "j", quote: "PAY-142 배포를 승인합니다." })
    ]);
    expect(fromEligible.state).toBe("fulfilled");
    expect(fromEligible.outcome).toBe("approved");
    expect(fromEligible.fulfilledBy).toBe("j");
  });

  it("moves approval to needs_review after withdrawal without auto-fulfilling", () => {
    const req = baseApprovalRequest();
    const withdrawn = evaluateRequest(req, defaultPolicy, [
      claim({ sourceId: "C5", createdAt: T1, quote: "PAY-142 배포를 승인합니다." }),
      claim({ sourceId: "C6", createdAt: T2, relation: "withdrawal", outcome: undefined, quote: "방금 한 PAY-142 배포 승인을 철회합니다." })
    ]);
    expect(withdrawn.state).toBe("needs_review");
    expect(withdrawn.reasons).toContain("approval_withdrawn");
    expect(withdrawn.fulfilledBy).toBeNull();
  });

  it("ignores claims timestamped before or equal to the request", () => {
    const req = baseApprovalRequest({ requestedAt: T2 });
    const earlier = evaluateRequest(req, defaultPolicy, [
      claim({ sourceId: "C0", createdAt: T1, quote: "Pre-approved earlier" })
    ]);
    expect(earlier.state).toBe("waiting");
    expect(earlier.fulfilledBy).toBeNull();
  });

  it("requires a real link reference when policy sets requireLinkFor", () => {
    const qaReq = baseApprovalRequest({
      id: "PAY-142/C1#1",
      kind: "answer",
      deliverable: "QA report",
      responderIds: ["a"]
    });
    const policy: RequestPolicy = {
      version: "v2",
      rules: { requireLinkFor: ["qa report"] }
    };

    const withoutLink = evaluateRequest(qaReq, policy, [
      claim({ authorId: "a", outcome: "pass", quote: "QA PASS", references: [] })
    ]);
    expect(withoutLink.state).toBe("waiting");

    const forgedLink = evaluateRequest(qaReq, policy, [
      claim({
        authorId: "a",
        outcome: "pass",
        quote: "QA PASS",
        reference: "https://example.com/fake",
        references: ["https://example.com/other"]
      })
    ]);
    expect(forgedLink.state).toBe("waiting");

    const validLink = evaluateRequest(qaReq, policy, [
      claim({
        authorId: "a",
        outcome: "pass",
        quote: "QA PASS https://example.com/report",
        reference: "https://example.com/report",
        references: ["https://example.com/report"]
      })
    ]);
    expect(validLink.state).toBe("fulfilled");
    expect(validLink.fulfilledBy).toBe("a");
  });

  it("enforces changed role eligibility via RoleDirectory", () => {
    const roleReq = baseApprovalRequest({
      assignment: "role",
      role: "release-manager",
      responderIds: ["j"]
    });
    const rolesAtT1 = {
      holders: (_role: string, at: string) => at === T1 ? ["j"] : ["a"]
    };

    const afterRoleChange = evaluateRequest(roleReq, defaultPolicy, [
      claim({ authorId: "j", createdAt: T2, quote: "Approved" })
    ], { roles: rolesAtT1 });
    expect(afterRoleChange.state).toBe("waiting");
    expect(afterRoleChange.fulfilledBy).toBeNull();

    const whileEligible = evaluateRequest(roleReq, defaultPolicy, [
      claim({ authorId: "j", createdAt: T1, quote: "Approved" })
    ], { roles: rolesAtT1 });
    expect(whileEligible.state).toBe("fulfilled");
  });

  it("handles conflicting approval statements and routes to needs_review", () => {
    const req = baseApprovalRequest();
    const conflict = evaluateRequest(req, defaultPolicy, [
      claim({ sourceId: "C5", createdAt: T1, relation: "fulfillment", outcome: "approved", quote: "Approved" }),
      claim({ sourceId: "C6", createdAt: T2, relation: "rejection", outcome: "rejected", quote: "Wait, rejected" })
    ]);
    expect(conflict.state).toBe("needs_review");
    expect(conflict.fulfilledBy).toBeNull();
  });

  it("excludes private notes, attachments, chats, and memory from Jira conversion field mappings", () => {
    expect(parseMapping({ summary: { from: "title" }, description: { from: "description" } })).toEqual({
      summary: { from: "title" },
      description: { from: "description" }
    });
    // Forbidden private fields must be rejected
    expect(parseMapping({ description: { from: "notes" } })).toBeNull();
    expect(parseMapping({ description: { from: "attachments" } })).toBeNull();
    expect(parseMapping({ description: { from: "chats" } })).toBeNull();
    expect(parseMapping({ description: { from: "memory" } })).toBeNull();
    expect(VISIBILITY_MESSAGE).toMatch(/notes, attachments, chats and memory stay private/i);
  });

  it("evaluates duplicate identical fulfillment evidence at most once without crashing or changing outcome", () => {
    const req = baseApprovalRequest({ requestedAt: REQ_TIME });
    const dup = evaluateRequest(req, defaultPolicy, [
      claim({ sourceId: "C5", createdAt: T1, quote: "Approved" }),
      claim({ sourceId: "C5", createdAt: T1, quote: "Approved" }),
      claim({ sourceId: "C7", createdAt: T3, quote: "Approved again" })
    ]);
    expect(dup.state).toBe("fulfilled");
    expect(dup.fulfilledBy).toBe("j");
  });
});
