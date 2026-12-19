# Second-Environment Reproduction Procedure (`SITE-DEV-B`)

> **Purpose**: Clean, reproducible checklist for an independent reviewer or operator to verify Docket for Jira on a second Jira Cloud development/test site (`SITE-DEV-B`) once the pilot build SHA is frozen and live verification is explicitly approved.
> **Rule**: Never run on production customer sites, never use real customer data or credentials, and keep Jira writes (`write:jira-work`) and Guardian execution **disabled** during the initial read-only pass.

---

## 1. Preconditions (Freeze & Offline Gate)

1. Confirm the frozen integration commit SHA and verify offline gates pass:
   ```powershell
   npm.cmd run build
   node scripts/activation-preflight.mjs
   ```
   Required output: `failures: []`, `writesDisabled: true`, `guardianDisabled: true`, `liveReady: false`.
2. Prepare a clean second Jira Cloud test site (`SITE-DEV-B`) with zero prior Docket installation.
3. Prepare **four synthetic test accounts** (record only role aliases in QA logs — never real emails or account IDs):
   - `ACCT-JADMIN`: Jira Administrator (`ADMINISTER` + `BROWSE_PROJECTS`)
   - `ACCT-PADMIN`: Project Administrator on synthetic project `REL` (`ADMINISTER_PROJECTS`)
   - `ACCT-MEMBER`: Standard Project Member on `REL` (`BROWSE_PROJECTS`)
   - `ACCT-RO`: Read-Only Reviewer on `REL` (no edit/comment permissions)

## 2. Clean Installation & Read-Only Scope Check (`T01`, `M01`)

1. Install the frozen read-only build on `SITE-DEV-B` using the approved installation link.
2. Confirm requested scopes match `manifest.yml` (`read:jira-work` with `allowImpersonation: true`, `storage:app`; **no** `write:jira-work`).
3. Verify Forge SQL storage migration (`initialize-storage`) succeeds without errors.
4. Confirm `ACCT-MEMBER` opening **Project Settings → Docket** receives a safe `AccessError` with zero configuration leaked.

## 3. Seed Synthetic Data (`REL`)

1. Create fictional project `REL` (*Atlas Payments Release*) and seed `REL-101` through `REL-110` from `docs/submission-prep/gemini/demo-data/` (no real customer data).
2. Set `REL-101` status to **Done** with baseline comments `CMT-101-1` through `CMT-101-5` (`CMT-101-5` restricted to `Administrators`).
3. Configure `REL-108` with Issue Security Level `Administrators` (visible to `ACCT-PADMIN` only).

## 4. Read-Only Verification Sequence (`M02`–`M10`, `T02`–`T08`)

1. **Completion Check & Waiting On (`M02`, `M05`, `M07`)**: Open `REL-101` as `ACCT-PADMIN` and `ACCT-MEMBER`. Confirm Jira stays `Done`, Docket displays `2/3 fulfilled · 1 waiting`, `CMT-101-5` is absent for **all** users, and `REL-108` is absent from `ACCT-MEMBER` counts and lookups. Verify Waiting On landmark and zero horizontal overflow on narrow panel.
2. **Project Instructions Preview & Pause (`M04`, `M06`)**: As `ACCT-PADMIN`, edit a draft instruction, click **Preview** (0 writes), toggle **Pause** (existing results stay readable), then **Resume**.
3. **Personal vs. Shared Isolation (`M08`, `T02`)**: As `ACCT-MEMBER`, create an `AI-blocked` task in **My Tasks**. Confirm `ACCT-PADMIN` and the shared `REL` Project AI Team cannot see or query it.
4. **Revocation (`T07`)**: Remove `ACCT-MEMBER`'s browse access to `REL-101`, refresh open views, and confirm stale detail/counts clear immediately.
5. **Emergency Stop (`M09`)**: As `ACCT-JADMIN`, trigger **Emergency Stop** and verify queued work halts without auto-replaying after **Resume**.
6. **Zero Side-Effects Check (`T08`)**: Inspect Jira audit log and Guardian stats: confirm **`0` Jira writes** and **`0` Guardian model calls**.

## 5. Rollback / Stop Conditions

- Immediately halt testing and trigger **Emergency Stop** (and revert to read-only build if testing a later staged flag) upon any of:
  - Unauthorized visibility of `CMT-101-5` or `REL-108`
  - Any unconfirmed or duplicate Jira write
  - Budget overrun or double settlement
  - Failure of Emergency Stop to fence queued work
- Record every observed pass/fail/blocked item with sanitized screenshots in `evidence-matrix.json` — never mark an unexecuted case as passed. Leave `T09` as `UNEXECUTED_EXCLUDED`.
