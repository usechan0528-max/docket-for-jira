# Docket for Jira — Synthetic Demo Project & Verification Script

> **Safety Rule**: Use ONLY synthetic dummy accounts, dummy project keys (`PAY`), and fake release notes below. Never use real customer issues, real credentials, or production Jira sites.

## 1. Synthetic Jira Project Setup

Create one Jira Software project on a dedicated developer/staging site:

- **Project Key**: `PAY` (`Payments Release Sandbox`)
- **Synthetic Users**:
  - `Mina Park` — Project Admin (owns Personal Workspace + configures Project AI Team)
  - `Jin Kim` — QA Engineer / Project Member (non-admin)
  - `Alex Rivera` — Restricted Issue Observer (used to verify access revocation)

## 2. Synthetic Issues & Comments to Seed

### Issue 1: `PAY-42` — "Friday billing idempotency release gate"
- **Jira Status**: `Done` (intentionally set to `Done` while a key approval is still missing!)
- **Description**: `Deploy payment webhook retry fix and verify staging rollback checklist before Friday 09:00 KST.`
- **Public Comment 1 (by Mina)**: `@Jin Kim please approve the QA sign-off and attach the staging rollback verification link before we cut the Friday release.`
- **Public Comment 2 (by Jin — bilingual)**: `결제 배포(PAY-42) 전 QA 회귀 검증 진행 중입니다 — Staging webhook idempotency passed; rollback script check pending.`
- **Restricted Comment 3 (Role: Administrators)**: `INTERNAL_ADMIN_ONLY_BUDGET_NOTE: Do not surface in shared team summaries or non-admin searches.`

### Issue 2: `PAY-43` — "Checkout retry metrics dashboard"
- **Jira Status**: `In Progress`
- **Public Comment 1 (by Mina)**: `@Jin Kim can you review the latency chart PR today?`
- **Public Comment 2 (by Jin)**: `Reviewed and approved — latency p99 stays under 180ms. Ready to merge.`

### Issue 3: `PAY-99` — "Restricted security audit item" (Issue Security Level: Admin Only)
- **Purpose**: Verify non-admin (`Jin`) NEVER sees `PAY-99` in Project Overview counts, Waiting On, Risks, Reports, or Knowledge search.

## 3. Step-by-Step Demo Walkthrough & Expected Outputs

| Step | Entry Point | Actor | Action | Expected Result |
|---|---|---|---|---|
| 1 | `jira:issuePanel` on `PAY-42` | Mina | Open Docket Issue Panel | Shows Jira status `Done` separately from Docket fulfillment `0/1 fulfilled`, quotes Jin's exact bilingual comment, **omits** Restricted Comment 3, makes **0 Jira writes**. |
| 2 | `jira:projectPage` -> `Waiting On` | Mina | Inspect pending approvals | Lists `PAY-42` waiting on `Jin Kim` with direct quote; `PAY-43` is marked fulfilled; `PAY-99` is visible only to authorized viewers. |
| 3 | `jira:projectPage` -> `Private release team` | Mina | Open `Release Review Team` (PM + QA) and enter `PAY-42` | Runs read-only `PM -> QA -> PM` release check (or holds clearly if model access is disabled), preserves private team isolation from shared project room. |
| 4 | `jira:globalPage` -> `Studio` | Mina | Select `Project Management` or `Release Review` template -> Save draft -> Publish -> Preview in Playground -> Deploy | Playground shows simulated response with `0` operational writes, `0` real delegations, `0` memory writes; Deploy publishes scoped Messenger channels. |
| 5 | `jira:globalPage` -> `Skills` | Mina | Create or select a skill -> Publish -> Run guarded preview | Validates <= 20 steps / depth <= 3; runs under unified installation ledger (`P16`–`P19`). |
| 6 | `jira:globalPage` -> `Knowledge` & `Memory` | Mina | Connect a Markdown release note -> Search -> Propose `/remember` preference -> Approve `agent_common` (and attempt one with `PAY-42` to show identifier rejection) | Untrusted directive strings are quarantined as quotes; `agent_common` rejects issue keys/emails; disconnecting/revoking source purges Pinned chunks immediately. |
| 7 | `jira:globalPage` -> `My Tasks` -> `Overview` & `Coach` | Mina | Create a private task with private notes -> Share with personal team -> Opt in to Work Insights -> Revoke task share | My Day count transitions `0 -> 1 -> 0`; private notes never appear in Overview or Insights; Insights renders accessible `<table class="coach-table">`; revoking consent stops coaching and clears derived insights. |
| 8 | `jira:projectSettingsPage` | Jin (non-admin) | Open Agent Settings | Shows safe `AccessError` alert without exposing admin settings or stale data. |

## 4. Error & Recovery Verification

- **Emergency Stop**: Trigger installation emergency stop -> attempt a Skill or review run -> verify `stopped` state and zero further tool/model execution -> resume with updated epoch.
- **Channel Reconciliation**: If deployment and channel directory versions diverge after a transient failure, inspect recovery status and run idempotent channel reconciliation without reusing revoked assignment IDs.
