// Round 4 Track B - 02/4 read-only case matrix (mock half). Replays MVP_PRD section 5 with two accounts and
// new English phrasings through the same project, event and action hosts the deployed build uses.
// Fake Jira, fake scripted model, fake budget and clock only: no network, account, token or real model.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { RevisionStore, scopeKey } from "../src/forge/storage";
import { FIRST_INTEGRATION_GATES, type Caller } from "../src/forge/hosts/common";
import { projectHost, PROJECT_RESOURCES, type ProjectHostDeps } from "../src/forge/hosts/project";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
// @ts-expect-error untyped JS fixtures
import { at, comment, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";

const INSTALL = "install-1";
const PROJECT = "20";
const MINA = "acct-mina";
const JIN = "acct-jin";
const REL = "501";
const DOC = "502";
const REPORT_URL = "https://files.example.test/qa-report-502.pdf";

// Section 5 steps 1-5 on a Done issue, step 6 on a second issue in a different order.
const S1 = comment("S1", REL, "09:00", MINA, "@Jin, share security and QA results and approve the release.", { mentions: [JIN] });
const S2 = comment("S2", REL, "09:30", JIN, "Security passed. QA passed. I'll review the release on Friday.");
const S4 = comment("S4", REL, "10:05", JIN, "I approve this release.");
const S5 = comment("S5", REL, "10:10", JIN, "I withdraw my approval.");
const F0 = comment("F0", DOC, "09:00", JIN, "QA passed");
const F1 = comment("F1", DOC, "09:05", MINA, "@Jin, Please attach the QA report", { mentions: [JIN] });
const F2 = comment("F2", DOC, "09:10", JIN, "QA passed");
const F3 = comment("F3", DOC, "09:20", JIN, `Attached: ${REPORT_URL}`, { references: [REPORT_URL] });

const SCRIPT = {
  S1: { candidates: [
    { unit: 0, quote: "share security", kind: "answer", assignment: "single", responderIds: [JIN], deliverable: "Security result" },
    { unit: 1, quote: "QA results", kind: "answer", assignment: "single", responderIds: [JIN], deliverable: "QA result" },
    { unit: 2, quote: "approve the release", kind: "approval", assignment: "single", responderIds: [JIN],
      deliverable: "Release approval", target: { subject: "release" } }
  ] },
  S2: { claims: [
    { request: { sourceId: "S1", unit: 0 }, quote: "Security passed", relation: "fulfillment", outcome: "pass" },
    { request: { sourceId: "S1", unit: 1 }, quote: "QA passed", relation: "fulfillment", outcome: "pass" },
    { request: { sourceId: "S1", unit: 2 }, quote: "I'll review the release on Friday", relation: "promise", scheduledDate: "2026-12-18" }
  ] },
  S4: { claims: [{ request: { sourceId: "S1", unit: 2 }, quote: "I approve this release", relation: "fulfillment", outcome: "approved" }] },
  S5: { claims: [{ request: { sourceId: "S1", unit: 2 }, quote: "I withdraw my approval", relation: "withdrawal" }] },
  // A result said before the request exists, and a result statement without the file, deliver nothing.
  F0: { claims: [{ request: { sourceId: "F1", unit: 0 }, quote: "QA passed", relation: "fulfillment", outcome: "provided" }] },
  F1: { candidates: [{ unit: 0, quote: "Please attach the QA report", kind: "delivery", assignment: "single",
    responderIds: [JIN], deliverable: "QA report file" }] },
  F2: { claims: [{ request: { sourceId: "F1", unit: 0 }, quote: "QA passed", relation: "fulfillment", outcome: "provided" }] },
  F3: { claims: [{ request: { sourceId: "F1", unit: 0 }, quote: "Attached", relation: "fulfillment", outcome: "provided",
    reference: REPORT_URL }] }
};

const Q = (n: number) => `${REL}/S1#${n}`;
const FILE = `${DOC}/F1#0`;

function build() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeProjectJira(PROJECT, { pageSize: 10 });
  const model = scriptedModel(SCRIPT);
  const clock = fakeClock(at("10:00"));
  const writes: string[] = [];
  const revoked = new Set<string>();
  // Only the two read methods exist; any other property access is a write attempt.
  const reader = new Proxy({}, {
    get(_t, prop) {
      if (prop === "listIssues") return (p: string, c: string | null) => jira.listIssues(p, c);
      if (prop === "getIssue") return (id: string) => jira.getIssue(id);
      if (prop === "then") return undefined;
      writes.push(String(prop));
      throw Error("Jira write attempted");
    }
  }) as any;
  const host: ProjectHostDeps = {
    revisions, interpreter: model, budget: fakeBudget(), clock: clock.now, jira: () => reader,
    permissions: {
      project: async account => ({ browse: true, admin: account === MINA }),
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || issue.state !== "present" || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: id, browse: true };
      }
    }
  };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async projectId => projectId === PROJECT ? { jira: reader } : null
  };
  const caller = (accountId: string, issueId?: string): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud", projectId: PROJECT, moduleKey: "docket-project",
    ...(issueId ? { issueId } : {})
  });
  const call = async (accountId: string, payload: unknown, issueId?: string): Promise<any> =>
    projectHost(host, caller(accountId, issueId), payload);
  const event = (issueId: string) => projectEventHandler(events, {
    eventType: "avi:jira:commented:issue",
    issue: { id: issueId, fields: { project: { id: PROJECT }, updated: jira.issues.get(issueId)?.updatedAt } }
  });
  const reconcile = () => projectEventHandler(events, { type: "reconcile" });
  const rows = () => (db.prepare("SELECT body FROM docket_state").all() as { body: string }[]).map(r => r.body);
  // Shared project rows only: a preview keeps its one-time token in the admin's personal record.
  const personal = new Set([MINA, JIN].map(id =>
    scopeKey({ installationId: INSTALL, area: "personal", ownerId: id }, PROJECT_RESOURCES.personal(PROJECT))));
  const sharedRows = () => (db.prepare("SELECT record_key, body FROM docket_state ORDER BY record_key").all() as any[])
    .filter(r => !personal.has(r.record_key)).map(r => r.record_key + ":" + r.body);
  return { jira, model, clock, writes, revoked, call, event, reconcile, rows, sharedRows };
}

type Build = ReturnType<typeof build>;
const check = async (b: Build, issueId = REL, viewer = MINA) => (await b.call(viewer, { action: "completionCheck" }, issueId)).data;
const tally = async (b: Build, issueId = REL, viewer = MINA) => (await check(b, issueId, viewer)).tally;
const waiting = async (b: Build, viewer: string, tab: "others" | "me" | "team") =>
  ((await b.call(viewer, { action: "waitingOn", tab, timeZone: "Asia/Seoul" })).data as any[])
    .flatMap(g => g.requests.map((r: any) => r.id)) as string[];
const settingsVersion = async (b: Build) => (await b.call(MINA, { action: "settings.view" })).data.version as number;
async function enable(b: Build, extra: Record<string, unknown> = {}) {
  const r = await b.call(MINA, { action: "settings.update", expectedVersion: await settingsVersion(b), enabled: true, reviewers: [JIN], ...extra });
  expect(r.ok).toBe(true);
  await b.reconcile();
}

describe("round 4 - MVP section 5 six-step example with two accounts (read-only build)", () => {
  test("the read-only build keeps Guardian and Jira writes off", () => {
    expect(FIRST_INTEGRATION_GATES).toEqual({ guardian: false, jiraWrites: false });
  });

  test("steps 1-5: three requests, promise vs approval, QA link rule preview/apply/restore, approval and withdrawal", async () => {
    const b = build();
    b.jira.add(REL, { category: "done", sources: [S1] });
    await enable(b);

    // Step 1: three independent requests, none fulfilled, even though the issue is Done.
    expect(await tally(b)).toMatchObject({ fulfilled: 0, total: 3 });
    expect((await waiting(b, JIN, "me")).sort()).toEqual([Q(0), Q(1), Q(2)]);

    // Step 2: two results answered; the Friday promise is not an approval.
    b.jira.addSource(REL, S2);
    await b.event(REL);
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3 });
    expect(await waiting(b, MINA, "others")).toEqual([Q(2)]);
    expect(await waiting(b, JIN, "me")).toEqual([Q(2)]);

    // Step 3: preview keeps 2/3 and writes nothing; apply makes 1/3; restore brings back 2/3.
    const draft = { text: "", rules: { requireLinkFor: ["QA"] } };
    const rowsBefore = b.sharedRows();
    const calls = b.model.calls.length;
    const preview = await b.call(MINA, { action: "policy.preview", draft });
    expect(preview.ok).toBe(true);
    expect(preview.data.issues.flatMap((i: any) => i.changes.map((c: any) => [c.requestId, c.from, c.to])))
      .toEqual([[Q(1), "fulfilled", "waiting"]]);
    expect(b.sharedRows()).toEqual(rowsBefore);
    expect(b.model.calls.length).toBe(calls);
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3 });
    const applied = await b.call(MINA, { action: "policy.publish", draft, baseVersion: 1, previewToken: preview.data.previewToken });
    expect(applied.data).toEqual({ version: 2 });
    await b.reconcile();
    expect(await tally(b)).toMatchObject({ fulfilled: 1, total: 3 });
    const restore = await b.call(MINA, { action: "policy.restore", version: 1 });
    const again = await b.call(MINA, { action: "policy.preview", draft: restore.data.draft });
    expect((await b.call(MINA, { action: "policy.publish", draft: restore.data.draft, baseVersion: 2,
      previewToken: again.data.previewToken })).data).toEqual({ version: 3 });
    await b.reconcile();
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3 });
    // The same request IDs survive every policy version.
    const ids = (c: any) => (Object.values(c.sections) as any[]).flat().map((r: any) => r.id).sort();
    expect(ids(await check(b))).toEqual([Q(0), Q(1), Q(2)]);

    // Step 4: the explicit approval completes 3/3 and only the approval wait disappears.
    b.jira.addSource(REL, S4);
    await b.event(REL);
    expect(await tally(b)).toMatchObject({ fulfilled: 3, total: 3 });
    expect(await waiting(b, JIN, "me")).toEqual([]);

    // Step 5: withdrawal moves the approval to review (2/3, one needs review), citing both comments.
    b.jira.addSource(REL, S5);
    await b.event(REL);
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3, review: 1 });
    const sections = (await check(b)).sections;
    expect(sections.review.map((r: any) => r.id)).toEqual([Q(2)]);
    expect((await b.call(MINA, { action: "needsReview" })).data.requests.map((r: any) => r.id)).toContain(Q(2));
    const approval = sections.review[0];
    const cited = JSON.stringify(approval);
    expect(cited).toContain("S4");
    expect(cited).toContain("S5");
    const activity = (await b.call(MINA, { action: "activity" })).data.items.filter((r: any) => r.requestId === Q(2));
    expect(activity.length).toBeGreaterThanOrEqual(3);
    expect(b.writes).toEqual([]);
  });

  test("T06: 30 issues, labels excluded and re-included, events lost while paused converge after resume", async () => {
    const b = build();
    b.jira.add(REL, { category: "done", sources: [S1, S2] });
    for (let n = 0; n < 29; n++) b.jira.add(String(600 + n), { category: n % 3 ? "indeterminate" : "done",
      updatedAt: at("08:00", "2026-10-01"), labels: n === 0 ? ["no-docket"] : [] });
    await enable(b, { excludedLabels: ["no-docket"] });
    // The labelled issue is skipped; every other listed issue is current with zero omissions.
    expect((await b.call(MINA, { action: "analysis.status" })).data).toMatchObject({ complete: true, counts: { current: 29 } });
    expect(b.model.calls.some((c: any) => c.sources.some((s: any) => s.issueId === "600"))).toBe(false);

    // Labelling an analysed issue removes its result, waits and activity for every viewer.
    b.jira.touch(REL, { labels: ["no-docket"] });
    await b.reconcile();
    expect((await b.call(MINA, { action: "completionCheck" }, REL)).data).toEqual({ ok: true, tally: null, sections: null, phase: "excluded" });
    expect(await waiting(b, JIN, "me")).toEqual([]);
    expect((await b.call(MINA, { action: "activity" })).data.items.some((r: any) => r.issueId === REL)).toBe(false);
    // Removing the label brings it back with the same request IDs.
    b.jira.touch(REL, { labels: [] });
    await b.reconcile();
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3 });

    // Pause, then two comments arrive and their events are lost. Nothing is analysed while paused.
    const v = await settingsVersion(b);
    expect((await b.call(MINA, { action: "settings.update", expectedVersion: v, paused: true })).ok).toBe(true);
    const calls = b.model.calls.length;
    b.jira.addSource(REL, S4);
    await b.reconcile();
    expect(b.model.calls.length).toBe(calls);
    expect((await b.call(MINA, { action: "analysis.status" })).data.reasons).toContain("paused");
    b.jira.addSource(REL, S5);
    // Resume and reconcile pick up the newest state once, with no lost event replayed.
    expect((await b.call(MINA, { action: "settings.update", expectedVersion: v + 1, paused: false })).ok).toBe(true);
    await b.reconcile();
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3, review: 1 });
    expect((await b.call(MINA, { action: "analysis.status" })).data).toMatchObject({ complete: true, counts: { current: 29 } });
    await b.reconcile();
    expect(b.model.calls.length).toBe(calls + 1);
    expect(b.writes).toEqual([]);
  });

  test("T07: access loss removes the issue from every aggregate and source list of that viewer only", async () => {
    const b = build();
    b.jira.add(REL, { category: "done", sources: [S1, S2] }).add(DOC, { category: "done", sources: [F1] });
    await enable(b);
    expect((await waiting(b, JIN, "me")).sort()).toEqual([Q(2), FILE]);
    const RESTRICTED = "Restricted: rollout key rk-0000-synthetic";
    b.jira.addSource(REL, comment("R1", REL, "09:40", MINA, RESTRICTED, { visibility: "restricted" }));
    await b.event(REL);
    expect(JSON.stringify(b.model.calls)).not.toContain(RESTRICTED);
    expect(b.rows().some(body => body.includes(RESTRICTED))).toBe(false);

    b.revoked.add(JIN + ":" + REL);
    const surfaces = async (viewer: string) => JSON.stringify([
      await b.call(viewer, { action: "waitingOn", tab: "me" }),
      await b.call(viewer, { action: "waitingOn", tab: "team" }),
      await b.call(viewer, { action: "waitingOn", tab: "others" }),
      await b.call(viewer, { action: "activity" }),
      await b.call(viewer, { action: "needsReview" }),
      await b.call(viewer, { action: "analysis.status" }),
      await b.call(viewer, { action: "overview" })
    ]);
    const jin = await surfaces(JIN);
    // No request ID, source ID or quote of the revoked issue reaches any Jin surface.
    for (const needle of [`"${REL}/`, '"S1"', '"S2"', "approve the release", "Security passed"]) expect(jin).not.toContain(needle);
    expect(jin).toContain(FILE);
    expect(await b.call(JIN, { action: "completionCheck" }, REL)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    // Mina keeps the shared result, and the restricted text is still nowhere.
    expect(await tally(b)).toMatchObject({ fulfilled: 2, total: 3 });
    expect(await surfaces(MINA)).not.toContain(RESTRICTED);
    // Mina's admin totals are suppressed once one contributing issue is unreadable to her.
    b.revoked.add(MINA + ":" + DOC);
    expect((await b.call(MINA, { action: "analysis.status" })).data.counts).toBeUndefined();
    expect(b.writes).toEqual([]);
  });

  test("step 6: a result statement in a different order never counts as delivering the requested file", async () => {
    const b = build();
    b.jira.add(DOC, { category: "done", sources: [F0, F1] });
    await enable(b);
    expect(await tally(b, DOC)).toMatchObject({ fulfilled: 0, total: 1 });
    b.jira.addSource(DOC, F2);
    await b.event(DOC);
    expect(await tally(b, DOC)).toMatchObject({ fulfilled: 0, total: 1 });
    expect(await waiting(b, JIN, "me")).toEqual([FILE]);
    b.jira.addSource(DOC, F3);
    await b.event(DOC);
    expect(await tally(b, DOC)).toMatchObject({ fulfilled: 1, total: 1 });
    expect(await waiting(b, JIN, "me")).toEqual([]);
    expect(b.writes).toEqual([]);
  });
});
