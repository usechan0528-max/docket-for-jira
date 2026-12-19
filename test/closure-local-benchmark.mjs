import { performance } from "node:perf_hooks";
import { SharedAnalysis } from "../dist/domain/facts.js";

const ROLES = ["QA", "PM", "Reporter", "Tech", "Risk"].map(role => ({
  role,
  instructions: "v1",
  rules: "v1",
  model: "auto"
}));

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function runScenario(issueCount, iterations = 3, scopeCount = 1) {
  const runs = [];
  for (let iter = 0; iter < iterations; iter++) {
    let preprocessCount = 0;
    let decideCount = 0;
    let inferCount = 0;

    const engine = new SharedAnalysis({
      preprocess: async s => {
        preprocessCount++;
        return { issue: s.issueId, revision: s.revision };
      },
      decide: (_facts, _role, overdue) => {
        decideCount++;
        return overdue ? "late" : "ok";
      },
      infer: async () => {
        inferCount++;
        return "inferred";
      },
      allow: async () => true
    });

    const baseIssues = Array.from({ length: issueCount }, (_, i) => ({
      installationId: "inst-bench",
      projectId: "proj-bench",
      area: "project",
      scopeId: "proj-bench",
      visibilityKey: `acl-${i % scopeCount}`,
      issueId: `ISS-${i}`,
      revision: "1",
      dueAt: 1_800_000_000_000,
      complete: true
    }));

    const memBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    await Promise.all(baseIssues.map(s => engine.evaluate(s, ROLES, 1_700_000_000_000)));
    const initialMs = performance.now() - t0;
    const afterInitial = { preprocessCount, decideCount, inferCount };

    // Unchanged repeat
    const t1 = performance.now();
    await Promise.all(baseIssues.map(s => engine.evaluate(s, ROLES, 1_700_000_000_000)));
    const unchangedMs = performance.now() - t1;
    const afterUnchanged = {
      preprocessDelta: preprocessCount - afterInitial.preprocessCount,
      decideDelta: decideCount - afterInitial.decideCount,
      inferDelta: inferCount - afterInitial.inferCount
    };

    // 1 changed issue
    const oneChanged = baseIssues.map((s, idx) => idx === 0 ? { ...s, revision: "2" } : s);
    const t2 = performance.now();
    await Promise.all(oneChanged.map(s => engine.evaluate(s, ROLES, 1_700_000_000_000)));
    const oneChangeMs = performance.now() - t2;
    const afterOne = {
      preprocessDelta: preprocessCount - afterInitial.preprocessCount - afterUnchanged.preprocessDelta,
      decideDelta: decideCount - afterInitial.decideCount - afterUnchanged.decideDelta,
      inferDelta: inferCount - afterInitial.inferCount - afterUnchanged.inferDelta
    };

    // Up to 100 changed issues
    const deltaCount = Math.min(100, issueCount);
    const manyChanged = oneChanged.map((s, idx) => idx < deltaCount ? { ...s, revision: "3" } : s);
    const t3 = performance.now();
    await Promise.all(manyChanged.map(s => engine.evaluate(s, ROLES, 1_700_000_000_000)));
    const manyChangeMs = performance.now() - t3;
    const afterMany = {
      preprocessDelta: preprocessCount - afterInitial.preprocessCount - afterUnchanged.preprocessDelta - afterOne.preprocessDelta,
      decideDelta: decideCount - afterInitial.decideCount - afterUnchanged.decideDelta - afterOne.decideDelta,
      inferDelta: inferCount - afterInitial.inferCount - afterUnchanged.inferDelta - afterOne.inferDelta
    };

    const memAfter = process.memoryUsage().heapUsed;
    runs.push({
      initialMs: Number(initialMs.toFixed(2)),
      unchangedMs: Number(unchangedMs.toFixed(2)),
      oneChangeMs: Number(oneChangeMs.toFixed(2)),
      manyChangeMs: Number(manyChangeMs.toFixed(2)),
      heapDeltaMB: Number(((memAfter - memBefore) / (1024 * 1024)).toFixed(2)),
      afterInitial,
      afterUnchanged,
      afterOne,
      afterMany
    });
  }

  return {
    issueCount,
    scopeCount,
    roles: ROLES.length,
    iterations,
    medianInitialMs: Number(median(runs.map(r => r.initialMs)).toFixed(2)),
    minInitialMs: Math.min(...runs.map(r => r.initialMs)),
    maxInitialMs: Math.max(...runs.map(r => r.initialMs)),
    medianUnchangedMs: Number(median(runs.map(r => r.unchangedMs)).toFixed(2)),
    medianOneChangeMs: Number(median(runs.map(r => r.oneChangeMs)).toFixed(2)),
    medianManyChangeMs: Number(median(runs.map(r => r.manyChangeMs)).toFixed(2)),
    medianHeapDeltaMB: Number(median(runs.map(r => r.heapDeltaMB)).toFixed(2)),
    counts: runs[0]
  };
}

const results = {
  generatedAt: new Date().toISOString(),
  environment: "local_node_deterministic_rule_only_simulation",
  realForgeMeasured: false,
  nodeVersion: process.version,
  scenarios: [
    await runScenario(100, 5, 1),
    await runScenario(1000, 5, 1),
    await runScenario(1000, 3, 5),
    await runScenario(5000, 3, 1)
  ]
};

console.log(JSON.stringify(results, null, 2));
