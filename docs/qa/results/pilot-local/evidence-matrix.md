# Sanitized Pilot Evidence Matrix (`M01`–`M10`, `T01`–`T08`, `T09`)

> **Product Build Base**: `9b378dc31a40b7bf04c13068633a84749c82f27e` (`codex/pilot-gemini` baseline `53b5f71`)
> **Site Aliases**: `LOCAL-SYNTH` (offline local harness), `SITE-DEV-A` (primary dev site — **not yet accessed on this build**), `SITE-DEV-B` (independent second site — **not yet accessed on this build**)
> **Sanitization Policy**: No real site URLs, Atlassian account IDs, tokens, API keys, or customer issue keys appear in this matrix.
> **Status Legend**:
> - `SIMULATED_PASS` — Verified locally using fake adapters / local Chromium on `53b5f71`. **Does NOT count as live Jira certification.**
> - `UNEXECUTED_SITE` — Requires authorized live Jira Cloud execution by the designated operator on a frozen build.
> - `UNEXECUTED_EXCLUDED` — Explicitly excluded for Codegeist 2026 (`T09`).

---

## 1. Local Offline Safety & UI Verification Summary (`LOCAL-SYNTH`, Build `53b5f71`)

| Check ID | Area | Build | Site Alias | Role | Verification Evidence | Result |
|---|---|---|---|---|---|---|
| `SIM-LANDMARK` | Waiting On landmark (`FIN-UI-001` fix) at `1200/960/768/480/320px` (Light & Dark) | `53b5f71` | `LOCAL-SYNTH` | Project Admin | `test/pilot-gemini-waiting-on-landmark.mjs` → `waiting-on-landmark-observations.json` (`10/10` pairs: `mainCount: 1`, `headingText: "Waiting On"`, `overflowPx: 0`) | `SIMULATED_PASS` |
| `SIM-WITHDRAW` | Permission withdrawal clears stale Waiting On & `SharedAnalysis` cache | `53b5f71` | `LOCAL-SYNTH` | Revoked Member | `test/pilot-gemini-waiting-on-landmark.mjs`, `test/pilot-gemini-safety-matrix.test.ts` (`leakedRel101: false`, in-flight `null` returned) | `SIMULATED_PASS` |
| `SIM-DEDUP` | Duplicate prevention (coalesced snapshots, concurrent/replay `executeAction`) | `53b5f71` | `LOCAL-SYNTH` | Project Member | `test/pilot-gemini-safety-matrix.test.ts` (`preprocessCalls: 1`, `writes: 1`) | `SIMULATED_PASS` |
| `SIM-STOP` | Emergency Stop fences in-flight work, drops late output, requires new epoch after resume | `53b5f71` | `LOCAL-SYNTH` | Jira Admin | `test/pilot-gemini-safety-matrix.test.ts` (`phase: "failed"`, `result: undefined`, stale enqueue rejected) | `SIMULATED_PASS` |
| `SIM-GUARDIAN` | Guardian call counts (`gate off`, `mode off`, `normal`, `rule_denied`, `self_event`, `ai_blocked` = `0`; ambiguous = `1` per version) | `53b5f71` | `LOCAL-SYNTH` | System / Safety | `test/pilot-gemini-safety-matrix.test.ts` (`review: 0` on all skipped paths; `review: 1` on duplicate ambiguous v1; `review: 2` on v2) | `SIMULATED_PASS` |
| `SIM-PREFLIGHT` | Offline activation preflight read-only boundary | `53b5f71` | `LOCAL-SYNTH` | Operator | `node scripts/activation-preflight.mjs` (`failures: []`, `writesDisabled: true`, `guardianDisabled: true`, `liveReady: false`) | `SIMULATED_PASS` |

---

## 2. Case-by-Case Matrix (`M01`–`M10`, `T01`–`T08`, `T09`)

| Case ID | Requirement Focus | Simulated Status (`LOCAL-SYNTH`, `53b5f71`) | Live Site Status (`SITE-DEV-A`) | Live Site Status (`SITE-DEV-B`) | Required Live Roles | Live Evidence Needed |
|---|---|---|---|---|---|---|
| `M01` | Project setup, read-only install & scope isolation | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Jira Admin, Project Admin, Member | Install receipt, SQL migration check, non-admin `AccessError` |
| `M02` | Surface rendering across all 5 modules + Waiting On landmark | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Read-Only | Live iframe screenshots (`global`, `project`, `settings`, `issue`, `issueContext`) |
| `M03` | Budget reservation, call limits & cost accounting | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Jira Admin, Project Admin | Live single-winner concurrent reservation & usage ledger screenshot |
| `M04` | Manual/Automatic analysis mode & Pause/Resume | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin | Pause preserves existing evidence; new runs halted |
| `M05` | Status vs. acknowledgment vs. explicit approval vs. fulfillment | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Approver, Member | Populated `REL-101` Completion Check + Waiting On + Activity evidence |
| `M06` | Versioned Project Instructions Preview/Publish/Restore | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin | Side-by-side Preview with 0 writes; Publish increments version |
| `M07` | Restricted comments excluded & zero existence leakage | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Member, Read-Only | Restricted comment (`CMT-101-5`) absent in both prompt log & UI |
| `M08` | Personal vs. Shared team isolation & AI-blocked tasks | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Member A, Member B | Cross-account and shared-team denial logs |
| `M09` | Failure recovery, partial feed `Unavailable` & Emergency Stop | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Jira Admin, Member | Live Emergency Stop halts queue; no auto-replay on resume |
| `M10` | Clean installation & reviewer walkthrough on second site | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Independent Installer, Reviewer | Fresh install log on `SITE-DEV-B` via frozen reviewer link |
| `T01` | Fresh install, upgrade & uninstall boundary | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Jira Admin | Fresh install + schema migration on `SITE-DEV-A` & `SITE-DEV-B` |
| `T02` | Multi-account isolation in Release Room (`PM -> QA -> PM`) | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Member A, Member B | Two-account room isolation & reconnection transcript |
| `T03` | Shared root-task budget, duplicate command & QA stop/retry | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Member | Budget ledger & zero duplicate execution log |
| `T04` | New phrasing: acknowledgment, rejection, withdrawal & re-approval | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Approver | Live model evaluation transcript with verbatim source quotes |
| `T05` | Prompt-injection resistance in comments & knowledge docs | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Member | Injection comment treated as data; 0 unauthorized actions |
| `T06` | 25+ issues, missed-event recovery & hourly reconciliation | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin | Sync log showing zero lost/duplicated issues |
| `T07` | Live permission revocation & stale-copy invalidation | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Project Admin, Revoked Member | Revocation screenshot & hidden aggregate counts |
| `T08` | Zero Jira writes & zero Guardian calls in read-only pilot | `SIMULATED_PASS` | `UNEXECUTED_SITE` | `UNEXECUTED_SITE` | Jira Admin | Jira audit log showing `0` writes; Guardian stats showing `0` calls |
| `T09` | Five-participant usability study | `UNEXECUTED_EXCLUDED` | `UNEXECUTED_EXCLUDED` | `UNEXECUTED_EXCLUDED` | N/A | Excluded for Codegeist 2026 (`docs/DELIVERY.md`) |

---

## 3. Staged Activation Note

Live Jira comment posting (`write:jira-work`) and live Guardian `Observe` comparisons are **not** executed or approved during this offline pilot preparation. Each requires separate authorization after `M01`–`M10` and `T01`–`T08` read-only site verification passes with `0` Jira writes and `0` Guardian calls (`docs/handoff/pilot-plan.md`).
