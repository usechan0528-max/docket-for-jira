// Round 4 Track B: Track B's live evidence feed wired into Track C's personal Overview and Coach
// consumer exactly as studio-host.ts does, with current permissions, incomplete project listings and
// stale approvals. Fake Jira, fake model, fake budget and SQLite only.
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { liveApprovals } from "../src/forge/action-policy";

const requestJira = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira }) },
  route: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values)
}));
import { RevisionStore } from "../src/forge/storage";
import { projectHost, type ProjectHostDeps } from "../src/forge/hosts/project";
import { approvalsHost, approvalPortsFor, type ApprovalsHostDeps } from "../src/forge/hosts/approvals";
import { personalEvidenceFeed, type EvidenceFeedDeps } from "../src/forge/hosts/evidence-feed";
import { projectEventHandler, type ProjectEventDeps } from "../src/forge/hosts/project-events";
import { approvalHandlers } from "../src/domain/approvals/index";
import { TrackCPersistentHost } from "../src/forge/track-c-host";
import type { Caller } from "../src/forge/hosts/common";
// @ts-expect-error untyped JS fixtures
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
  const targetVersion: { value: string | null; reads: number } = { value: "1", reads: 0 };
  const writes: string[] = [];
  const reader = { listIssues: (p: string, c: string | null) => jira.listIssues(p, c), getIssue: (id: string) => jira.getIssue(id) };
  const project: ProjectHostDeps = {
    revisions, interpreter: scriptedModel(SCRIPT), budget: fakeBudget(), clock: clock.now, jira: () => reader,
    permissions: {
      project: async account => ({ browse: true, admin: account === MINA }),
      issue: async (account, id) => {
        const issue = jira.issues.get(id);
        if (!issue || revoked.has(account + ":" + id)) return null;
        return { projectId: issue.projectId, issueKey: id, browse: true };
      }
    }
  };
  const events: ProjectEventDeps = {
    installationId: INSTALL, revisions, interpreter: scriptedModel(SCRIPT), budget: fakeBudget(), clock: clock.now,
    backgroundGrant: async () => ({ jira: reader })
  };
  let ids = 0;
  const approvals: ApprovalsHostDeps = {
    revisions,
    access: caller => ({ accountId: caller.accountId, current: () => true }),
    ports: {
      clock: { now: () => Date.parse(clock.now()) },
      ids: { next: () => `apr-${++ids}` },
      targets: { currentVersion: async () => { targetVersion.reads++; return targetVersion.value; } },
      permissions: {
        // The approval target is the PAY-142 issue: an approver who lost the issue cannot view it.
        canViewTarget: async (accountId: string) => revoked.has(accountId + ":" + PAY) ? "denied" : "granted",
        jiraPermission: async () => "granted", isEligibleApprover: async () => true
      },
      policy: { load: async () => ({
        policy: { layers: [layer("lead", "project", {}, { approvals: { post_comment: { id: "lead", mode: "single", approvers: [JIN] } } })],
          rules: [], limits: LIMITS },
        usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} }
      }) }
    } as unknown as ApprovalsHostDeps["ports"]
  };
  const caller = (accountId: string): Caller => ({ installationId: INSTALL, accountId, cloudId: "cloud", moduleKey: "docket-global" });
  let listing: () => Promise<string[]> = async () => [PROJECT];
  const feedDeps: EvidenceFeedDeps = { project, approvals, projects: () => listing() };
  const setListing = (next: () => Promise<string[]>) => { listing = next; };

  // Track C's consumer, wired the way studio-host.ts wires it: no caller-supplied project IDs.
  const consumer = (accountId: string) => {
    const host = new TrackCPersistentHost(revisions, { ports: {
      taskSnapshot: async () => ({ tasks: [], samples: [], fingerprint: "tasks" }),
      evidenceSnapshot: async actor => {
        if (actor.accountId !== accountId || actor.installationId !== INSTALL) return null;
        const result = await personalEvidenceFeed(feedDeps, caller(accountId));
        return result.ok ? result.data : null;
      }
    } });
    const ctx = { accountId, cloudId: "cloud", installContext: "ari:cloud:jira::site/cloud", installation: { ari: { installationId: INSTALL } } };
    return {
      async overview() {
        const { scope, actor } = (await host.resolveCaller(ctx, "personal"))!;
        const view = await host.getLiveOverview(actor, scope);
        return Object.fromEntries(view.widgets.map(w => [w.id, w])) as Record<string, any>;
      },
      async coach() {
        const { scope, actor } = (await host.resolveCaller(ctx, "personal"))!;
        await host.workspaceData.setConsent(scope as never, true);
        return (await host.getInsightsAndCoach(actor, scope)).evidenceSummary;
      }
    };
  };
  const start = async () => {
    const view = await projectHost(project, { ...caller(MINA), projectId: PROJECT, moduleKey: "docket-project" }, { action: "settings.view" }) as any;
    await projectHost(project, { ...caller(MINA), projectId: PROJECT, moduleKey: "docket-project" },
      { action: "settings.update", expectedVersion: view.data.version, enabled: true });
    await projectEventHandler(events, { type: "reconcile" });
  };
  const requestApproval = async (key: string) => {
    const api = approvalHandlers(approvalPortsFor(approvals, caller(ALEX), { kind: "project", projectId: PROJECT }));
    const made = await api.create({ installationId: INSTALL, accountId: ALEX }, {
      action: "post_comment", target: { projectId: PROJECT, issueKey: "PAY-142" }, before: { comment: null },
      after: { comment: "Please confirm" }, reason: "Ask", visibility: "project", risk: "low", idempotencyKey: key
    });
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
  };
  return { db, clock, revoked, targetVersion, writes, caller, approvals, feedDeps, setListing, consumer, start, requestApproval };
}

const feed = async (w: ReturnType<typeof world>, accountId: string) => {
  const result = await personalEvidenceFeed(w.feedDeps, w.caller(accountId));
  expect(result.ok).toBe(true);
  return (result as { data: any }).data;
};

test("C's Overview counts and resource handles follow B's feed after an issue grant is revoked", async () => {
  const w = world();
  await w.start();
  const jin = w.consumer(JIN);
  const before = await jin.overview();
  const live = await feed(w, JIN);
  expect(before.waiting_on.count).toBe(live.overview.waitingOn.length);
  expect(before.waiting_on.count).toBeGreaterThan(0);
  expect(JSON.stringify(before)).toContain(`issue:${PAY}`);

  w.revoked.add(JIN + ":" + PAY);
  const after = await jin.overview();
  const text = JSON.stringify(after);
  // No request, handle or count of the revoked issue survives in any widget.
  expect(text).not.toContain(`issue:${PAY}`);
  expect(text).not.toContain(`${PAY}/C1#`);
  expect(after.waiting_on.count).toBe((await feed(w, JIN)).overview.waitingOn.length);
  expect(after.waiting_on.count).toBeLessThan(before.waiting_on.count);
  // Mina's view of the same shared result is untouched by Jin's revocation.
  expect(JSON.stringify(await w.consumer(MINA).overview())).toContain(`issue:${PAY}`);
  expect(await jin.coach()).toEqual({ waiting: after.waiting_on.count, approvals: 0, risks: expect.any(Number) });
});

test("an incomplete or failed project listing shows Unavailable widgets, never zero", async () => {
  const w = world();
  await w.start();
  const jin = w.consumer(JIN);
  for (const listing of [
    async () => Array.from({ length: 51 }, (_, i) => String(100 + i)),
    async () => [PROJECT, "PAY"],
    async () => { throw Error("Jira project search failed"); }
  ]) {
    w.setListing(listing);
    const view = await jin.overview();
    for (const id of ["waiting_on", "approval_inbox", "top_risks", "work_status"])
      expect(view[id], id).toMatchObject({ unavailable: true, items: [], count: 0 });
    expect(await jin.coach()).toBeNull();
  }
  w.setListing(async () => [PROJECT]);
  expect((await jin.overview()).waiting_on.unavailable).toBeUndefined();
});

test("stale approvals leave the approver's feed and Overview: unreadable, retargeted or expired", async () => {
  const w = world();
  await w.start();
  const jin = w.consumer(JIN);
  const count = async () => (await jin.overview()).approval_inbox.count;
  await w.requestApproval("idem-r4-1");
  expect(await count()).toBe(1);
  expect((await feed(w, MINA)).approvals).toHaveLength(0);

  // The approver loses the issue the approval targets.
  w.revoked.add(JIN + ":" + PAY);
  expect((await feed(w, JIN)).approvals).toHaveLength(0);
  expect(await count()).toBe(0);
  w.revoked.delete(JIN + ":" + PAY);
  expect(await count()).toBe(1);

  // The issue changed after the request: the approval no longer matches what would be sent.
  // Listing it as stale writes nothing: the lapse is recorded only when someone tries to approve it.
  const rows = () => (w.db.prepare("SELECT record_key, version FROM docket_state ORDER BY record_key").all() as unknown[])
    .map(r => JSON.stringify(r));
  w.targetVersion.value = "2";
  const before = rows();
  const retargeted = (await feed(w, JIN)).approvals;
  expect(await count()).toBe(0);
  expect(rows()).toEqual(before);
  w.targetVersion.value = "1";
  expect(retargeted).toHaveLength(0);
  expect(await count()).toBe(1);

  // Past its expiry it is not pending any more.
  w.clock.set(at("10:00", "2026-12-30"));
  expect((await feed(w, JIN)).approvals).toHaveLength(0);
  expect(await count()).toBe(0);
  expect(w.writes).toEqual([]);
});

test("an unknown target version is not read as a change, and one listing reads each target once", async () => {
  const w = world();
  await w.start();
  await w.requestApproval("idem-r4-a");
  await w.requestApproval("idem-r4-b");
  const reads = w.targetVersion.reads;
  const listed = await approvalsHost(w.approvals, w.caller(JIN), {
    action: "list", scopes: [{ kind: "project", projectId: PROJECT }], filter: "awaiting_me"
  }) as { ok: boolean; data: { total: number } };
  expect(listed).toMatchObject({ ok: true, data: { total: 2 } });
  // Both approvals target PAY-142: one version read for the whole listing.
  expect(w.targetVersion.reads - reads).toBe(1);
  // A Jira read that cannot establish the version leaves the item to the access check.
  w.targetVersion.value = null;
  const feedNow = await feed(w, JIN);
  expect(feedNow.approvals).toHaveLength(2);
  expect(feedNow.complete).toBe(true);
});
test("Jira outages hide approval totals while confirmed loss of access removes only the target", async () => {
  const w = world();
  await w.start();
  await w.requestApproval("idem-r4-port");
  const live = liveApprovals(w.approvals.revisions, w.caller(JIN)).ports;
  Object.assign(w.approvals.ports.permissions, { canViewTarget: live.permissions.canViewTarget });
  Object.assign(w.approvals.ports.targets, live.targets);
  const inbox = async () => (await w.consumer(JIN).overview()).approval_inbox;
  const visible = { fields: { project: { id: PROJECT }, updated: "1" } };
  requestJira.mockImplementation(async () => Response.json(visible));
  expect((await inbox()).count).toBe(1);
  for (const status of [429, 503]) {
    requestJira.mockImplementation(async () => new Response(null, { status }));
    expect(await inbox()).toMatchObject({ unavailable: true, items: [] });
  }
  requestJira.mockImplementationOnce(async () => Response.json(visible))
    .mockImplementationOnce(async () => new Response(null, { status: 404 }));
  // A 404 during the version recheck revokes the item just like a 404 during the initial read.
  const revoked = await inbox();
  expect(revoked.unavailable).toBeUndefined();
  expect(revoked).toMatchObject({ count: 0, items: [] });
  requestJira.mockRejectedValue(Error("offline"));
  expect((await inbox()).unavailable).toBe(true);
  requestJira.mockImplementation(async () => Response.json({}));
  expect((await inbox()).unavailable).toBe(true);
  for (const status of [403, 404]) {
    requestJira.mockImplementation(async () => new Response(null, { status }));
    const hidden = await inbox();
    expect(hidden.unavailable).toBeUndefined();
    expect(hidden.count).toBe(0);
  }
  requestJira.mockImplementation(async () => Response.json(visible));
  expect((await inbox()).count).toBe(1);
  expect(w.writes).toEqual([]);
});
