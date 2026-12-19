# P01–P19 Independent Local Requirements Audit (Round 2)

Date: 2026-12-19 KST
Checkout note: Audited on worktree `74db46d` (58 commits behind required baseline `645c4dd14406e3a7952682af82942a80c79d8996`). Final integration re-check required on `645c4dd14406e3a7952682af82942a80c79d8996`.

| ID | Status | Primary Source | Fresh Local Evidence | Owner | Notes |
|---|---|---|---|---|---|
| P01 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/library/`, `src/domain/workspace/` | `test/library.test.mjs`, `test/workspace-private-tasks.test.mjs` | Claude | Personal workspace & agent templates isolated per owner |
| P02 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/forge/project/runtime.ts`, `src/forge/project/surfaces.ts` | `test/project-runtime.test.mjs`, `test/final-local-acceptance-adversarial.test.ts` (A26) | Claude | Shared project team analysis; live multi-account check pending |
| P03 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/deployments/`, `src/domain/library/` | `test/deployments.test.mjs`, `test/leadership.test.mjs` | Claude | Deployment limits, leader routing, version isolation verified |
| P04 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/runs.ts`, `src/domain/delegation.ts` | `test/runs.test.ts`, `test/final-local-safety-budget-guardian.test.ts` | Claude | Depth/deadline inheritance & cycle prevention verified |
| P05 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/access.ts`, `src/domain/workspace/access.ts` | `test/final-local-permission-privacy.test.ts`, `test/surface.test.mjs` | Codex | Fail-closed authorization; 29/30 pagination & revocation verified |
| P06 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/messenger.ts`, `src/domain/meetings.ts` | `test/messenger-browser.mjs`, `test/meetings.test.ts` | Codex | 3-column messenger & scope reset verified locally |
| P07 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/approvals/`, `src/domain/actions/` | `test/approval-inbox.test.mjs`, `test/jira-actions.test.mjs` | Codex | Copy-only release gate active in first integration (`NOT_SUPPORTED` for direct post) |
| P08 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/reports.ts`, `src/domain/coach/` | `test/insights-coach-overview.test.mjs`, `test/reports.test.ts` | Claude | Proactive reports & quiet-hours gating verified |
| P09 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/skills/` | `test/skills.test.mjs`, `test/playground.test.mjs` | Claude | 20-step / depth-3 limits & draft parameterization verified |
| P10 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/knowledge/` | `test/knowledge-memory.test.mjs` | Claude | Source citation tracking & withdrawal exclusion verified |
| P11 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/memory/memory.ts` | `test/knowledge-memory.test.mjs`, `test/final-local-permission-privacy.test.ts` | Claude | Cross-project isolation & `agent_common` identifier stripping verified |
| P12 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/workspace/my-work.ts`, `src/domain/conversion/` | `test/workspace-my-work.test.mjs`, `test/jira-conversion.test.mjs` | Codex | Single counting across views; private fields excluded from conversion |
| P13 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/workspace/private-tasks.ts`, `src/domain/workspace/access.ts` | `test/workspace-private-tasks.test.mjs`, `test/final-local-permission-privacy.test.ts` | Codex | `mode: none`, late-joining member consent, field protection verified |
| P14 | PARTIALLY_IMPLEMENTED | `src/domain/requests/evaluate.ts`, `src/forge/project/` | `test/request-engine.test.mjs`, `test/final-local-acceptance-adversarial.test.ts` | Claude | Local deterministic suite passes; `NOTE-001` (`conditional` stays `waiting`) needs spec confirmation; live model quality pending |
| P15 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/insights/`, `src/domain/coach/` | `test/insights-coach-overview.test.mjs` | Claude | Consent gating & overlap deduplication verified |
| P16 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/safety.ts`, `src/domain/runs.ts` | `test/final-local-safety-budget-guardian.test.ts`, `test/safety-center.test.mjs` | Codex | Cycles, stop epoch, duplicate dispatch, late commits blocked |
| P17 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/budget.ts`, `src/forge/project/runtime.ts` | `test/final-local-safety-budget-guardian.test.ts`, `test/final-local-acceptance-adversarial.test.ts` (A31) | Codex | Tight reservation, once-only settlement, unknown retention, UTC reset verified |
| P18 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/guardian/triage.ts`, `src/domain/guardian/guardian.ts` | `test/guardian.test.mjs`, `test/final-local-safety-budget-guardian.test.ts` | Codex | Zero calls for self/normal/denied events; isolation on repeated failure |
| P19 | IMPLEMENTED_AND_LOCALLY_VERIFIED | `src/domain/facts.ts`, `src/forge/project/runtime.ts` | `test/final-local-shared-analysis-scale.test.ts` | Claude | 1,000 issues × 5 roles: preprocess=1,000, model=0, single delta=+1 |

## Release-Gate & External Notes

- `DISABLED_BY_RELEASE_GATE`: Direct Jira comment posting (`postDraft`) intentionally returns `NOT_SUPPORTED` in copy-only integration builds (verified by A20). Not a defect.
- `BLOCKED_EXTERNAL`: Real Jira site multi-account verification, live Forge webhook/queue behavior, approved real-model quality evaluation, and optional Rovo (`A38`).
- `BLOCKED_BASELINE`: Re-running against `645c4dd14406e3a7952682af82942a80c79d8996` is blocked inside this sandbox because `.git` metadata resides outside the workspace.
