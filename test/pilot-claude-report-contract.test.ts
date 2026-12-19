import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { reportEventSink, toOutgoingReport, type ReportEventInput } from "../src/forge/studio-report-contract";
import { StudioReportRuntime, requestReport } from "../src/forge/studio-report-runtime";
import type { SentReport } from "../src/forge/studio-report-delivery";

// The interface an approval or request producer calls. Synthetic owners and issues; a fake transport.
const NOON = Date.parse("2026-12-19T12:00:00Z");
const mina = { installationId: "inst", accountId: "mina" };

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const clock = { now: NOON };
  const access: { answer: (account: string, ref: string) => boolean | "unknown" } = { answer: () => true };
  const sent: (SentReport & { ownerAccountId: string })[] = [];
  const runtime = new StudioReportRuntime(store, {
    evidenceAccess: async (subject, refs) => {
      const answers = refs.map(r => access.answer(subject.accountId, r));
      return answers.includes(false) ? false : answers.includes("unknown") ? "unknown" : true;
    },
    transport: async report => { sent.push(report); }
  }, () => clock.now);
  return { runtime, sink: reportEventSink(runtime), clock, access, sent };
}

const needed = (patch: Partial<ReportEventInput> = {}): ReportEventInput => ({ type: "approval_needed", installationId: "inst", owner: mina,
  approvalId: "appr-1", version: 1, issueKeys: ["PAY-1"], summary: "Approve the release comment", ...patch } as ReportEventInput);

test("an approval event becomes one report for its named owner with checkable evidence", async () => {
  const w = world();
  const result = await w.sink.submit(needed());
  expect(result).toMatchObject({ status: "submitted", outcome: { outcome: "delivered", recipientId: "mina", eventType: "approval_needed",
    incidentId: "approval:appr-1" } });
  expect(w.sent).toEqual([expect.objectContaining({ ownerAccountId: "mina", sourceRefs: ["issue:PAY-1"], summary: "Approve the release comment" })]);
  // A replay of the same event is decided once.
  expect(await w.sink.submit(needed())).toMatchObject({ status: "submitted", outcome: { duplicateEvent: true } });
  expect(w.sent).toHaveLength(1);
  // The report carries nothing that grants or routes beyond the owner.
  const report = toOutgoingReport(needed())!;
  expect(report).toMatchObject({ origin: "personal", route: { kind: "owner" }, severity: "High" });
  expect(report.sourceRefs.every(ref => ref.startsWith("issue:"))).toBe(true);
});

test("an event without an established owner is held by the producer and nothing is stored or sent", async () => {
  const w = world();
  for (const owner of [null, undefined, { installationId: "inst", accountId: "" }, { installationId: "inst", accountId: "  " }])
    expect(await w.sink.submit(needed({ owner } as never))).toEqual({ status: "held", reason: "owner_unknown" });
  expect(w.sent).toHaveLength(0);
  expect(await w.runtime.nextWake("inst")).toBeNull();
  expect(await w.runtime.activityLog(mina)).toEqual([]);
  // Once the owner is established, the same event is accepted: holding consumed nothing.
  expect(await w.sink.submit(needed())).toMatchObject({ status: "submitted", outcome: { outcome: "delivered" } });
});

test("unknown access holds the report in the queue; a later check delivers it or drops it", async () => {
  const w = world();
  w.access.answer = () => "unknown";
  expect(await w.sink.submit(needed())).toMatchObject({ status: "submitted", outcome: { outcome: "held", reason: "access_unknown" } });
  expect(w.sent).toHaveLength(0);
  w.access.answer = () => true;
  w.clock.now += 5 * 60_000;
  expect(await w.runtime.tick("inst")).toBe(1);

  w.access.answer = () => "unknown";
  await w.sink.submit(needed({ approvalId: "appr-2" } as never));
  w.access.answer = () => false;
  w.clock.now += 5 * 60_000;
  expect(await w.runtime.tick("inst")).toBe(0);
  expect(w.sent).toHaveLength(1);
});

test("the owner must be able to read every issue the event names", async () => {
  const w = world();
  w.access.answer = (_account, ref) => ref !== "issue:SEC-9";
  expect(await w.sink.submit(needed({ issueKeys: ["PAY-1", "SEC-9"] }))).toMatchObject({ status: "submitted",
    outcome: { outcome: "suppressed", reason: "no_permitted_recipient" } });
  expect(w.sent).toHaveLength(0);
  expect(await w.runtime.activityLog(mina)).toEqual([]);
});

test("a withdrawal supersedes the request for approval, and a late older version changes nothing", async () => {
  const w = world();
  await w.sink.submit(needed());
  const withdrawn = await w.sink.submit(needed({ type: "approval_withdrawn", version: 2, summary: "Approval request withdrawn" } as never));
  expect(withdrawn).toMatchObject({ status: "submitted", outcome: { incidentId: "approval:appr-1", version: 2, eventType: "approval_withdrawn" } });
  const late = await w.sink.submit(needed({ version: 0, summary: "Stale" }));
  expect(late).toMatchObject({ status: "submitted" });
  expect(w.sent.map(s => s.summary)).not.toContain("Stale");
});

test("malformed, cross-installation and unroutable events are rejected before anything is stored", async () => {
  const w = world();
  const bad: [Partial<Record<string, unknown>>, string][] = [
    [{ issueKeys: [] }, "invalid_event"], [{ issueKeys: ["not a key"] }, "invalid_event"],
    [{ issueKeys: Array.from({ length: 21 }, (_, i) => "PAY-" + (i + 1)) }, "invalid_event"],
    [{ version: -1 }, "invalid_event"], [{ version: 1.5 }, "invalid_event"], [{ summary: "  " }, "invalid_event"],
    [{ approvalId: "" }, "invalid_event"], [{ type: "task_completed" }, "invalid_event"],
    [{ sourceRefs: ["message:x"] }, "invalid_event"], [{ route: { kind: "room" } }, "invalid_event"],
    [{ owner: { installationId: "other", accountId: "mina" } }, "scope_mismatch"],
    // A malformed owner will never become established: it is refused, not left pending.
    [{ owner: { installationId: "inst", accountId: "mina", role: "admin" } }, "invalid_event"],
    [{ owner: { accountId: "mina" } }, "invalid_event"], [{ owner: "mina" }, "invalid_event"], [{ owner: { installationId: "inst", accountId: 7 } }, "invalid_event"],
    [{ deployment: { kind: "deployment", deploymentId: "dep", scope: { scopeType: "shared", projectId: "10", installationId: "inst" } } }, "scope_mismatch"],
    [{ deployment: { kind: "deployment", deploymentId: "dep", scope: { scopeType: "personal", ownerAccountId: "joon", installationId: "inst" } } }, "scope_mismatch"]
  ];
  for (const [patch, reason] of bad)
    expect(await w.sink.submit(needed(patch as never)), JSON.stringify(patch)).toEqual({ status: "rejected", reason });
  expect(w.sent).toHaveLength(0);
  expect(await w.runtime.nextWake("inst")).toBeNull();
});

test("request and analysis events share the path, and a request matches the existing producer's identity", async () => {
  const w = world();
  const event: ReportEventInput = { type: "waiting_overdue", installationId: "inst", owner: mina, requestId: "10001/comment:5#1",
    version: 3, issueKeys: ["PAY-7"], summary: "Design has not replied" };
  expect(toOutgoingReport(event)).toEqual(requestReport({ requestId: "10001/comment:5#1", issueKey: "PAY-7", change: "waiting_overdue",
    version: 3, summary: "Design has not replied" }));
  expect(await w.sink.submit(event)).toMatchObject({ status: "submitted", outcome: { outcome: "delivered" } });
  expect(await w.sink.submit({ ...event, issueKeys: ["PAY-7", "PAY-8"] })).toEqual({ status: "rejected", reason: "invalid_event" });
  const failed = await w.sink.submit({ type: "analysis_failed", installationId: "inst", owner: mina, analysisId: "project:10:31",
    version: 1, issueKeys: ["PAY-31"], summary: "Analysis could not finish" });
  expect(failed).toMatchObject({ status: "submitted", outcome: { eventType: "analysis_failed", incidentId: "analysis:project:10:31" } });
});
