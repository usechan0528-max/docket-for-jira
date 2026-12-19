# Pilot-Local Independent Verification Package (`codex/pilot-gemini`)

> **Baseline Commit**: `53b5f71ef34775eb10f1e290f41b6fd1ed0a2f55` (product base `9b378dc31a40b7bf04c13068633a84749c82f27e`)
> **Owner**: Gemini (Independent Verification Preparation)
> **Strict Local-Only Notice**: All executed checks in this directory ran offline with synthetic fixtures, fake Jira/model adapters, and local Chromium (`ui/dist`). No live Jira Cloud site, Forge CLI, paid model call, or external network request was used. Simulated results are strictly separated from unexecuted site cases (`M01`–`M10`, `T01`–`T08`). `T09` remains **UNEXECUTED**.

---

## Deliverable Index

- [evidence-matrix.md](./evidence-matrix.md) — Sanitized evidence matrix by build SHA, site alias, account role, and case (`M01`–`M10`, `T01`–`T08`, `T09`)
- [evidence-matrix.json](./evidence-matrix.json) — Machine-readable companion matrix for automated rollup/audit
- [second-site-reproduction.md](./second-site-reproduction.md) — Step-by-step clean second-environment reproduction procedure (install, permissions, synthetic seed, read-only gates, staged activation, rollback)
- [waiting-on-landmark-observations.json](./waiting-on-landmark-observations.json) — Raw Chromium measurements confirming `FIN-UI-001` fix across `1200`, `960`, `768`, `480`, and `320px` (Light & Dark) plus permission withdrawal

---

## Independent Test Files Created

| File | Scope | Result |
|---|---|---|
| `test/pilot-gemini-waiting-on-landmark.mjs` | Waiting On `<main aria-labelledby="waiting-on-heading">` across 5 widths × 2 themes (`10` pairs) + permission withdrawal | **PASS** (0 overflow, 0 page errors, 0 leakage) |
| `test/pilot-gemini-safety-matrix.test.ts` | Guardian call counts (`Off`/normal/denied/self/AI-blocked = `0`, ambiguous = max `1` per version), permission withdrawal, duplicate prevention, Emergency Stop | **PASS** (5/5) |
| `scripts/activation-preflight.mjs` (existing check, executed) | Read-only manifest & gate boundary check | **PASS** (`failures: []`, `writesDisabled: true`, `guardianDisabled: true`, `liveReady: false`) |
