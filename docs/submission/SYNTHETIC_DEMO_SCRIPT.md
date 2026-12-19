# Docket for Jira — Synthetic Demo Project & Verification Script

> **Safety rule** — Never seed KAN or DD. Treat every key below as a fictional example. Substitute the assigned test project and issue keys throughout. Use authorized synthetic accounts and follow the [test data guide](../qa/LIVE_DATA.md).

## 1. Synthetic Jira Project Setup

Use an isolated test project with permission to create synthetic issues. Preserve all previous QA fixtures.

- **Synthetic Project**: `KAN` (`Payments Release Sandbox`)
- **Synthetic Roles**:
  - `Mina Park` — Project Admin (owns Personal Workspace, configures Project Settings & Shared AI Team participant grants)
  - `Jin Kim` — QA Engineer / Project Member (non-admin; tests access boundaries and restricted comment exclusion)

## 2. Synthetic Issues & Comments to Seed

### Issue 1: `KAN-1` — "Friday billing idempotency release gate"
- **Jira Status**: `Done` (intentionally marked `Done` while a key QA approval remains open)
- **Description**: `Deploy payment webhook retry fix and verify staging rollback checklist before Friday 09:00 KST.`
- **Public Comment 1 (by Mina)** — Use a Jira mention for Jin. Ask only for approval. `@Jin Kim please approve the Friday release.`
- **Public Comment 2 (by Jin — long bilingual quote)**: `결제 배포(KAN-1) 전 QA 회귀 검증 및 롤백 시나리오 최종 점검 — Verified billing idempotency, webhook retry backoff, and staging rollback checklist before Friday 09:00 KST cutoff.`
- **Restricted Comment 3 (Role: Administrators)**: `INTERNAL_ADMIN_ONLY_BUDGET_NOTE: Never surface in shared team summaries, Knowledge search, or non-admin views.`

After checking the initial state, use these separate replies from Jin in order. Wait for the panel and project page to agree after each reply. Keep the Jira status unchanged.

1. `I will review the Friday release tomorrow.` The approval remains outstanding.
2. `I approve the Friday release.` Verify the responder and quotation before showing fulfilment.
3. `I withdraw my approval of the Friday release.` Verify that the decision moves to review and the prior draft is unavailable.

Record the actual result if the model or permissions prevent a step. Never present expected values as observations.

### Issue 2: `KAN-2` — "Checkout retry metrics dashboard"
- **Jira Status**: `In Progress`
- **Public Comment 1 (by Mina)**: `@Jin Kim can you review the latency chart PR today?`
- **Public Comment 2 (by Jin)**: `Reviewed and approved — latency p99 stays under 180ms. Ready to merge.`

### Issue 3: `KAN-99` — "Admin-only security audit item" (Issue Security Level: Administrators)
- **Purpose**: Confirm non-admin (`Jin`) never sees `KAN-99` in Project Overview counts, Waiting On, Risks, Reports, or Knowledge citations.

## 3. Step-by-Step Verification Walkthrough & Expected Results

| Step | Entry Point | Role | Action | Expected Result |
|---|---|---|---|---|
| 1 | `jira:issuePanel` (`KAN-1`) | Mina | Open Completion Check at 320px width | Separates Jira status (`Done`) from Docket fulfillment (`0/1 fulfilled`), displays verbatim bilingual quote, excludes Restricted Comment 3, performs **0 Jira writes**. |
| 2 | `jira:projectSettingsPage` | Mina vs Jin | Mina toggles manual mode, enables, pauses, resumes, and restores `Off`; Jin opens Settings | Mina transitions cleanly while paused results remain visible; Jin sees safe `AccessError` with zero settings leaked. |
| 3 | `jira:projectPage` -> `Waiting On` & `Private release team` | Mina | Inspect `Waiting On` and open `Release Review Team` (`PM -> QA -> PM`) | `KAN-1` waits on `Jin`; `KAN-2` is fulfilled; private release room stays isolated from shared project channels; missing model grant holds cleanly without silent fallback. |
| 4 | `jira:globalPage` -> `Studio` | Mina | Create/publish/deploy a team, preview in Playground, check channel status & participant grants | Playground performs 0 operational writes / 0 delegations / 0 memory writes; `Check channels` reports sync status and warns to retry any interrupted revocation before restoring channels. |
| 5 | `jira:globalPage` -> `Skills` | Mina | Publish a skill and run guarded preview; trigger installation emergency stop | Runs cleanly under unified installation ledger; emergency stop immediately halts further runs (`status: "stopped"`). |
| 6 | `jira:globalPage` -> `Knowledge & Memory` | Mina | Connect Pinned Markdown doc, search bilingual quote, update doc revision and click `Verify citations`, disconnect/revoke doc, propose & delete a `/remember` item | Stale revision shows `"Stale citation. Search again."`; revoking source purges Pinned chunks & scrubs quote; `agent_common` rejects issue keys/emails; deleted memory is permanently purged; `Run without memory` hides saved memories. |
| 7 | `jira:globalPage` -> `My Tasks`, `Overview`, `Coach` | Mina | Share a private task with notes, verify Overview (`0 -> 1`), opt in to Work Insights, inspect accessible `<table class="coach-table">`, revoke task share (`1 -> 0`) and revoke consent | Private notes never leak; unavailable/partial Jira feeds display `"Unavailable"` / `"Jira evidence unavailable."` rather than `0`; revoking consent clears derived insights & blocks exports. |

## 4. Error Recovery Checks

- **Interrupted Revocation**: If a revocation fails mid-commit, retry the failed revocation first before calling channel reconciliation so revoked grants are never revived.
- **Lost Project Browse Access**: If a user loses `BROWSE_PROJECTS` on a project linked to a personal deployment, channel reconciliation fails closed without republishing stale project channels.
- **Stale / Denied UI Reset**: On access denial in Settings, Coach, or Overview, previous data and tables are immediately cleared and replaced with `AccessError` (`role="alert"`).
