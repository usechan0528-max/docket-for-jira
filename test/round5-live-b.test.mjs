import test from "node:test";
import assert from "node:assert/strict";
import { ProjectRuntime, MemoryResultStore, ProjectReviewService } from "../dist/forge/project/index.js";
import { at, comment, KST, MINA, ALEX, JIN, C1, C2, C3, C5, C6, SCRIPT, scriptedModel, fakeBudget, POLICY } from "./fixtures/request-scenario.mjs";
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const Q3 = "PAY-142/C1#2";
const LA = "America/Los_Angeles";

async function setupWithReviewItem({ dueDate = "2026-12-17", now = "2026-12-17T15:00:00.000Z" } = {}) {
  const jira = fakeProjectJira("PAY");
  const store = new MemoryResultStore();
  const clock = fakeClock(at("10:15"));
  const c1Dated = {
    ...C1,
    blocks: [{ kind: "text", text: `${C1.blocks[0].text} Due ${dueDate}.` }]
  };
  const script = {
    ...SCRIPT,
    C1: {
      candidates: SCRIPT.C1.candidates.map((r, i) => i === 2 ? { ...r, dueDate } : r)
    }
  };
  const model = scriptedModel(script);
  const runtime = new ProjectRuntime({
    projectId: "PAY", installationId: "install-1", jira, store, interpreter: model,
    budget: fakeBudget(), policy: POLICY, clock: clock.now
  });
  jira.add("PAY-142", { category: "done", sources: [c1Dated, C2, C3, C5, C6] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();
  clock.set(now);
  const service = new ProjectReviewService({
    runtime, clock: clock.now, reviewers: [ALEX],
    access: { canReadIssue: async () => true, isProjectAdmin: async v => v === MINA }
  });
  return { service, runtime, model, clock, jira };
}

test("TC-C-M06: needsReview (Risks) includes issueKey, deadline bucket, UTC fallback and overdue risk", async () => {
  const { service } = await setupWithReviewItem({ dueDate: "2026-12-17", now: "2026-12-17T15:00:00.000Z" });

  // Asia/Seoul at 2026-12-17T15:00:00Z is 2026-12-18 00:00 KST -> 2026-12-17 is overdue
  const kst = await service.needsReview(MINA, { timeZone: KST });
  const kstItem = kst.requests.find(r => r.id === Q3);
  assert.ok(kstItem, "expected Q3 in needsReview");
  assert.equal(kstItem.issueKey, "PAY-142");
  assert.equal(kstItem.bucket, "overdue");
  assert.equal(kstItem.assumedUtc, false);
  assert.ok(kstItem.risks.includes("overdue"));

  // America/Los_Angeles at 2026-12-17T15:00:00Z is 2026-12-17 07:00 PST -> today
  const la = await service.needsReview(MINA, { timeZone: LA });
  const laItem = la.requests.find(r => r.id === Q3);
  assert.equal(laItem.bucket, "today");
  assert.equal(laItem.assumedUtc, false);
  assert.ok(!laItem.risks.includes("overdue"));

  // Invalid or omitted timeZone falls back to UTC and signals assumedUtc: true
  const implicit = await service.needsReview(MINA);
  assert.equal(implicit.requests.find(r => r.id === Q3).assumedUtc, true);
  const fallback = await service.needsReview(MINA, { timeZone: "Invalid/Zone" });
  const fbItem = fallback.requests.find(r => r.id === Q3);
  assert.equal(fbItem.bucket, "today");
  assert.equal(fbItem.assumedUtc, true);
});

test("TC-B-M05/T04: conditional approval, receipt-only, rejection, withdrawal and re-approval stay distinct", async () => {
  const jira = fakeProjectJira("PAY");
  const store = new MemoryResultStore();
  const clock = fakeClock(at("09:05"));
  const receiptText = "Got it, thanks.";
  const condText = "Approved if QA fixes the flaky test.";
  const rejText = "Cannot approve this release yet.";
  const approve1Text = "I explicitly approve this release.";
  const withdrawText = "I withdraw my approval.";
  const approve2Text = "Issue resolved, I re-approve this release.";
  const receipt = comment("R1", "PAY-142", "09:20", JIN, receiptText);
  const cond = comment("R2", "PAY-142", "09:25", JIN, condText);
  const rej = comment("R3", "PAY-142", "09:30", JIN, rejText);
  const approve1 = comment("R4", "PAY-142", "09:35", JIN, approve1Text);
  const withdraw = comment("R5", "PAY-142", "09:40", JIN, withdrawText);
  const approve2 = comment("R6", "PAY-142", "09:45", JIN, approve2Text);
  const reqRef = { sourceId: "C1", unit: 2 };
  const script = {
    ...SCRIPT,
    R1: { claims: [{ request: reqRef, quote: receiptText, relation: "acknowledgement" }] },
    R2: { claims: [{ request: reqRef, quote: condText, relation: "conditional" }] },
    R3: { claims: [{ request: reqRef, quote: rejText, relation: "rejection" }] },
    R4: { claims: [{ request: reqRef, quote: approve1Text, relation: "fulfillment", outcome: "approved" }] },
    R5: { claims: [{ request: reqRef, quote: withdrawText, relation: "withdrawal" }] },
    R6: { claims: [{ request: reqRef, quote: approve2Text, relation: "fulfillment", outcome: "approved" }] }
  };
  const runtime = new ProjectRuntime({
    projectId: "PAY", installationId: "install-1", jira, store, interpreter: scriptedModel(script),
    budget: fakeBudget(), policy: POLICY, clock: clock.now
  });
  jira.add("PAY-142", { category: "done", sources: [C1] });
  runtime.enable();
  await runtime.reconcile();
  await runtime.runPending();

  const step = async (src, eventId, expected) => {
    clock.set(src.createdAt);
    jira.addSource("PAY-142", src);
    runtime.handleEvent({ eventId, type: "comment_changed", issueId: "PAY-142" });
    await runtime.runPending();
    const res = (await runtime.results()).current.find(a => a.issueId === "PAY-142");
    const q3 = res.requests.find(r => r.id === Q3);
    assert.equal(q3.state, expected.state, `${eventId}: state`);
    assert.equal(q3.fulfilledBy, expected.fulfilledBy, `${eventId}: fulfilledBy`);
    assert.equal(q3.outcome, expected.outcome, `${eventId}: outcome`);
    for (const reason of expected.reasons) {
      assert.ok(q3.reasons.includes(reason), `${eventId}: expected reason ${reason}, got ${q3.reasons}`);
    }
    return q3;
  };

  await step(receipt, "e-r1", { state: "waiting", fulfilledBy: null, outcome: null, reasons: ["acknowledged"] });
  await step(cond, "e-r2", { state: "waiting", fulfilledBy: null, outcome: null, reasons: ["conditional"] });
  await step(rej, "e-r3", { state: "waiting", fulfilledBy: null, outcome: "rejected", reasons: ["rejected"] });
  await step(approve1, "e-r4", { state: "fulfilled", fulfilledBy: JIN, outcome: "approved", reasons: [] });
  await step(withdraw, "e-r5", { state: "needs_review", fulfilledBy: null, outcome: null, reasons: ["approval_withdrawn"] });
  await step(approve2, "e-r6", { state: "fulfilled", fulfilledBy: JIN, outcome: "approved", reasons: ["reapproved"] });

  // TC-B-M07: duplicate event redelivery must produce zero extra activity rows
  const before = (await runtime.activity()).length;
  runtime.handleEvent({ eventId: "e-r6", type: "comment_changed", issueId: "PAY-142" });
  await runtime.runPending();
  assert.equal((await runtime.activity()).length, before);
});
