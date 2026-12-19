# Local Performance & Scale Benchmark Report

Date: 2026-12-19 KST  
Baseline: `9cda95e3feebdc252c648dcbbf3cdcec2f3ed320`  
Environment: Local Node.js v26.13.0 **deterministic rule-only simulation** (no real Jira, no real Forge queues, no real AI model calls).  
Raw data: [performance.json](performance.json)  
Script: [test/closure-local-benchmark.mjs](../../../../test/closure-local-benchmark.mjs)

## Measured Results (Rule-Only Simulation)

| Issues | Scopes | Roles | Iters | Median Initial (ms) | Median Unchanged (ms) | Median 1-Change (ms) | Median 100-Change (ms) | Preprocess (init / unchg / +1 / +100) | Decide (init / unchg / +1 / +100) | Model Calls |
|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|
| 100 | 1 | 5 | 5 | 1.38 | 0.51 | 0.58 | 1.17 | 100 / 0 / 1 / 100 | 500 / 0 / 5 / 500 | 0 |
| 1,000 | 1 | 5 | 5 | 13.13 | 4.35 | 4.41 | 5.21 | 1,000 / 0 / 1 / 100 | 5,000 / 0 / 5 / 500 | 0 |
| 1,000 | 5 | 5 | 3 | 12.64 | 3.17 | 2.90 | 4.95 | 1,000 / 0 / 1 / 100 | 5,000 / 0 / 5 / 500 | 0 |
| 5,000 | 1 | 5 | 3 | 36.75 | 36.24 | 33.81 | 36.24 | 5,000 / 5,000 / 5,000 / 5,000 | 10,240 / 10,240 / 10,240 / 10,240 | 0 |

## Key Finding (`PERF-001` — Bounded Cache Eviction Above 2,048 Entries)

- Up to **1,000 concurrent issues** (1 or 5 permission scopes), `SharedAnalysis` achieves exact cache reuse (`0` extra preprocess calls on unchanged pass, `1` on single-issue change, `100` on 100-issue change) and `0` model calls.
- At **5,000 concurrent issues** in a single sweep, `src/domain/facts.ts:61` enforces a bounded FIFO cap of `2,048` entries (`if (this.entries.size > 2048) this.entries.delete(...)`). Calling `Promise.all` on 5,000 issues simultaneously triggers FIFO eviction thrashing (`2,048 × 5 = 10,240` decide calls, `5,000` full re-preprocesses on every subsequent pass).
- Because `SharedAnalysis` is documented as a *"Bounded, process-local coalescing cache"*, this is **not** a memory leak or bug in `facts.ts`; however, callers sweeping >2,048 issues should chunk batches to `<= 2,048` or persist results outside the cache.

## Scope Separation

- **Measured:** Deterministic rule-only simulation in local Node.js.
- **Not measured:** Synthetic model latency, real Forge SQL/KVS latency, real Jira API rate limits, or production memory profiles. Do not extrapolate local timings to Forge production performance.
