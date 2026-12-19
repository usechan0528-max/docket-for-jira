# Docket for Jira — Devpost Submission Draft (English)

> **Submission Status**: **DRAFT — NOT SUBMITTED**.
> **Purpose**: Modular English submission copy prepared for Codegeist 2026 (`docs/submission-prep/gemini/02-devpost-submission.md`).
> **Important Notice**: Do not submit externally without explicit owner approval, live-site verification, and replacement of all `[CONFIRM ...]` placeholders. Official Devpost field limits and final competition requirements must be verified directly in the logged-in submission form (`[CONFIRM SUBMISSION REQUIREMENTS]`).

---

## Quick Metadata & Character Counts

- **Project Name**: `Docket for Jira` (15 characters)
- **Primary Tagline**: `Evidence-backed completion checks and permission-safe AI teams, native to Jira.` (78 characters)
- **Alternative Tagline 1**: `Done in Jira does not mean fulfilled—track real approvals and build your AI team inside Jira.` (97 characters)
- **Alternative Tagline 2**: `Build your AI team for Jira, grounded in verifiable issue evidence and strict permission boundaries.` (100 characters)
- **Short Description (Standard — 196 characters)**:
  `Docket for Jira separates Jira issue status from actual request fulfillment and lets users run isolated personal and shared project AI teams with evidence citations, approvals, and safety controls.`
- **Short Description (Ultra-Short — 118 characters)**:
  `Native Forge app for Jira that verifies request fulfillment with evidence and runs permission-safe personal & project AI teams.`
- **Primary Track Candidate**: `Apps for Software Teams` (`[CONFIRM SUBMISSION REQUIREMENTS]`)
- **Bonus Track Candidate**: `[CONFIRM ROVO ADOPTION DECISION — include Best Agents / Rovo only if adopted and live-verified]`
- **Developer Console App ID**: `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f` (`[CONFIRM FINAL APP ID]`)
- **Final Build Version**: `[CONFIRM FINAL BUILD VERSION]`
- **Reviewer Installation Link**: `[CONFIRM FINAL INSTALLATION URL]`
- **Repository URL**: `[CONFIRM PUBLIC/JUDGING REPOSITORY URL]`
- **Demo Video URL**: `[CONFIRM LIVE DEMO VIDEO URL]`

---

## Version A — Concise Submission Version

### Inspiration
Teams routinely mark Jira issues **Done** while security reviews, QA verification links, or final release approvals remain unresolved in comment threads. An acknowledgment ("I'll review this afternoon") is easily mistaken for explicit approval, and a withdrawn approval rarely flips a Jira status back. We built **Docket for Jira** so teams can verify actual request fulfillment—and coordinate configurable AI teams—directly inside Jira without sacrificing permissions, auditability, or human control.

### What It Does
Docket for Jira is a native Atlassian Forge application with five Jira UI entry points (`jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`, and `jira:issueContext`):
- **Completion Check & Waiting On (`P14`)**: Separates Jira workflow status, reply linkage, and request fulfillment. Surfaces unresolved requests with verbatim evidence quotes, distinguishes acknowledgment from explicit approval, detects approval withdrawals, and records every state change in **Agent Activity**.
- **Personal & Shared Project AI Teams (`P01`–`P04`, `P06`–`P08`)**: Individuals build private AI teams in **AI Studio** (11 base roles, 9 team templates, max 15 AI members per team) and collaborate in **Messenger**; project admins govern one shared **Project AI Team** with versioned **Project instructions**. Personal and shared teams remain strictly isolated.
- **Skills, Knowledge, Memory & Personal Workspace (`P09`–`P13`, `P15`)**: Includes 57 base skills, a visual Skill Builder, Knowledge source linking & explicit-approval Memory, **My Tasks** with AI-blocked private task controls and Jira conversion preview/reconcile, and opt-in **Work Insights / Work Coach** *(note: remote knowledge excerpt re-fetch and full Work Insights source timestamp ingestion remain partially integrated; live Jira task-conversion writes are disabled by release controls)*.
- **Safety, Budget & Approval Controls (`P05`, `P16`–`P19`)**: Deterministic Safety Engine, root-task budget inheritance and atomic reservation, Emergency Stop, configurable Guardian preferences, and **Approval Inbox** human confirmation before external actions. *(Live Jira comment/field writes via `write:jira-work` and automated Guardian review execution remain disabled by release controls pending live-site read-only verification; positive team approvals currently cover user-executed `save_memory` locally.)*

### How We Built It
Built on **Atlassian Forge** (`nodejs26.x`) with a **React + TypeScript + Vite** Custom UI using **Atlassian Design System** icons and tokens, **TanStack Query**, and **Zod** validation. Backend modules use `@forge/resolver`, **Forge SQL (MySQL)** with optimistic-concurrency revision storage (`RevisionStore`), **Forge Async Events** queues (`docket-projects`, `docket-workflows`, `docket-reviews`, `docket-runs`), lifecycle/Jira triggers, and scheduled triggers. Jira reads execute via `api.asUser()` with per-request permission revalidation and restricted-comment exclusion.

### Challenges We Overcame
1. **Strict Permission & Privacy Boundaries**: Enforcing per-viewer Jira access on every read, excluding restricted comments (`visibility !== "public"`) from shared analysis, and purging derived counts/pinned chunks immediately upon access revocation.
2. **Preventing Runaway AI Execution**: Designing a code-first Safety Engine (`P16`) and atomic budget ledger (`P17`) where child delegations, retries, and Guardian checks inherit the root task's limits and Emergency Stop halts in-flight work.
3. **Honest Availability vs. Misleading Zeros**: Ensuring partial Jira feeds or callers with >50 projects render explicit **Unavailable** states instead of falsely displaying `0` open requests.

### Accomplishments We Are Proud Of
- Core `P01`–`P19` architecture implemented and locally verified on baseline `42cab2e` (`codex/round-6-integration`) with **1,295 automated tests passing** (365 Node tests, 860 Vitest tests, 70 Python tests) and **9 local browser verification suites** passing (`npm run check`, `npm run test:integration`, and `node test/claude-ui-browser.mjs`).
- Separately, **342 submission package checks** and **3 narration/caption variants** pass local validation.
- Zero-trust handling of Jira content and model output: models never hold direct Jira posting authority, and unverified live capabilities remain explicitly gated rather than overstated. *(The historical multi-build official QA rollup stands at 169 passed, 0 failed, 11 blocked and is not presented as a frozen release certification.)*

### What We Learned
Treating AI output as untrusted candidate data—verified by deterministic server code against source IDs, versions, permissions, and human approvals—makes multi-agent workflows predictable and auditable inside enterprise tools like Jira.

### What's Next
Completing final two-site live verification (`[CONFIRM LIVE VERIFICATION]`), authorized live model evaluation (`[CONFIRM MODEL PROVIDER]`), optional Rovo integration evaluation, and controlled activation of human-approved Jira write actions.

---

## Version B — Detailed Technical Submission Version

### 1. The Problem
In software delivery, Jira's workflow status (`To Do`, `In Progress`, `Done`) tracks issue lifecycle state, not conversational commitments. Crucial release gates—security sign-offs, QA test reports, architecture reviews, and stakeholder approvals—occur inside comments. Three failure modes recur across engineering organizations:
1. **Premature Completion**: Issues are marked `Done` while explicit requests in comments remain unanswered or lack required artifacts (e.g., a QA report link).
2. **Ambiguous Signals**: Replies that acknowledge a request ("Saw this, will review later") or approve only a narrow scope ("LGTM" for code review) are conflated with explicit release approval; subsequent approval withdrawals are missed.
3. **Unsafe AI Integration**: Bolting a generic chat UI onto Jira risks leaking restricted comments, mixing private personal notes with shared project summaries, issuing duplicate writes on retried webhooks, or triggering unbounded model calls.

### 2. What Docket for Jira Does
Docket for Jira embeds an evidence-first completion engine and configurable multi-agent teams directly into Jira Cloud via Atlassian Forge:

- **Five Native Forge UI Entry Points (`manifest.yml`)**:
  - `jira:globalPage` (`docket-global`): **My Workspace** — Overview, My Tasks, Approval Inbox, Messenger, AI Studio, Skill Library & Builder, Knowledge & Memory, and opt-in Work Insights / Coach.
  - `jira:projectPage` (`docket-project`): **Project AI Team** — Overview, Waiting On, Approval Inbox, Messenger, Studio (shared team), Agent Activity, Risks, Reports, and Private Release Team (`PM -> QA -> PM`).
  - `jira:projectSettingsPage` (`docket-settings`): **Agent Settings** — Project-admin-only controls for analysis mode (`Automatic` / `Manual`), Pause/Resume, scope exclusions, versioned Project Instructions with Preview/Publish/Restore, daily limits, and Reviewer assignments.
  - `jira:issuePanel` (`docket-issue`) & `jira:issueContext` (`docket-issue-context`): **Completion Check** — 320px-safe panel separating Jira status from Docket request fulfillment with verbatim source quotes and zero automatic Jira writes.

- **Evidence-Based Request Fulfillment (`P14`, `P19`)**:
  - Tracks request extraction, reply linkage, and fulfillment independently.
  - Preserves original Jira quote language (e.g., English and Korean) and cites source comment IDs and timestamps.
  - Detects explicit approval, conditional approval, missing evidence, and approval withdrawal, logging every state transition and active instruction version in **Agent Activity**.

- **Configurable Personal & Shared AI Teams (`P01`–`P04`, `P06`–`P09`)**:
  - 11 base roles (`PM`, `Scrum Master`, `Schedule Manager`, `Risk Analyst`, `QA Engineer`, `Tech Lead`, `Release Manager`, `Follow-up Manager`, `Reporter`, `Personal Assistant`, `Work Coach`) plus `Custom`, 9 team templates, and 57 base skills.
  - Up to 15 AI members per team, single-level group structure (no nested sub-leaders).
  - **Playground** preview executes zero operational writes, zero live delegations, and zero memory mutations.

- **Knowledge, Memory & Personal Task Controls (`P10`–`P13`, `P15`)**:
  - Reference sources are treated as untrusted data, never executable instructions; stale citations are flagged (`"Stale citation. Search again."`) and revoked pinned chunks are purged immediately. *(Current runtime prompts pass knowledge ID, title, and version metadata; full remote excerpt re-fetch and citation injection remain partially integrated.)*
  - Long-term memory requires explicit user approval (`/remember`) with strict scope selection (`project` vs `agent_common`, rejecting cross-project issue keys/emails in common memory) and supports `Run without memory`.
  - **My Tasks** supports per-task AI access controls (`AI-blocked`, default team, specific team/agent); AI-blocked tasks are excluded from search, summaries, memory, and reports. Personal task conversion to Jira currently exposes `convertPreview` and `convertReconcile` only; live Jira write creation is disabled by release controls.
  - **Work Insights & Coach** are strictly opt-in, display accessible 30-day comparison tables, cap coaching suggestions (`Balanced`, <= 3/week), perform zero auto-mutations, and exclude team rankings or manager auto-reports. *(Source completeness is partially integrated: `src/forge/studio-host.ts` does not yet pass `requestFacts`, and `dueHistory` persistence is pending, so unavailable metrics remain explicitly marked unverified.)*

### 3. Technical Architecture & Use of Atlassian Forge
- **Runtime & Build**: Atlassian Forge (`nodejs26.x`), TypeScript, React 18, Vite, `@atlaskit/icon`, `@tanstack/react-query`, `zod`.
- **Storage (`docket-sql`)**: Forge SQL (MySQL) with optimistic-concurrency `RevisionStore` (`src/forge/database.ts`), plus `@forge/kvs` support where configured. Schema migrations run via `initialize-storage` lifecycle trigger (`avi:forge:installed:app`, `avi:forge:upgraded:app`) and `migration-hourly` scheduled trigger, with lazy table initialization fallback.
- **Event-Driven & Background Runtime**:
  - `jira-project-events` trigger listens to `created`, `updated`, `deleted` issue and `commented`, `deleted` comment events as revalidation signals (raw event payloads are never passed directly to a model).
  - `project-reconcile` (hourly) and `scheduled-messages` (5-minute) scheduled triggers handle missed-event recovery and scheduled deliveries.
  - Four Forge Async Events queues (`docket-projects`, `docket-workflows`, `docket-reviews`, `docket-runs`) isolate project analysis, messenger workflows, release reviews, and governed task runs.
- **Hybrid Shared Analysis Engine (`P19`)**:
  - Deduplicates per-issue ingestion and deterministic rule checks per installation, scope, project, effective access boundary, and source version before invoking any model.
  - Invalidates only affected derived results on edit, delete, move, permission revocation, instruction update, or due-date expiry.
- **Model Integration & Egress Transparency (`[CONFIRM MODEL PROVIDER]`)**:
  - Current `manifest.yml` declares backend external fetch to `https://api.anthropic.com` (operator-supplied encrypted `ANTHROPIC_API_KEY` on Forge backend, never in client bundles, logs, or Git), requiring explicit per-installation grants, exact model ID, approved pricing, and budget reservation—with no silent fallback.
  - A separate development packaging flag (`--openai-trial`) was used for bounded synthetic OpenAI GPT-6.2 Sol development trials (`docs/FORGE_SETUP.md`).

### 4. Safety, Permissions & Trust Boundaries (`P05`, `P16`–`P18`)
- **Least-Privilege Read-Only Baseline**: Current `manifest.yml` requests only `read:jira-work` (`allowImpersonation: true`) and `storage:app`. `write:jira-work` remains `RELEASE_GATED` until two-site read-only verification completes.
- **Per-User Access Revalidation**: Every Jira read uses `api.asUser()`. Restricted comments (`visibility !== "public"`) are excluded from shared analysis and summaries. Revoking project or issue access immediately clears derived counts and closes stale detail views.
- **Personal vs. Shared Isolation**: Personal AI Teams and the Project Shared AI Team maintain separate conversations, memories, and task records and cannot auto-delegate to each other.
- **Deterministic Safety Engine (`P16`)**: Enforces root-task ID propagation, delegation depth/branching limits, cycle detection, idempotency keys, and an installation/scope **Emergency Stop** that halts queued work, scheduled triggers, and Guardian, while blocking late responses from triggering follow-up actions.
- **Atomic Usage & Budget Controls (`P17`)**: Independent call-count and monetary ceilings across installation, project, personal, team, agent, root-task, and Guardian sub-limits; reserves worst-case cost atomically before model execution and holds reservation on unknown billing outcomes until reconciliation.
- **Optional Event-Driven Guardian (`P18`)**: Configurable preferences (`Off`, `Observe`, `Alert`, `Intervene`, `Protect`) are implemented and locally tested, while automated Guardian review execution remains **disabled by release controls** pending multi-instance concurrency, isolation, and cost-reconciliation verification. By design, Guardian is never auto-invoked on normal operations, deterministic rule violations, or its own events, and cannot approve actions, mutate permissions, or write directly to Jira.

### 5. Technical Challenges & Verification Status
- **Challenge 1 — Avoiding Stale or Revoked Data Leakage**: Solved by tying every derived result, cache entry, and pinned knowledge chunk to installation/scope/access/source versions, plus interrupted-revocation recovery (`channel-commit.ts`) so failed revocations are retried before any channel restoration.
- **Challenge 2 — Concurrency & Duplicate Events**: Solved via optimistic revision locking in `RevisionStore`, idempotency keys on queue consumers, and atomic budget reservation so two concurrent requests competing for a single remaining budget unit result in at most one reservation.
- **Challenge 3 — Honest Verification Discipline**: Local regression tests on baseline `42cab2e` (**1,295 automated tests passing** across 365 Node, 860 Vitest, and 70 Python tests, plus **9 local browser verification suites**; separately **342 submission package checks** pass) are explicitly separated from live-site certification. The historical multi-build QA rollup (`169 passed, 0 failed, 11 blocked`) is not treated as a frozen release certification; two-site fresh installation, live multi-account verification, live model evaluation, and remaining runtime wiring (proactive report delivery, full Jira write/batch approvals, Work Insights source completeness) remain tracked in our release checklist (`[CONFIRM LIVE VERIFICATION]`).

### 6. Technologies Used
`Atlassian Forge` · `Node.js 26` · `TypeScript` · `React 18` · `Vite` · `Atlassian Design System (@atlaskit/icon)` · `Forge SQL (MySQL)` · `Forge Async Events` · `Forge Scheduled & Product Triggers` · `TanStack Query` · `Zod` · `Vitest` · `Node Test Runner` · `Playwright` · `Python pytest` · `Anthropic Claude API` *(planned/grant-gated backend adapter)*

### 7. Demonstration & Reviewer Access Instructions
- **Reviewer Guide**: See [04-reviewer-guide.md](./04-reviewer-guide.md) for 2-minute, 5-minute, and 10-minute walkthroughs tailored to Jira Admins, Project Admins, Project Members, and Read-Only Reviewers.
- **Synthetic Demo Data**: See [10-demo-data-plan.md](./10-demo-data-plan.md) for the complete synthetic `REL` (*Atlas Payments Release*) dataset—never use real customer data or credentials.
- **Installation Link**: `[CONFIRM FINAL INSTALLATION URL]`
- **Build Version**: `[CONFIRM FINAL BUILD VERSION]`

---

## Version C — Judge-Friendly Narrative Version

### The Story Behind Docket for Jira
Every software team knows the feeling: it is the afternoon before a release, the Jira board is green, and the release ticket says **Done**. Then someone scrolls through 40 comments and discovers the truth. Security posted their scan report, QA linked the staging regression run, but the final release approver only wrote: *"Saw the updates—I'll check the rollback window after my 2 PM sync."*

In Jira, **status**, **acknowledgment**, **approval**, and **fulfillment** are four completely different things—yet Jira only gives teams one status badge.

We built **Docket for Jira** to bridge that gap natively inside Jira Cloud on Atlassian Forge.

### Walking Through Docket in Action
Open a `Done` issue like **REL-101** (*Checkout webhook idempotency release gate*) and look at the **Completion Check** panel. Without touching Jira's status field, Docket lists the three explicit requests inside the issue: Security review (**Fulfilled**, linked to Alex's scan report), QA verification (**Fulfilled**, linked to Jin's staging run), and Final release approval (**Waiting**, quoting Priya's acknowledgment verbatim so everyone sees why it is not yet approved).

When Priya later posts an explicit approval comment, Docket updates the fulfillment check, clears **Waiting On**, and records the exact comment and active project instruction in **Agent Activity**. If a staging alert forces Priya to withdraw her approval 30 minutes later, Docket immediately flags the withdrawal and marks the earlier approval as superseded—something a static `Done` badge would never catch.

### From Completion Checks to Configurable AI Teams
Because real work spans more than one ticket, Docket extends this evidence-first foundation into configurable AI teams (`P01`–`P19`):
- **My Workspace (Global Page)**: Build your own personal AI teams in **AI Studio** from 11 specialized roles and 9 templates, manage private tasks in **My Tasks** (with per-task AI blocking), run 57 reusable **Skills**, and connect citation-verified **Knowledge** and explicit-approval **Memory**.
- **Project AI Team (Project Page)**: Collaborate around one shared, admin-governed Project AI Team with **Waiting On**, **Agent Activity**, **Risks**, **Reports**, and a private **Release Review Team** (`PM -> QA -> PM`).
- **Built-in Guardrails**: Every read revalidates the current user's Jira permissions (`asUser()`). Restricted comments stay out of shared analysis. Personal teams never leak private notes to shared project teams. Every proposed write requires human confirmation in the **Approval Inbox**, and a deterministic **Safety Engine** with atomic **Usage & Budget** reservations and an **Emergency Stop** ensures AI stays fast, bounded, and accountable.

### Honest Status & Looking Ahead
Docket's core architecture across `P01`–`P19` is implemented and locally verified on baseline `42cab2e` with **1,295 automated tests passing** (365 Node, 860 Vitest, 70 Python) and **9 local browser verification suites** passing, alongside **342 submission package checks** tracked separately. Not all `P01`–`P19` runtime paths are live-complete: actual Jira comment/field writes, live personal task conversion, and automated Guardian execution remain disabled by release controls, while proactive report scheduling delivery, remote knowledge excerpt injection, Work Insights source completeness (`requestFacts`/`dueHistory`), and broader team approval execution remain partially integrated. The historical official QA rollup stands at **169 passed, 0 failed, and 11 blocked** across prior builds and is not presented as a frozen release certification. Live two-site verification, authorized live model evaluation, and final reviewer installation packaging remain explicit release gates (`[CONFIRM LIVE VERIFICATION]`, `[CONFIRM FINAL INSTALLATION URL]`). User-study usability testing (`T09`) was explicitly excluded for Codegeist 2026, so we report zero fabricated user metrics—only observable, verifiable engineering behavior.

---

## Pre-Submission Verification Placeholders

| Placeholder | Required Confirmation | Owner |
|---|---|---|
| `[CONFIRM FINAL INSTALLATION URL]` | Frozen reviewer installation link verified on a second independent Jira Cloud site | Integration Owner / Project Owner |
| `[CONFIRM FINAL BUILD VERSION]` | Frozen Forge deployment version & Git commit SHA | Integration Owner |
| `[CONFIRM FINAL APP ID]` | Verify `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f` is final submission App ID | Project Owner / Integration Owner |
| `[CONFIRM LIVE VERIFICATION]` | Completion of two-site read-only gate (`M01`–`M10`, `T01`–`T08`) and live UI acceptance | Integration Owner / Safety Reviewer |
| `[CONFIRM MODEL PROVIDER]` | Final authorized production/submission model provider, egress note, and Runs on Atlassian disclosure | Integration Owner / Project Owner |
| `[CONFIRM ROVO ADOPTION DECISION]` | Adopt vs. skip Bonus Track (Best Agents / Rovo) | Safety Reviewer / Project Owner |
| `[CONFIRM LIVE DEMO VIDEO URL]` | Public YouTube video recorded on live Jira Cloud site | User |
| `[CONFIRM PUBLIC/JUDGING REPOSITORY URL]` | Repository access link for judges | User |
| `[CONFIRM SUBMISSION REQUIREMENTS]` | Final check against logged-in Codegeist 2026 Devpost form | User |
