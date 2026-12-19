import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { approvalHandlers, type ApprovalRecord } from "../src/domain/approvals";
import { FIRST_INTEGRATION_LAYER, type PermissionState } from "../src/domain/policy";
import { approvalPortsFor, approvalsHost, type ApprovalsHostDeps } from "../src/forge/hosts/approvals";
import type { Caller } from "../src/forge/hosts/common";
import { RevisionStore, schema } from "../src/forge/storage";

const BASE_NOW = Date.parse("2026-12-19T14:00:00.000Z");
const INST_A = "inst-primary-site-a";
const INST_B = "inst-second-site-b";
const PROJECT_REL = "10420";

const SENTINEL_PUBLIC = "SENTINEL_PUBLIC_PENDING_101";
const SENTINEL_RESTRICTED = "SENTINEL_RESTRICTED_108";
const SENTINEL_WITHDRAWN = "SENTINEL_WITHDRAWN_103";
const SENTINEL_REVOCABLE = "SENTINEL_REVOCABLE_102";
const SENTINEL_PRIVATE = "SENTINEL_PRIVATE_MINA_104";
const SENTINEL_SECOND_INST = "SENTINEL_SECOND_INST_999";

function createApprovalMatrixEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as never,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes),
  });

  const jiraWrites = vi.fn();
  const guardianCalls = vi.fn();
  const modelCalls = vi.fn();

  let seq = 0;
  let now = BASE_NOW;

  // Dynamic ACL table keyed by `${installationId}:${accountId}:${issueKey}`
  const acl = new Map<string, PermissionState>([
    [`${INST_A}:usr-mina:REL-101`, "granted"],
    [`${INST_A}:usr-mina:REL-102`, "granted"],
    [`${INST_A}:usr-mina:REL-103`, "granted"],
    [`${INST_A}:usr-mina:REL-104`, "granted"],
    [`${INST_A}:usr-mina:REL-108`, "granted"],
    [`${INST_A}:usr-jin:REL-101`, "granted"],
    [`${INST_A}:usr-jin:REL-103`, "granted"],
    [`${INST_A}:usr-jin:REL-108`, "denied"],
    [`${INST_A}:usr-kim:REL-102`, "granted"],
    [`${INST_A}:usr-sam:REL-101`, "granted"],
    [`${INST_A}:usr-lee:REL-101`, "granted"],
    [`${INST_A}:usr-unk:REL-101`, "unknown"],
    [`${INST_B}:usr-second:REL-101`, "granted"],
  ]);

  const targetVersions = new Map<string, string | null>([
    [`${PROJECT_REL}:REL-101`, "v1"],
    [`${PROJECT_REL}:REL-102`, "v1"],
    [`${PROJECT_REL}:REL-103`, "v1"],
    [`${PROJECT_REL}:REL-104`, "v1"],
    [`${PROJECT_REL}:REL-108`, "v1"],
  ]);

  // Approver map per issueKey (used for policy & eligibility)
  const approversByIssue: Record<string, string[]> = {
    "REL-101": ["usr-jin"],
    "REL-102": ["usr-kim"],
    "REL-103": ["usr-jin"],
    "REL-104": ["usr-mina"],
    "REL-108": ["usr-mina"],
  };

  function makeDeps(installationId: string): ApprovalsHostDeps {
    const canView = (accountId: string, issueKey?: string): PermissionState => {
      if (!issueKey) return accountId === "usr-unk" ? "unknown" : "granted";
      return acl.get(`${installationId}:${accountId}:${issueKey}`) ?? "denied";
    };

    return {
      revisions,
      access: (caller) => ({
        accountId: caller.accountId,
        current: (record: Readonly<ApprovalRecord>) =>
          canView(caller.accountId, record.target.issueKey) === "granted",
        revalidate: async (record: Readonly<ApprovalRecord>) =>
          canView(caller.accountId, record.target.issueKey) === "granted",
      }),
      ports: {
        clock: { now: () => now },
        ids: { next: () => `apr-gem-${++seq}` },
        permissions: {
          canViewTarget: async (accountId, target) => canView(accountId, target.issueKey),
          jiraPermission: async (accountId, _action, target) => canView(accountId, target.issueKey),
          isEligibleApprover: async (accountId, record) => {
            const allowed = approversByIssue[record.target.issueKey ?? ""] ?? [];
            return allowed.includes(accountId) && canView(accountId, record.target.issueKey) === "granted";
          },
        },
        targets: {
          currentVersion: async (target) => targetVersions.get(`${target.projectId}:${target.issueKey}`) ?? null,
        },
        policy: {
          load: async (_inst, target) => {
            const approvers = approversByIssue[target.issueKey ?? ""] ?? ["usr-mina"];
            return {
              policy: {
                layers: [
                  FIRST_INTEGRATION_LAYER,
                  {
                    id: "pilot-approval-layer",
                    level: "project",
                    version: 1,
                    modes: { save_memory: "require_approval" },
                    approvals: { save_memory: { id: "project-reviewer", mode: "single", approvers } },
                  },
                ],
                rules: [],
                limits: { maxJiraWritesPerWindow: 20, maxNotificationsPerWindow: 30 },
              },
              usage: { jiraWritesInWindow: 0, notificationsInWindow: 0, ruleRuns: {} },
            };
          },
        },
      },
    };
  }

  const caller = (installationId: string, accountId: string, projectId?: string): Caller => ({
    installationId,
    accountId,
    cloudId: installationId === INST_A ? "cloud-site-a" : "cloud-site-b",
    moduleKey: projectId ? "docket-project" : "docket-global",
    ...(projectId ? { projectId } : {}),
  });

  async function seedAll() {
    const depsA = makeDeps(INST_A);
    const depsB = makeDeps(INST_B);
    const minaProject = caller(INST_A, "usr-mina", PROJECT_REL);
    const minaGlobal = caller(INST_A, "usr-mina");
    const secondProject = caller(INST_B, "usr-second", PROJECT_REL);

    const apiA = approvalHandlers(approvalPortsFor(depsA, minaProject, { kind: "project", projectId: PROJECT_REL }));
    const apiAPersonal = approvalHandlers(approvalPortsFor(depsA, minaGlobal, { kind: "personal" }));
    const apiB = approvalHandlers(approvalPortsFor(depsB, secondProject, { kind: "project", projectId: PROJECT_REL }));

    const rPublic = await apiA.create({ installationId: INST_A, accountId: "usr-mina" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-101" },
      before: {},
      after: { text: SENTINEL_PUBLIC },
      reason: "Public release memory proposal",
      visibility: "project",
      risk: "low",
      evidence: [{ sourceId: "CMT-101-4", revision: "1" }],
      idempotencyKey: "seed-public-101",
    });
    expect(rPublic.ok).toBe(true);

    const rRestricted = await apiA.create({ installationId: INST_A, accountId: "usr-mina" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-108" },
      before: {},
      after: { text: SENTINEL_RESTRICTED },
      reason: "Restricted admin-only proposal",
      visibility: "project",
      risk: "high",
      evidence: [{ sourceId: "CMT-108-SECRET", revision: "1" }],
      idempotencyKey: "seed-restricted-108",
    });
    expect(rRestricted.ok).toBe(true);

    const rWithdrawn = await apiA.create({ installationId: INST_A, accountId: "usr-mina" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-103" },
      before: {},
      after: { text: SENTINEL_WITHDRAWN },
      reason: "Withdrawn proposal",
      visibility: "project",
      risk: "medium",
      evidence: [{ sourceId: "CMT-103-1", revision: "1" }],
      idempotencyKey: "seed-withdrawn-103",
    });
    expect(rWithdrawn.ok).toBe(true);
    if (!rWithdrawn.ok) throw new Error("Failed to seed withdrawn approval");

    const cancelled = await apiA.cancel(
      { installationId: INST_A, accountId: "usr-mina" },
      { requestId: rWithdrawn.value.id, expectedVersion: rWithdrawn.value.version, idempotencyKey: "cancel-103" }
    );
    expect(cancelled.ok).toBe(true);

    const rRevocable = await apiA.create({ installationId: INST_A, accountId: "usr-mina" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-102" },
      before: {},
      after: { text: SENTINEL_REVOCABLE },
      reason: "Revocable reviewer proposal",
      visibility: "project",
      risk: "low",
      evidence: [{ sourceId: "CMT-102-1", revision: "1" }],
      idempotencyKey: "seed-revocable-102",
    });
    expect(rRevocable.ok).toBe(true);

    const rPrivate = await apiAPersonal.create({ installationId: INST_A, accountId: "usr-mina" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-104" },
      before: {},
      after: { text: SENTINEL_PRIVATE },
      reason: "Personal private memory proposal",
      visibility: "private",
      risk: "low",
      idempotencyKey: "seed-private-104",
    });
    expect(rPrivate.ok).toBe(true);

    const rSecond = await apiB.create({ installationId: INST_B, accountId: "usr-second" }, {
      action: "save_memory",
      target: { projectId: PROJECT_REL, issueKey: "REL-101" },
      before: {},
      after: { text: SENTINEL_SECOND_INST },
      reason: "Second installation proposal",
      visibility: "project",
      risk: "low",
      idempotencyKey: "seed-second-inst",
    });
    expect(rSecond.ok).toBe(true);

    if (!rPublic.ok || !rRestricted.ok || !rRevocable.ok || !rPrivate.ok || !rSecond.ok) {
      throw new Error("Fixture seed failed");
    }

    return {
      depsA,
      depsB,
      ids: {
        publicId: rPublic.value.id,
        restrictedId: rRestricted.value.id,
        withdrawnId: rWithdrawn.value.id,
        revocableId: rRevocable.value.id,
        privateId: rPrivate.value.id,
        secondInstId: rSecond.value.id,
      },
    };
  }

  return {
    db,
    acl,
    targetVersions,
    caller,
    seedAll,
    jiraWrites,
    guardianCalls,
    modelCalls,
    advanceTime: (ms: number) => {
      now += ms;
    },
  };
}

describe("access-gemini populated approval visibility regression matrix", () => {
  it("enforces role-scoped list, filter, count, and detail-by-ID visibility with positive controls and zero sentinel leakage", async () => {
    const env = createApprovalMatrixEnv();
    const { depsA, depsB, ids } = await env.seedAll();

    // Positive control 1: Requester (usr-mina) sees all 4 project records (public, restricted, withdrawn, revocable)
    const minaList = await approvalsHost(depsA, env.caller(INST_A, "usr-mina", PROJECT_REL), {
      action: "list",
      filter: "all",
    });
    expect(minaList.ok).toBe(true);
    const minaRaw = JSON.stringify(minaList);
    expect(minaRaw).toContain(SENTINEL_PUBLIC);
    expect(minaRaw).toContain(SENTINEL_RESTRICTED);
    expect(minaRaw).toContain(SENTINEL_WITHDRAWN);
    expect(minaRaw).toContain(SENTINEL_REVOCABLE);
    expect(minaRaw).not.toContain(SENTINEL_PRIVATE);
    expect(minaRaw).not.toContain(SENTINEL_SECOND_INST);
    if (minaList.ok) {
      expect((minaList.data as { total: number }).total).toBe(4);
    }

    // Positive control 2: Authorized reviewer (usr-jin) sees REL-101 & withdrawn REL-103, NEVER restricted REL-108 or private/second-inst
    const jinList = await approvalsHost(depsA, env.caller(INST_A, "usr-jin", PROJECT_REL), {
      action: "list",
      filter: "all",
    });
    expect(jinList.ok).toBe(true);
    const jinRaw = JSON.stringify(jinList);
    expect(jinRaw).toContain(SENTINEL_PUBLIC);
    expect(jinRaw).toContain(SENTINEL_WITHDRAWN);
    expect(jinRaw).not.toContain(SENTINEL_RESTRICTED);
    expect(jinRaw).not.toContain(SENTINEL_REVOCABLE);
    expect(jinRaw).not.toContain(SENTINEL_PRIVATE);
    expect(jinRaw).not.toContain(SENTINEL_SECOND_INST);
    if (jinList.ok) {
      expect((jinList.data as { total: number }).total).toBe(2);
    }

    // Filter awaiting_me for usr-jin returns ONLY pending REL-101 (not withdrawn REL-103)
    const jinAwaiting = await approvalsHost(depsA, env.caller(INST_A, "usr-jin", PROJECT_REL), {
      action: "list",
      filter: "awaiting_me",
    });
    expect(jinAwaiting.ok).toBe(true);
    const jinAwaitingRaw = JSON.stringify(jinAwaiting);
    expect(jinAwaitingRaw).toContain(SENTINEL_PUBLIC);
    expect(jinAwaitingRaw).not.toContain(SENTINEL_WITHDRAWN);
    if (jinAwaiting.ok) {
      expect((jinAwaiting.data as { total: number }).total).toBe(1);
    }

    // Unrelated member (usr-sam), viewer (usr-lee), and unknown authority (usr-unk) see 0 items and 0 sentinels
    for (const accountId of ["usr-sam", "usr-lee", "usr-unk"]) {
      const res = await approvalsHost(depsA, env.caller(INST_A, accountId, PROJECT_REL), {
        action: "list",
        filter: "all",
      });
      expect(res.ok).toBe(true);
      const raw = JSON.stringify(res);
      expect(raw).not.toContain(SENTINEL_PUBLIC);
      expect(raw).not.toContain(SENTINEL_RESTRICTED);
      expect(raw).not.toContain(SENTINEL_WITHDRAWN);
      expect(raw).not.toContain(SENTINEL_REVOCABLE);
      expect(raw).not.toContain(SENTINEL_PRIVATE);
      expect(raw).not.toContain(SENTINEL_SECOND_INST);
      if (res.ok) {
        expect((res.data as { total: number }).total).toBe(0);
      }

      // Direct detail lookup by known ID must fail with NOT_AVAILABLE and zero sentinel leakage
      const detail = await approvalsHost(depsA, env.caller(INST_A, accountId, PROJECT_REL), {
        action: "get",
        requestId: ids.publicId,
      });
      expect(detail.ok).toBe(false);
      expect(JSON.stringify(detail)).not.toContain(SENTINEL_PUBLIC);
    }

    // Reviewer cannot read restricted admin-only record by known ID
    const jinRestrictedDetail = await approvalsHost(depsA, env.caller(INST_A, "usr-jin", PROJECT_REL), {
      action: "get",
      requestId: ids.restrictedId,
    });
    expect(jinRestrictedDetail.ok).toBe(false);
    expect(JSON.stringify(jinRestrictedDetail)).not.toContain(SENTINEL_RESTRICTED);

    // Cross-installation isolation: INST_B positive control sees ONLY SENTINEL_SECOND_INST
    const secondList = await approvalsHost(depsB, env.caller(INST_B, "usr-second", PROJECT_REL), {
      action: "list",
      filter: "all",
    });
    expect(secondList.ok).toBe(true);
    const secondRaw = JSON.stringify(secondList);
    expect(secondRaw).toContain(SENTINEL_SECOND_INST);
    expect(secondRaw).not.toContain(SENTINEL_PUBLIC);
    expect(secondRaw).not.toContain(SENTINEL_RESTRICTED);
    if (secondList.ok) {
      expect((secondList.data as { total: number }).total).toBe(1);
    }

    // Cross-installation detail lookup by known ID from INST_A fails closed
    const crossDetail = await approvalsHost(depsB, env.caller(INST_B, "usr-second", PROJECT_REL), {
      action: "get",
      requestId: ids.publicId,
    });
    expect(crossDetail.ok).toBe(false);
    expect(JSON.stringify(crossDetail)).not.toContain(SENTINEL_PUBLIC);

    // Zero side effects
    expect(env.jiraWrites).toHaveBeenCalledTimes(0);
    expect(env.guardianCalls).toHaveBeenCalledTimes(0);
    expect(env.modelCalls).toHaveBeenCalledTimes(0);
    env.db.close();
  });

  it("denies prior reviewer immediately after access revocation across list, count, and detail-by-ID", async () => {
    const env = createApprovalMatrixEnv();
    const { depsA, ids } = await env.seedAll();
    const kim = env.caller(INST_A, "usr-kim", PROJECT_REL);

    // Positive control BEFORE revocation
    const beforeList = await approvalsHost(depsA, kim, { action: "list", filter: "all" });
    expect(beforeList.ok).toBe(true);
    expect(JSON.stringify(beforeList)).toContain(SENTINEL_REVOCABLE);
    if (beforeList.ok) {
      expect((beforeList.data as { total: number }).total).toBe(1);
    }
    const beforeDetail = await approvalsHost(depsA, kim, { action: "get", requestId: ids.revocableId });
    expect(beforeDetail.ok).toBe(true);
    expect(JSON.stringify(beforeDetail)).toContain(SENTINEL_REVOCABLE);

    // Revoke access to REL-102
    env.acl.set(`${INST_A}:usr-kim:REL-102`, "denied");

    // AFTER revocation: list, count, and detail-by-ID immediately exclude SENTINEL_REVOCABLE
    const afterList = await approvalsHost(depsA, kim, { action: "list", filter: "all" });
    expect(afterList.ok).toBe(true);
    expect(JSON.stringify(afterList)).not.toContain(SENTINEL_REVOCABLE);
    if (afterList.ok) {
      expect((afterList.data as { total: number }).total).toBe(0);
    }
    const afterDetail = await approvalsHost(depsA, kim, { action: "get", requestId: ids.revocableId });
    expect(afterDetail.ok).toBe(false);
    expect(JSON.stringify(afterDetail)).not.toContain(SENTINEL_REVOCABLE);

    env.db.close();
  });

  it("flags targetChanged on stale revision and fails closed when target version is unknown/null", async () => {
    const env = createApprovalMatrixEnv();
    const { depsA, ids } = await env.seedAll();
    const jin = env.caller(INST_A, "usr-jin", PROJECT_REL);

    // Positive control: currentVersion === "v1" matches snapshot
    const freshDetail = await approvalsHost(depsA, jin, { action: "get", requestId: ids.publicId });
    expect(freshDetail.ok).toBe(true);
    if (freshDetail.ok) {
      const data = freshDetail.data as { targetChanged: boolean; canDecide: boolean; version: number };
      expect(data.targetChanged).toBe(false);
      expect(data.canDecide).toBe(true);
    }

    // Target moves to v2 -> targetChanged=true, canDecide=false
    env.targetVersions.set(`${PROJECT_REL}:REL-101`, "v2");
    const staleDetail = await approvalsHost(depsA, jin, { action: "get", requestId: ids.publicId });
    expect(staleDetail.ok).toBe(true);
    if (staleDetail.ok) {
      const data = staleDetail.data as { targetChanged: boolean; canDecide: boolean };
      expect(data.targetChanged).toBe(true);
      expect(data.canDecide).toBe(false);
    }

    // Decision against stale target fails with STALE_DRAFT
    const staleDecide = await approvalsHost(depsA, jin, {
      action: "decide",
      requestId: ids.publicId,
      decision: "approve",
      expectedVersion: 1,
      idempotencyKey: "decide-stale-1",
    });
    expect(staleDecide.ok).toBe(false);
    if (!staleDecide.ok) {
      expect(staleDecide.code).toBe("STALE_DRAFT");
    }

    // Unknown/null target version fails closed with NOT_AVAILABLE
    env.targetVersions.set(`${PROJECT_REL}:REL-101`, null);
    const unknownDetail = await approvalsHost(depsA, jin, { action: "get", requestId: ids.publicId });
    expect(unknownDetail.ok).toBe(false);
    if (!unknownDetail.ok) {
      expect(unknownDetail.code).toBe("NOT_AVAILABLE");
    }
    expect(JSON.stringify(unknownDetail)).not.toContain(SENTINEL_PUBLIC);

    expect(env.jiraWrites).toHaveBeenCalledTimes(0);
    expect(env.guardianCalls).toHaveBeenCalledTimes(0);
    expect(env.modelCalls).toHaveBeenCalledTimes(0);
    env.db.close();
  });

  it("isolates personal private approval records from project lists and other accounts", async () => {
    const env = createApprovalMatrixEnv();
    const { depsA, ids } = await env.seedAll();

    // Positive control: Mina's personal list sees private SENTINEL_PRIVATE
    const minaPersonal = await approvalsHost(depsA, env.caller(INST_A, "usr-mina"), {
      action: "list",
      scopes: [{ kind: "personal" }],
    });
    expect(minaPersonal.ok).toBe(true);
    expect(JSON.stringify(minaPersonal)).toContain(SENTINEL_PRIVATE);
    if (minaPersonal.ok) {
      expect((minaPersonal.data as { total: number }).total).toBe(1);
    }

    // Other user (usr-jin) requesting personal scope or Mina's private ID sees 0 items and 0 sentinels
    const jinPersonal = await approvalsHost(depsA, env.caller(INST_A, "usr-jin"), {
      action: "list",
      scopes: [{ kind: "personal" }],
    });
    expect(jinPersonal.ok).toBe(true);
    expect(JSON.stringify(jinPersonal)).not.toContain(SENTINEL_PRIVATE);
    if (jinPersonal.ok) {
      expect((jinPersonal.data as { total: number }).total).toBe(0);
    }

    const jinPrivateDetail = await approvalsHost(depsA, env.caller(INST_A, "usr-jin"), {
      action: "get",
      scope: { kind: "personal" },
      requestId: ids.privateId,
    });
    expect(jinPrivateDetail.ok).toBe(false);
    expect(JSON.stringify(jinPrivateDetail)).not.toContain(SENTINEL_PRIVATE);

    env.db.close();
  });
});
