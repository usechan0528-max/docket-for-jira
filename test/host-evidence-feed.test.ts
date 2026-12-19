import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { projectHost, type ProjectHostDeps } from "../src/forge/hosts/project";
import { approvalsHost, type ApprovalsHostDeps } from "../src/forge/hosts/approvals";
import { personalEvidenceFeed, type EvidenceFeedDeps } from "../src/forge/hosts/evidence-feed";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
import type { Caller } from "../src/forge/hosts/common";
// @ts-expect-error untyped JS fixtures (no network, no real Jira or model)
import { at, C1, C2, C3, C4, ALEX, JIN, MINA, SCRIPT, scriptedModel, fakeBudget } from "./fixtures/request-scenario.mjs";
// @ts-expect-error untyped JS fixtures
import { fakeProjectJira, fakeClock } from "./fixtures/project-jira.mjs";
// @ts-expect-error untyped JS fixture
import { layer, LIMITS } from "./fixtures/policy-scenario.mjs";

const INSTALL = "install-1";
const PROJECT = "12";
const PAY = "142";
const OPS = "151";

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const jira = fakeProjectJira(PROJECT);
  jira.add(PAY, { category: "done", sources: [C1, C2, C3] }).add(OPS, { sources: [C4] });
  const clock = fakeClock(at("10:00"));
  const revoked = new Set<string>();
  const noProject = new Set<string>();
  const writes: string[] = [];
  const modelCalls: unknown[] = [];
  const model = scriptedModel(SCRIPT);
  const interpret = model.interpret.bind(model);
  model.interpret = async (...args: unknown[]) => { modelCalls.push(args); return interpret(...args); };
  const reader = {
    listIssues: (p: string, c: string | null) => jira.listIssues(p, c),
    getIssue: (id: string) => jira.getIssue(id),
    addComment: () => { writes.push("comment"); }, transition: () => { writes.push("transition"); }
  };
  const project: ProjectHostDeps = {
    revisions, interpreter: model, budget: fakeBudget(), clock: clock.now, jira: () => reader,
    permissions: {
      project: async account => noProject.has(account) ? null : { browse: true, admin: account === MINA },
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: id, browse: true };
      }
    }
  };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: model, budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async () => ({ jira: reader })
  };
  let ids = 0;
  const approvals: ApprovalsHostDeps = {
    revisions,
    access: caller => ({ accountId: caller.accountId, current: () => !noProject.has(caller.accountId) }),
    ports: {
      clock: { now: () => Date.parse(clock.now()) },
      ids: { next: () => `apr-${++ids}` },
      targets: { currentVersion: async () => "1" },
      permissions: { canViewTarget: async () => "granted", jiraPermission: async () => "granted", isEligibleApprover: async () => true },
      policy: {
        load: async () => ({
          policy: { layers: [layer("lead", "project", {}, { approvals: { post_comment: { id: "lead", mode: "single", approvers: [JIN] } } })],
            rules: [], limits: LIMITS },
          usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} }
        })
      }
    } as ApprovalsHostDeps["ports"]
  };
  const caller = (accountId: string, projectId?: string): Caller => ({
    installationId: INSTALL, accountId, cloudId: "cloud", moduleKey: projectId ? "docket-project" : "docket-global",
    ...(projectId ? { projectId } : {})
  });
  const feedDeps: EvidenceFeedDeps = { project, approvals, projects: async () => [PROJECT] };
  const feed = (accountId: string) => personalEvidenceFeed(feedDeps, caller(accountId));
  const start = async () => {
    const view = await projectHost(project, caller(MINA, PROJECT), { action: "settings.view" }) as { data: { version: number } };
    await projectHost(project, caller(MINA, PROJECT), { action: "settings.update", expectedVersion: view.data.version, enabled: true });
    await projectEventHandler(events, { type: "reconcile" });
  };
  return { db, revoked, noProject, writes, modelCalls, approvals, caller, feed, start, feedDeps };
}

type Feed = {
  waitingOnMe: { requestId: string; issueId: string }[]; waitingOnOthers: { requestId: string; issueId: string }[];
  approvals: { approvalId: string }[]; risks: unknown[];
  counts: Record<string, number>; complete: boolean; fingerprint: string;
  overview: { waitingOn: { requestId: string; issueKey: string; route: string }[]; approvals: unknown[]; risks: unknown[] };
};
const data = (r: unknown) => { expect(r, JSON.stringify(r)).toMatchObject({ ok: true }); return (r as { data: Feed }).data; };

test("the evidence feed lists the caller's waiting requests through live project access only", async () => {
  const w = world();
  await w.start();
  const mina = data(await w.feed(MINA));
  expect(mina.complete).toBe(true);
  const ids = [...mina.waitingOnMe, ...mina.waitingOnOthers].map(r => r.requestId);
  expect(ids.length).toBeGreaterThan(0);
  expect(mina.counts.waitingOnOthers).toBe(mina.waitingOnOthers.length);
  expect(mina.overview.waitingOn.map(r => r.requestId).sort()).toEqual([...new Set(ids)].sort());
  // Only ids, states and routes: no quotes, comment bodies or author names.
  const text = JSON.stringify(mina);
  for (const quoted of ["보안 검토", "롤백 여부", "배포를 승인", "Release approval", "QA result"]) expect(text).not.toContain(quoted);

  // Revoking one issue removes its requests and recomputes counts and the fingerprint.
  const issue = mina.waitingOnOthers[0]?.issueId ?? mina.waitingOnMe[0]!.issueId;
  w.revoked.add(MINA + ":" + issue);
  const after = data(await w.feed(MINA));
  expect([...after.waitingOnMe, ...after.waitingOnOthers].some(r => r.issueId === issue)).toBe(false);
  expect(after.fingerprint).not.toBe(mina.fingerprint);
  expect(after.counts.waitingOnOthers).toBe(after.waitingOnOthers.length);
  expect(w.writes).toEqual([]);
});

test("losing project access drops every project item without marking the feed incomplete", async () => {
  const w = world();
  await w.start();
  w.noProject.add(MINA);
  const feed = data(await w.feed(MINA));
  expect(feed).toMatchObject({ waitingOnMe: [], waitingOnOthers: [], approvals: [], risks: [], complete: true });
  expect(feed.counts).toEqual({ waitingOnMe: 0, waitingOnOthers: 0, approvals: 0, risks: 0 });
});

test("a project that cannot be read right now is reported as incomplete, not as zero", async () => {
  const w = world();
  await w.start();
  const deps: EvidenceFeedDeps = {
    ...w.feedDeps,
    project: { ...w.feedDeps.project, permissions: { ...w.feedDeps.project.permissions, project: async () => { throw Error("boom"); } } }
  };
  const feed = data(await personalEvidenceFeed(deps, w.caller(MINA)));
  expect(feed.complete).toBe(false);
});

test("approvals awaiting the caller appear with routes; others' and decided ones do not", async () => {
  const w = world();
  await w.start();
  // Create a request through the approval domain directly (same store the hosts use).
  const { approvalHandlers } = await import("../src/domain/approvals/index");
  const { approvalPortsFor } = await import("../src/forge/hosts/approvals");
  const api = approvalHandlers(approvalPortsFor(w.approvals, w.caller(ALEX), { kind: "project", projectId: PROJECT }));
  const made = await api.create({ installationId: INSTALL, accountId: ALEX }, {
    action: "post_comment", target: { projectId: PROJECT, issueKey: "PAY-142" }, before: { comment: null },
    after: { comment: "Please confirm" }, reason: "Ask", visibility: "project", risk: "low", idempotencyKey: "idem-approval-1"
  });
  expect(made, JSON.stringify(made)).toMatchObject({ ok: true });

  const jin = data(await w.feed(JIN));
  expect(jin.approvals.map(a => a.approvalId)).toHaveLength(1);
  expect(jin.overview.approvals).toHaveLength(1);
  expect(jin.overview.approvals[0]).toMatchObject({route:"/project/"+PROJECT+"/approvals/"+jin.approvals[0]!.approvalId});
  expect(jin.counts.approvals).toBe(1);
  const mina = data(await w.feed(MINA));
  expect(mina.approvals).toHaveLength(0);

  // After JIN decides, the request no longer waits on JIN.
  const view = await approvalsHost(w.approvals, w.caller(JIN), {
    action: "list", scopes: [{ kind: "project", projectId: PROJECT }], filter: "awaiting_me"
  }) as { data: { items: { id: string; version: number }[] } };
  const item = view.data.items[0]!;
  expect(await approvalsHost(w.approvals, w.caller(JIN), { action: "decide", scope: { kind: "project", projectId: PROJECT },
    requestId: item.id, decision: "reject", expectedVersion: item.version, idempotencyKey: "idem-decide-1" }))
    .toMatchObject({ ok: true });
  expect(data(await w.feed(JIN)).approvals).toHaveLength(0);
});

test("too many candidate projects, malformed IDs or a failed approval read mark the feed incomplete", async () => {
  const w = world();
  await w.start();
  const many = Array.from({ length: 51 }, (_, i) => String(100 + i));
  expect(data(await personalEvidenceFeed({ ...w.feedDeps, projects: async () => many }, w.caller(MINA))).complete).toBe(false);
  expect(data(await personalEvidenceFeed({ ...w.feedDeps, projects: async () => [PROJECT, "not-an-id"] }, w.caller(MINA))).complete)
    .toBe(false);
  const broken: EvidenceFeedDeps = { ...w.feedDeps, approvals: { ...w.approvals, access: () => { throw Error("boom"); } } };
  expect(data(await personalEvidenceFeed(broken, w.caller(MINA))).complete).toBe(false);
});

test("reading the feed leaves stored state unchanged and resource IDs cover every overview item", async () => {
  const w = world();
  await w.start();
  const rows = () => (w.db.prepare("SELECT record_key, version FROM docket_state ORDER BY record_key").all() as unknown[])
    .map(r => JSON.stringify(r));
  data(await w.feed(MINA));
  const before = rows();
  const feed = data(await w.feed(MINA)) as Feed & { resourceIds: string[] };
  expect(rows()).toEqual(before);
  const ids = new Set(feed.resourceIds);
  for (const item of [...feed.overview.waitingOn, ...feed.overview.risks, ...feed.overview.approvals] as { issueKey: string }[]) {
    expect(ids.has(item.issueKey)).toBe(true);
  }
});

test("the feed is server-only: no caller means NOT_AVAILABLE, and reading it calls no model", async () => {
  const w = world();
  await w.start();
  expect(await personalEvidenceFeed(w.feedDeps, null)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  const calls = w.modelCalls.length;
  data(await w.feed(MINA));
  data(await w.feed(ALEX));
  expect(w.modelCalls.length).toBe(calls);
});
