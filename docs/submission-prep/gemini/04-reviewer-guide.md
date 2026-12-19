# Docket for Jira — Reviewer Experience Guide

> **Purpose**: Practical first-time walkthrough for Codegeist judges, Atlassian reviewers, Jira administrators, and engineering leaders evaluating Docket for Jira.
> **Installation Link**: `[CONFIRM FINAL INSTALLATION URL]`
> **Final Build Version**: `[CONFIRM FINAL BUILD VERSION]`
> **Safety Rule**: Perform all review steps on a **synthetic / test Jira Cloud site** seeded with the fictional `REL` (*Atlas Payments Release*) dataset from [10-demo-data-plan.md](./10-demo-data-plan.md). None of the paths below require destructive Jira operations, issue deletion, or real customer data.

---

## 1. Choose Your Review Path

*(The durations below are internal planning options to help reviewers budget time, not official competition requirements.)*

| Path | Estimated Time | Recommended Audience | What You Will Verify |
|---|---|---|---|
| **Path A: Quick Review** | ~2 minutes | First-time judge / executive reviewer | Core problem & value: `Done` issue (`REL-101`), Completion Check vs. Jira status, acknowledgment vs. explicit approval, Waiting On, and Agent Activity. |
| **Path B: Standard Review** | ~5 minutes | Codegeist judge / Product & Engineering manager | Path A + Personal Workspace (`My Workspace`), AI Studio & zero-write Playground, My Tasks private controls, and Approval Inbox / Safety boundaries. |
| **Path C: Technical Deep Dive** | ~10 minutes | Atlassian developer / Jira admin / security reviewer | Path B + Project Settings (`Agent Settings`), instruction Preview/Publish, permission boundaries across roles, restricted comment exclusion, Knowledge stale-citation/revocation, and Emergency Stop. |

---

## 2. Role-Based Guidance (Before You Start)

Docket enforces Jira permissions server-side on every request (`api.asUser()`). Do not assume every reviewer holds Jira Administrator privileges. Use the matrix below to see what each role can test:

| Reviewer Role | Required Jira Permissions | Available Surfaces & Actions | Expected Safe Behavior on Restricted Areas |
|---|---|---|---|
| **Jira Administrator** | `ADMINISTER` + `BROWSE_PROJECTS` | All Global, Project, and Issue surfaces; installation-level **Execution Control / Emergency Stop** (`execution.control` in `docket-global`). | Does **not** gain access to other users' private tasks, personal chats, or restricted comments they cannot view in Jira. |
| **Project Administrator** | `ADMINISTER_PROJECTS` on `REL` | All Project surfaces + **Project Settings -> Docket** (`Agent Settings`: enable/pause/resume, mode, scope, versioned Project Instructions, Reviewers, shared Project AI Team). | Cannot alter another user's Personal AI Team or bypass Jira's underlying issue/comment ACLs. |
| **Project Member (Non-Admin)** | `BROWSE_PROJECTS` on `REL` | Global **My Workspace** (own personal teams/tasks), Project **Waiting On**, **Agent Activity**, **Completion Check** on accessible issues, **Private release team**. | Opening **Project Settings -> Docket** returns a safe `AccessError` with zero admin controls leaked. Admin-only issues (`REL-108`) and restricted comments (`CMT-101-5`) never appear in counts or quotes. |
| **Read-Only Reviewer** | Read-only browse access on `REL` (no edit/comment rights) | Can inspect **Completion Check** (via Issue Panel or Issue Context sidebar, or Project Page **Issue Lookup** if issue panel button is absent), **Waiting On**, **Agent Activity**, and **Overview**. | Zero Jira write actions are triggered; follow-up drafts remain copy-only / non-mutating. |

---

## 3. Path A — Two-Minute Quick Review

### Step A1: Open Docket Inside Jira on a `Done` Issue (`REL-101`)
- **Starting Location**: Jira Cloud -> Project `REL` (*Atlas Payments Release*) -> Issue `REL-101` (*Checkout webhook idempotency release gate*).
- **Required Account Role**: Any role with `BROWSE_PROJECTS` on `REL` (Project Admin, Project Member, or Read-Only Reviewer).
- **Preconditions**: Docket installed (`[CONFIRM FINAL INSTALLATION URL]`), `REL-101` seeded as Jira status `Done` with comments `CMT-101-1` through `CMT-101-5` ([10-demo-data-plan.md](./10-demo-data-plan.md)).
- **Exact Navigation**:
  1. Confirm the Jira status badge at the top of `REL-101` reads **Done**.
  2. Click **Completion Check** in the issue panel (`docket-issue`)—or expand **Docket -> Completion Check** in the right-hand issue context sidebar (`docket-issue-context`).
- **Expected Visible Result**: The Completion Check panel loads at narrow panel width (320px-safe) showing `REL-101` with **2/3 fulfilled, 1 waiting** (or current seeded state), clearly separated from Jira's `Done` status.
- **What to Notice**: Jira status is untouched; Docket explicitly labels its own fulfillment assessment and displays `"Based on shared issue content"`.
- **Value Demonstrated**: Immediately exposes unresolved obligations hidden behind a `Done` workflow status.
- **Recovery if Unavailable**: If the issue panel button is not visible for a read-only account, open **Project sidebar -> Docket** (`docket-project`) and enter `REL-101` in **Issue Lookup -> Open issue check**. If analysis displays `"Project analysis is off."`, ask a Project Admin to enable analysis in **Project Settings -> Docket** (Step C1).

### Step A2: Inspect Supporting Evidence & Distinguish Acknowledgment from Fulfillment
- **Starting Location**: `REL-101` -> **Completion Check** panel.
- **Required Account Role**: Any `BROWSE_PROJECTS` user.
- **Preconditions**: Step A1 completed.
- **Exact Navigation**:
  1. Expand the three tracked requests: `REQ-101-SEC` (Security review), `REQ-101-QA` (QA verification), and `REQ-101-APP` (Final release approval).
  2. Inspect the linked verbatim quote under each request.
- **Expected Visible Result**:
  - `REQ-101-SEC` (`fulfilled`): Quotes Alex Rivera's scan report link (`CMT-101-2`).
  - `REQ-101-QA` (`fulfilled`): Quotes Jin Kim's staging regression link (`CMT-101-3`).
  - `REQ-101-APP` (`waiting`): Quotes Priya Nair's reply (`CMT-101-4`: *"Saw the security and QA updates—looks promising, I'll review the rollback window after my 2 PM sync."*) and marks it **acknowledged, not fulfilled**.
  - Restricted comment `CMT-101-5` (`INTERNAL_ADMIN_NOTE`) is **completely absent** for all users.
- **What to Notice**: Docket does not fabricate approval from an acknowledgment and never exposes restricted comments in shared analysis.
- **Value Demonstrated**: Evidence-backed verification that prevents false release sign-offs.
- **Recovery if Unavailable**: If live model evaluation is held/disabled on the test site (`[CONFIRM MODEL PROVIDER]`), verify the deterministic rule-based output and inspect the local synthetic fixture verification in `docs/submission/SYNTHETIC_DEMO_SCRIPT.md`.

### Step A3: Inspect Waiting On & Agent Activity
- **Starting Location**: Jira Project `REL` left navigation -> **Docket** (`docket-project`).
- **Required Account Role**: Any `BROWSE_PROJECTS` user.
- **Preconditions**: Project `REL` has analyzed issues (`REL-101`–`REL-107`).
- **Exact Navigation**:
  1. In **Track project work**, click **Waiting On**.
  2. Switch between **Waiting on me**, **Waiting on others**, and **Team waiting**.
  3. Click **Back to project**, then under **Manage AI teams**, click **Agent Activity**.
- **Expected Visible Result**:
  - **Waiting On** lists `REL-101` (`REQ-101-APP` waiting on Priya Nair) alongside other open items (`REL-103`, `REL-104`, `REL-106`) using the exact same request IDs and evidence seen in the issue panel.
  - **Agent Activity** displays chronological judgment transitions, showing which comment and active project instruction version produced each state. (If Transition A/B from the demo sequence is replayed, explicit approval and subsequent withdrawal appear with the prior state marked superseded.)
- **What to Notice**: Every count and row reflects only issues the current viewer is authorized to browse.
- **Value Demonstrated**: Answers both *"Who are we waiting on right now?"* and *"Why did this approval status change?"* in seconds.
- **Recovery if Unavailable**: If **Waiting On** displays `Unavailable`, check Jira browse permissions or whether the account has >50 accessible projects (Docket renders `Unavailable` instead of misleading zeros).

---

## 4. Path B — Five-Minute Standard Review

*(Complete Steps A1–A3 first, then continue with B1–B3.)*

### Step B1: Explore Personal Workspace & Private Task Isolation (`My Tasks`)
- **Starting Location**: Jira top navigation -> **Apps -> Docket** (`docket-global` — **My Workspace**).
- **Required Account Role**: Any authenticated Jira user.
- **Preconditions**: Logged into Jira Cloud test site.
- **Exact Navigation**:
  1. Confirm the scope header shows **Personal** (distinguishing it from `Project · REL`).
  2. Under **Plan your day**, click **My Tasks**.
  3. Create a synthetic personal task (e.g., `"Verify Q4 vendor checklist"`) and set its AI access control to **AI-blocked** (or inspect an existing private task).
  4. Return to **Overview** and compare counts.
- **Expected Visible Result**: The personal task persists across reloads in **My Tasks**; when marked **AI-blocked**, it is excluded from AI search, summaries, and shared project views.
- **What to Notice**: Personal workspace state is strictly isolated from the `REL` Project AI Team.
- **Value Demonstrated**: Users can track private obligations alongside Jira work without risking accidental exposure to shared team channels.
- **Recovery if Unavailable**: If Jira evidence feeds are unavailable, verify that Docket displays `"Unavailable"` / `"Jira evidence unavailable."` rather than fabricating zero counts.

### Step B2: Inspect AI Studio, Playground Preview & Messenger
- **Starting Location**: **Apps -> Docket** (`docket-global`).
- **Required Account Role**: Any authenticated Jira user.
- **Preconditions**: None (personal teams can be created with 0 linked projects).
- **Exact Navigation**:
  1. Under **Build and learn**, click **Studio**.
  2. Browse the 9 team templates and 11 base roles (e.g., *Release Management* or *Project Management*), or open an existing personal team.
  3. Open **Playground** and run a preview on a synthetic prompt.
  4. Click **Back to workspace**, then click **Open Messenger** (or on `REL` Project Page, open **Private release team**).
- **Expected Visible Result**: Playground shows expected routing, required permissions, and preview output while executing **0 live Jira writes**, **0 live delegations**, and **0 memory writes**. Messenger keeps personal rooms separated from project channels.
- **What to Notice**: Template edits create new versions without silently mutating deployed teams; switching rooms clears draft/context bleed.
- **Value Demonstrated**: Reusable, configurable AI teams with safe pre-deployment testing.
- **Recovery if Unavailable**: If live model calls are gated on the review site, Playground and Messenger still demonstrate deterministic routing, channel sync status (`Check channels`), and explicit held-grant messaging without silent provider fallback.

### Step B3: Inspect Approval Inbox & Human-in-the-Loop Boundaries
- **Starting Location**: **Apps -> Docket** (`docket-global`) or **Project `REL` -> Docket** (`docket-project`).
- **Required Account Role**: Any authenticated user (designated approvers see items assigned to them).
- **Preconditions**: None (empty state or synthetic pending approval item).
- **Exact Navigation**:
  1. Under **Plan your day** (or **Track project work**), click **Approval Inbox**.
  2. Inspect an item (if seeded) or the empty/read-only state.
- **Expected Visible Result**: Displays proposed action target, final text, before/after diff, evidence reference, required approver rule, and expiry. In the current baseline, positive team approvals cover user-executed `save_memory` locally, while live Jira comment posting, Jira field changes, and personal task conversion writes remain disabled by release controls (`write:jira-work` omitted; follow-up drafts remain copy-only).
- **What to Notice**: AI agents cannot self-approve, escalate their own permissions, or bypass human confirmation.
- **Value Demonstrated**: Clear accountability boundary between AI analysis and human-authorized external actions.
- **Recovery if Unavailable**: If no pending approval items are seeded on the live read-only site, review the Approval Inbox boundary tests in `test/approval-inbox.test.mjs` and `test/personal-pages.test.tsx`.

---

## 5. Path C — Ten-Minute Technical Deep Dive

*(Complete Paths A and B first, then continue with C1–C4.)*

### Step C1: Project Admin Governance (`Agent Settings`) & Non-Admin Access Check
- **Starting Location**: Jira Project `REL` -> **Project settings -> Docket** (`docket-settings`).
- **Required Account Role**: **Project Administrator** (`Mina Park`) first; optionally repeat as **Project Member** (`Sam Chen`) to verify denial.
- **Preconditions**: Project Admin role on `REL`.
- **Exact Navigation**:
  1. As Project Admin, inspect current status (`Off` / `Active` / `Manual` / `Paused`), analysis mode, daily call limit, and **Project instructions**.
  2. Edit a draft instruction (e.g., requiring a staging report link for QA sign-off) and click **Preview** to compare old vs. new assessments on shared examples without mutating live results.
  3. Toggle **Pause** and verify existing results remain readable while new analysis is halted; then **Resume** (or restore original state cleanly).
  4. *(Optional two-account check)*: Open the same URL as a non-admin Project Member.
- **Expected Visible Result**: Admin controls transition cleanly without modifying Jira issues. Non-admin receives a safe `AccessError` (`role="alert"`) with zero settings or user/group lists exposed.
- **What to Notice**: Preview never writes to shared results or posts comments; Pause preserves existing evidence while stopping new runs.
- **Value Demonstrated**: Safe, versioned governance for shared project analysis.
- **Recovery if Unavailable**: If you only have a non-admin reviewer account, skip steps 1–3 and verify step 4 (`AccessError` denial).

### Step C2: Skills Library, Knowledge Citations & Explicit Memory Controls
- **Starting Location**: **Apps -> Docket** (`docket-global`).
- **Required Account Role**: Any authenticated Jira user.
- **Preconditions**: None.
- **Exact Navigation**:
  1. Open **Skills**: browse or search the 57 built-in skills (e.g., search `"release"` -> returns release-focused skills) and inspect the Skill Builder constraints (max 20 steps, depth 3).
  2. Open **Knowledge**: inspect connected sources, citation verification (`Verify citations`), and the Memory panel (`/remember` approval workflow and `Run without memory` toggle).
  3. Open **Coach**: verify Work Insights is opt-in, renders an accessible comparison table (`coach-table`) when consented, displays unverified indicators where source timestamps (`requestFacts`/`dueHistory`) are not yet connected, and contains zero team-member rankings or manager auto-reports.
- **Expected Visible Result**: Stale document revisions trigger `"Stale citation. Search again."`; revoking a pinned source purges cached chunks; `agent_common` memory rejects cross-project issue keys/emails.
- **What to Notice**: Reference documents are treated strictly as untrusted data, never executable instructions.
- **Value Demonstrated**: Reusable skills and auditable knowledge without silent memory drift or prompt-injection escalation.
- **Recovery if Unavailable**: Native Confluence reads and native binary file uploads remain `PLANNED` / incomplete, and full remote knowledge excerpt injection is partially integrated (current prompts pass ID, title, and version metadata); test with connected Markdown text or inspect `test/round4-qa-studio.test.ts`.

### Step C3: Permission Revocation & Restricted Content Verification
- **Starting Location**: Project `REL` -> **Docket** (`docket-project`) and Issue `REL-101` / `REL-108`.
- **Required Account Role**: Compare **Project Admin** (`Mina Park`) vs. **Project Member** (`Sam Chen`), or verify single-account revocation.
- **Preconditions**: `REL-108` configured with Issue Security Level `Administrators`; `REL-101` contains restricted comment `CMT-101-5`.
- **Exact Navigation**:
  1. As `Sam Chen` (non-admin), inspect **Overview**, **Waiting On**, and **Agent Activity** in `REL`.
  2. Search or attempt **Issue Lookup** for `REL-108`.
- **Expected Visible Result**: `REL-108` is absent from all counts, lists, and lookup results; `CMT-101-5` never appears for any user in shared analysis.
- **What to Notice**: Server-side `asUser()` checks prevent cached admin analysis from leaking to non-admin viewers.
- **Value Demonstrated**: Zero-leakage permission enforcement on derived counts and summaries.
- **Recovery if Unavailable**: If only one account is available on the review site, verify restricted comment exclusion on `REL-101` and review automated multi-account proof in `test/access.test.ts` and `test/background-access.test.ts`.

### Step C4: Execution Control & Emergency Stop (`P16`–`P17`)
- **Starting Location**: **Apps -> Docket** (`docket-global`) -> **Execution Control** (visible to Jira Admins).
- **Required Account Role**: **Jira Administrator** (`ADMINISTER` permission).
- **Preconditions**: Jira Admin account on the test site.
- **Exact Navigation**:
  1. Inspect current execution state (`Active` vs. `Stopped`) and safety/budget governance summary.
  2. Trigger **Emergency Stop** (non-destructive; halts new runs and queued executions) and verify status updates immediately.
  3. Click **Resume** to restore normal operation for subsequent reviewers.
- **Expected Visible Result**: Emergency Stop immediately halts queued runs and scheduled triggers without auto-replaying stale queued items on resume. *(Automated Guardian review execution remains disabled by release controls in the current baseline.)*
- **What to Notice**: Non-Jira-Admins cannot invoke `execution.control` mutations.
- **Value Demonstrated**: Deterministic operational kill-switch independent of AI model behavior.
- **Recovery if Unavailable**: If you are not a Jira Administrator on the review site, verify Emergency Stop and budget reservation behavior via `test/safety.test.ts`, `test/budget.test.ts`, and `test/execution-control-ui.test.tsx`.
