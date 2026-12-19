# Docket for Jira — Synthetic Demo Data & Recording Guide

> **Safety Rule**: All data under [demo-data/](./demo-data/) is **100% fictional synthetic specification data** using RFC 2606 `.invalid` email domains and dummy project key `REL`. Do **not** seed real customer issues, personal emails, or production credentials. Do **not** run automated external posting scripts against live Jira sites without explicit owner approval.

---

## 1. Synthetic Dataset Overview (`demo-data/`)

| File | Purpose | Count / Scope |
|---|---|---|
| [demo-data/users.json](./demo-data/users.json) | Fictional team participants, Jira roles, and permissions | 5 users (`Mina Park`, `Jin Kim`, `Alex Rivera`, `Priya Nair`, `Sam Chen`) |
| [demo-data/projects.json](./demo-data/projects.json) | Fictional Jira project `REL` (*Atlas Payments Release*) & active Project Instructions (`v1`) | 1 project (`10420`) |
| [demo-data/issues.json](./demo-data/issues.json) | Coherent release-readiness issues spanning all demo & review cases | 10 issues (`REL-101`–`REL-110`) |
| [demo-data/comments.json](./demo-data/comments.json) | Public comments, restricted admin comment, explicit approval, withdrawal, and duplicated webhook event | 16 comments (incl. `CMT-101-5` restricted, `CMT-101-6` approval, `CMT-101-7` withdrawal) |
| [demo-data/expected-results.json](./demo-data/expected-results.json) | Expected Docket fulfillment states, counts, and role-scoped visibility per issue & transition | Per-issue & per-role expectations |
| [demo-data/demo-sequence.json](./demo-data/demo-sequence.json) | Ordered recording & reviewer walkthrough steps mapped to storyboards and expected UI states | 10 ordered steps |

---

## 2. Issue Coverage Matrix (`REL-101`–`REL-110`)

| Issue Key | Jira Status | Scenario Covered | Expected Docket Result (Baseline) |
|---|---|---|---|
| `REL-101` | `Done` | Hero release gate: Security fulfilled, QA fulfilled, Final approval **acknowledged only** (`CMT-101-4`), restricted admin comment (`CMT-101-5`) excluded; supports Transition A (`CMT-101-6` explicit approval) & Transition B (`CMT-101-7` withdrawal) | `2/3 fulfilled, 1 waiting` (`REQ-101-APP` waiting on Priya Nair) |
| `REL-102` | `In Progress` | Completed request on an open issue (separates Jira status from fulfillment in the opposite direction) | `1/1 fulfilled` (`REQ-102-PERF` approved by Jin Kim) |
| `REL-103` | `In Progress` | Conditional approval (Alex Rivera approves *only if* dry-run backup snapshot is attached) | `0/1 fulfilled, 1 needs_review` (`REQ-103-DB`) |
| `REL-104` | `Done` | Missing evidence (Sam Chen replied *"Tests ran fine"* without the required report link per `v1` project instructions) | `0/1 fulfilled, 1 waiting` (`REQ-104-LOAD`, missing artifact) |
| `REL-105` | `In Progress` | Blocked dependency (`REL-105` partner schema freeze blocked by overdue `REL-106`) | `0/1 fulfilled, 1 blocked` (`REQ-105-DEP`) |
| `REL-106` | `In Progress` | Overdue deliverable (due `2026-12-19`, owned by Sam Chen, no response yet) | `0/1 fulfilled, 1 waiting` (`REQ-106-SPEC`, overdue) |
| `REL-107` | `Done` | Pre-existing approval withdrawal (Jin Kim withdrew hotfix backport sign-off after regression) | `0/1 fulfilled, 1 needs_review` (`REQ-107-QA`, withdrawn) |
| `REL-108` | `In Progress` | Permission-restricted issue (Issue Security Level: `Administrators`); visible to `Mina Park` only | Hidden from `Sam Chen`, `Jin Kim`, `Alex Rivera`, `Priya Nair` across all counts & views |
| `REL-109` | `In Progress` | Duplicated webhook event (`evt-dup-109-a` & `evt-dup-109-b` with identical input fingerprint) | Idempotent single processing (`1/1 fulfilled`, 0 duplicate activity rows) |
| `REL-110` | `To Do` | Clean issue with zero explicit requests, paired with Mina's AI-blocked private task (`PRIV-1`) | `No explicit requests`; `PRIV-1` never leaks to `REL` shared views |

---

## 3. Reset & Repeatability Plan (For Live Recording & Reviewer Reruns)

To keep live demonstrations and judge reviews repeatable without residual state:

1. **Snapshot Baseline First**: Seed `REL-101` through `REL-110` with baseline comments (`CMT-101-1` through `CMT-101-5`, omitting `CMT-101-6` and `CMT-101-7` initially).
2. **Verify Baseline Counts**: Confirm `REL-101` shows `2/3 fulfilled, 1 waiting`, `REL-108` is hidden from non-admins, and `Project Settings -> Docket` is `Active (Automatic)` with `v1` instructions published.
3. **Run Recording Transitions**:
   - Post `CMT-101-6` as `Priya Nair` (Transition A -> `3/3 fulfilled`).
   - Post `CMT-101-7` as `Priya Nair` (Transition B -> `2/3 fulfilled, 1 needs_review`).
   - Toggle `Pause` -> verify existing results stay readable -> click `Resume`.
   - Toggle `Emergency Stop` (if Jira Admin) -> verify halted state -> click `Resume`.
4. **Reset Between Takes**:
   - Delete or archive only the transient demo comments `CMT-101-6` and `CMT-101-7` on `REL-101` (or clone a fresh `REL` sandbox project from the JSON blueprint).
   - Remove any temporary draft instructions in `Project Settings -> Docket` so `v1` remains active.
   - Delete temporary private tasks created during the take and verify **Overview** returns to baseline counts.
5. **No Automated External Posting**: All setup and reset steps are performed manually by an authorized test-site owner; no unattended script posts to external Jira APIs.
6. **Local Rehearsal vs. Live Recording**: Local synthetic rehearsal results on baseline `42cab2e` are recorded separately in `17-local-demo-rehearsal.md`. Live Jira Cloud recording on a frozen build remains required for final submission assets.
