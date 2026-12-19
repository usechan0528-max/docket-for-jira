import { describe, expect, it } from "vitest";
import { SharedAnalysis, type RoleVersion, type Snapshot } from "../src/domain/facts";

const ROLES: readonly RoleVersion[] = [
  { role: "PM", rules: "r1", instructions: "i1", model: "m1" },
  { role: "QA", rules: "r1", instructions: "i1", model: "m1" },
  { role: "Security", rules: "r1", instructions: "i1", model: "m1" },
  { role: "Reporter", rules: "r1", instructions: "i1", model: "m1" },
  { role: "Risk", rules: "r1", instructions: "i1", model: "m1" },
];

function makeSnapshot(
  issueIndex: number,
  overrides: Partial<Snapshot> = {}
): Snapshot {
  return {
    installationId: "inst-finish",
    area: "project",
    scopeId: "10420",
    projectId: "10420",
    visibilityKey: "acl-public-v1",
    issueId: `REL-${1000 + issueIndex}`,
    revision: "rev-1",
    complete: true,
    ...overrides,
  };
}

interface FactPayload {
  issueId: string;
  visibilityKey: string;
  area: "personal" | "project";
  revision: string;
}

interface DecisionPayload {
  issueId: string;
  visibilityKey: string;
  area: "personal" | "project";
  revision: string;
  role: string;
}

function createHarness() {
  let preprocessCalls = 0;
  let inferCalls = 0;
  const engine = new SharedAnalysis<FactPayload, DecisionPayload>({
    allow: async () => true,
    preprocess: async (s) => {
      preprocessCalls++;
      return {
        issueId: s.issueId,
        visibilityKey: s.visibilityKey,
        area: s.area,
        revision: s.revision,
      };
    },
    decide: (facts, role) => ({
      issueId: facts.issueId,
      visibilityKey: facts.visibilityKey,
      area: facts.area,
      revision: facts.revision,
      role: role.role,
    }),
    infer: async () => {
      inferCalls++;
      throw new Error("unexpected inference");
    },
  });
  return {
    engine,
    getPreprocessCalls: () => preprocessCalls,
    getInferCalls: () => inferCalls,
  };
}

describe("finish-local cache integrity (SharedAnalysis)", () => {
  for (const count of [2047, 2048, 2049, 5000]) {
    it(`preserves all returned results for ${count} simultaneous issues with zero cache-induced nulls`, async () => {
      const { engine, getPreprocessCalls, getInferCalls } = createHarness();
      const snapshots = Array.from({ length: count }, (_, i) => makeSnapshot(i));

      const heapBefore = process.memoryUsage().heapUsed;
      const results = await Promise.all(
        snapshots.map((s) => engine.evaluate(s, ROLES, 1_700_000_000_000))
      );
      const heapAfter = process.memoryUsage().heapUsed;

      const nullCount = results.filter((r) => r === null).length;
      expect(nullCount).toBe(0);
      expect(getPreprocessCalls()).toBe(count);
      expect(getInferCalls()).toBe(0);
      expect(Number.isFinite(heapAfter - heapBefore)).toBe(true);

      for (let i = 0; i < count; i++) {
        const res = results[i];
        expect(res).not.toBeNull();
        expect(res).toHaveLength(ROLES.length);
        for (let r = 0; r < ROLES.length; r++) {
          expect(res![r]!.role).toBe(ROLES[r]!.role);
          expect(res![r]!.value.issueId).toBe(snapshots[i]!.issueId);
          expect(res![r]!.value.visibilityKey).toBe("acl-public-v1");
          expect(res![r]!.value.revision).toBe("rev-1");
        }
      }

      // Verify idle retention cap (2048): oldest is evicted when count > 2048, newest remains cached.
      const beforeRecheck = getPreprocessCalls();
      await engine.evaluate(snapshots[count - 1]!, ROLES, 1_700_000_000_000);
      expect(getPreprocessCalls()).toBe(beforeRecheck);

      await engine.evaluate(snapshots[0]!, ROLES, 1_700_000_000_000);
      if (count > 2048) {
        expect(getPreprocessCalls()).toBe(beforeRecheck + 1);
      } else {
        expect(getPreprocessCalls()).toBe(beforeRecheck);
      }
    });
  }

  it("coalesces concurrent duplicate requests without cross-identity corruption", async () => {
    const { engine, getPreprocessCalls } = createHarness();
    const unique = Array.from({ length: 250 }, (_, i) => makeSnapshot(i));
    // 4x duplicate requests per issue = 1,000 concurrent evaluations
    const batch = [...unique, ...unique, ...unique, ...unique];

    const results = await Promise.all(
      batch.map((s) => engine.evaluate(s, ROLES, 1_700_000_000_000))
    );

    expect(results.filter((r) => r === null)).toHaveLength(0);
    expect(getPreprocessCalls()).toBe(250);

    for (let i = 0; i < batch.length; i++) {
      const expectedIssueId = batch[i]!.issueId;
      expect(results[i]!.every((entry) => entry.value.issueId === expectedIssueId)).toBe(true);
    }
  });

  it("isolates multiple permission scopes and personal vs project areas with zero cross-scope reuse", async () => {
    const { engine, getPreprocessCalls } = createHarness();
    const projectPublic = makeSnapshot(1, { area: "project", scopeId: "10420", visibilityKey: "acl-public" });
    const projectAdmin = makeSnapshot(1, { area: "project", scopeId: "10420", visibilityKey: "acl-admin" });
    const personalUserA = makeSnapshot(1, { area: "personal", scopeId: "acct-a", visibilityKey: "acl-user-a" });
    const personalUserB = makeSnapshot(1, { area: "personal", scopeId: "acct-b", visibilityKey: "acl-user-b" });

    const [rPub, rAdm, rA, rB] = await Promise.all([
      engine.evaluate(projectPublic, ROLES, 1000),
      engine.evaluate(projectAdmin, ROLES, 1000),
      engine.evaluate(personalUserA, ROLES, 1000),
      engine.evaluate(personalUserB, ROLES, 1000),
    ]);

    expect(getPreprocessCalls()).toBe(4);
    expect(rPub!.every((x) => x.value.visibilityKey === "acl-public" && x.value.area === "project")).toBe(true);
    expect(rAdm!.every((x) => x.value.visibilityKey === "acl-admin" && x.value.area === "project")).toBe(true);
    expect(rA!.every((x) => x.value.visibilityKey === "acl-user-a" && x.value.area === "personal")).toBe(true);
    expect(rB!.every((x) => x.value.visibilityKey === "acl-user-b" && x.value.area === "personal")).toBe(true);
  });

  it("differentiates legitimate access denial from cache-induced result loss when visibility changes mid-flight", async () => {
    const allowedSet = new Set<string>(["REL-1000", "REL-1001", "REL-1002"]);
    let releaseRevoked!: () => void;
    const waitRevoked = new Promise<void>((resolve) => {
      releaseRevoked = resolve;
    });
    let startedRevoked!: () => void;
    const revokedStarted = new Promise<void>((resolve) => {
      startedRevoked = resolve;
    });

    const engine = new SharedAnalysis<FactPayload, DecisionPayload>({
      allow: async (s) => allowedSet.has(s.issueId),
      preprocess: async (s) => {
        if (s.issueId === "REL-1001") {
          startedRevoked();
          await waitRevoked;
        }
        return {
          issueId: s.issueId,
          visibilityKey: s.visibilityKey,
          area: s.area,
          revision: s.revision,
        };
      },
      decide: (facts, role) => ({ ...facts, role: role.role }),
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });

    const s0 = makeSnapshot(0);
    const s1 = makeSnapshot(1);
    const s2 = makeSnapshot(2);
    const sDeniedUpfront = makeSnapshot(3); // not in allowedSet

    const p1 = engine.evaluate(s1, ROLES, 1000);
    await revokedStarted;
    // Revoke access to REL-1001 while preprocessing is in flight
    allowedSet.delete("REL-1001");
    releaseRevoked();

    const [r0, r1, r2, r3] = await Promise.all([
      engine.evaluate(s0, ROLES, 1000),
      p1,
      engine.evaluate(s2, ROLES, 1000),
      engine.evaluate(sDeniedUpfront, ROLES, 1000),
    ]);

    expect(r0).not.toBeNull();
    expect(r0![0]!.value.issueId).toBe("REL-1000");
    expect(r2).not.toBeNull();
    expect(r2![0]!.value.issueId).toBe("REL-1002");

    // Legitimate access denials return null with zero unauthorized results
    expect(r1).toBeNull();
    expect(r3).toBeNull();
  });

  it("rejects explicit invalidation mid-flight and allows clean replacement", async () => {
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    let calls = 0;
    const engine = new SharedAnalysis<FactPayload, DecisionPayload>({
      allow: async () => true,
      preprocess: async (s) => {
        const attempt = ++calls;
        if (attempt === 1) {
          markStarted();
          await oldGate;
        }
        return {
          issueId: s.issueId,
          visibilityKey: s.visibilityKey,
          area: s.area,
          revision: `${s.revision}-call-${attempt}`,
        };
      },
      decide: (facts, role) => ({ ...facts, role: role.role }),
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });

    const s = makeSnapshot(10);
    const pendingOld = engine.evaluate(s, ROLES, 1000);
    await started;

    engine.invalidate(s);
    const fresh = await engine.evaluate(s, ROLES, 1000);
    releaseOld();

    expect(await pendingOld).toBeNull();
    expect(fresh).not.toBeNull();
    expect(fresh!.every((r) => r.value.revision === "rev-1-call-2")).toBe(true);
    expect(calls).toBe(2);
  });

  it("replaces a pending revision cleanly when a newer revision arrives mid-flight", async () => {
    let releaseV1!: () => void;
    const v1Gate = new Promise<void>((resolve) => {
      releaseV1 = resolve;
    });
    let markV1Started!: () => void;
    const v1Started = new Promise<void>((resolve) => {
      markV1Started = resolve;
    });

    let calls = 0;
    const engine = new SharedAnalysis<FactPayload, DecisionPayload>({
      allow: async () => true,
      preprocess: async (s) => {
        calls++;
        if (s.revision === "rev-1") {
          markV1Started();
          await v1Gate;
        }
        return {
          issueId: s.issueId,
          visibilityKey: s.visibilityKey,
          area: s.area,
          revision: s.revision,
        };
      },
      decide: (facts, role) => ({ ...facts, role: role.role }),
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });

    const v1 = makeSnapshot(20, { revision: "rev-1" });
    const v2 = makeSnapshot(20, { revision: "rev-2" });

    const pV1 = engine.evaluate(v1, ROLES, 1000);
    await v1Started;

    const rV2 = await engine.evaluate(v2, ROLES, 1000);
    releaseV1();
    const rV1 = await pV1;

    expect(rV1).toBeNull();
    expect(rV2).not.toBeNull();
    expect(rV2!.every((r) => r.value.revision === "rev-2")).toBe(true);

    // Cached v2 hit does not trigger another preprocess
    const rV2Cached = await engine.evaluate(v2, ROLES, 1000);
    expect(rV2Cached).toEqual(rV2);
    expect(calls).toBe(2);
  });

  it("recovers cleanly after a preprocessing failure without poisoning the cache", async () => {
    let attempts = 0;
    const engine = new SharedAnalysis<FactPayload, DecisionPayload>({
      allow: async () => true,
      preprocess: async (s) => {
        attempts++;
        if (attempts === 1) {
          throw new Error("transient jira read failure");
        }
        return {
          issueId: s.issueId,
          visibilityKey: s.visibilityKey,
          area: s.area,
          revision: s.revision,
        };
      },
      decide: (facts, role) => ({ ...facts, role: role.role }),
      infer: async () => {
        throw new Error("unexpected inference");
      },
    });

    const s = makeSnapshot(30);
    const failed = await engine.evaluate(s, ROLES, 1000);
    expect(failed).toBeNull();

    const recovered = await engine.evaluate(s, ROLES, 1000);
    expect(recovered).not.toBeNull();
    expect(recovered!.every((r) => r.value.issueId === "REL-1030")).toBe(true);
    expect(attempts).toBe(2);

    // Subsequent call reuses recovered cache entry
    const cached = await engine.evaluate(s, ROLES, 1000);
    expect(cached).toEqual(recovered);
    expect(attempts).toBe(2);
  });
});
