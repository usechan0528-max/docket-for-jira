# Docket for Jira — Codegeist 2026 Submission Draft (English)

> **Release Gate Notice**: This submission package is a pre-release draft synchronized with the Round 4 repository build (`manifest.yml`, `nodejs26.x`). Items marked `[PENDING]` require: (1) full two-site read-only verification (`M01`–`M10`, `T01`–`T08`), (2) authorized model & write verification, (3) Track C live Jira UI acceptance, (4) Track A same-build full regression (`P01`–`P19`, `A01`–`A37`), (5) Track B Rovo adoption decision, and (6) explicit owner approval before any external Devpost submission or public sharing.

## 1. Track & Category Selection

- **Primary Track**: **Apps for Software Teams**
- **Bonus Track (Rovo / Best Agents)**: `[PENDING: Track B Rovo adoption decision — add rovo:agent / rovo:skill / rovo:action evidence only if adopted and verified on live Jira sites]`
- **Developer Console App ID**: `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f` (registered Forge app in `manifest.yml`; confirm final frozen production/submission App ID before submitting)
- **Reviewer Installation Link**: `[PENDING: Frozen reviewer installation link verified on a second independent Jira site]`
- **Demo Video URL (< 5 minutes)**: `[PENDING: Live Jira site recording URL — never substitute local harness footage]`
- **Project Start Date & Prior Asset Disclosure**:
  - Prior concept: Docket v0.2 standalone concept notes (`PRODUCT_PLAN.md`, `docs/PRD_v0.2.md`).
  - Codegeist 2026 rebuild (post October 27, 2026): Native Atlassian Forge Jira Cloud application (`manifest.yml`, `nodejs26.x`, four Jira Custom UI modules, Forge SQL MySQL storage, Async Events queues, scheduled triggers, Atlassian Design System tokens, P01–P19 architecture).

## 2. What Docket for Jira Does

Software teams routinely miss critical approvals, QA handoffs, and follow-up obligations buried inside Jira comment threads even when an issue's Jira status already reads "Done". Docket for Jira embeds permission-aware, customizable **AI Teams** natively inside Jira across four Forge entry points:

1. **Global Page (`docket-global` — `My Workspace`)**: Personal AI Teams (0+ linked projects), My Tasks, Approval Inbox, opt-in Work Insights (30-day comparison with accessible table), Work Coach (`Balanced` <= 3/week, zero auto-mutations), AI Studio, Skill Library & Builder (57 base skills), Knowledge & Long-term Memory Manager, and Messenger.
2. **Project Page (`docket-project` — `Project AI Team`)**: Single shared Project AI Team per project, Waiting On, Completion Check (separating Jira status, reply linkage, and request fulfillment), Risks, Reports, Agent Activity, and private Release Review Team room (`PM -> QA -> PM`).
3. **Project Settings Page (`docket-settings` — `Agent Settings`)**: Project-admin-only analysis toggle, pause/resume controls, and shared team governance.
4. **Issue Panel (`docket-issue` — `Completion Check`)**: 320px-safe panel displaying evidence-backed fulfillment counts and verbatim quotes without changing Jira status.

## 3. Actual Build Architecture, Model Policy & Trust Guarantees

- **Registered Forge Modules (`manifest.yml`)**:
  - Surfaces: `jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel` serving Custom UI bundle `ui/dist`.
  - Storage & Async Runtime: `sql` (`docket-sql`, MySQL) optimistic-concurrency `RevisionStore`, lifecycle/Jira event triggers (`initialize-storage`, `jira-project-events`), scheduled triggers (`project-reconcile`, `scheduled-messages`, `migration-hourly`), and queue consumers (`messenger-worker`, `release-review-worker`, `run-worker`).
  - Current Read-Only Permissions: `read:jira-work` (`allowImpersonation: true`) and `storage:app` only (`write:jira-work` and Guardian remain disabled until the two-site read-only gate passes).
- **Round 4 Model Policy & Egress Transparency**:
  - Deployed development build `2.3.0` currently declares Forge-hosted `llm: docket-model` (`claude`) with live model calls held pending explicit grants.
  - Round 4 targets direct **Anthropic Claude API** (`https://api.anthropic.com`) via an operator-owned key supplied exclusively through Forge encrypted backend variable `ANTHROPIC_API_KEY` (never in client code, UI, logs, fixtures, or Git). Every call requires an exact active model ID, scoped per-installation grant, approved pricing, and budget reservation — with **no silent provider fallback** to Forge-hosted billing.
  - **Runs on Atlassian Eligibility Note**: `[PENDING: Track A final egress & install-consent disclosure once backend egress to https://api.anthropic.com is authorized in manifest.yml]`.
- **Strict Permission, Isolation & Recovery Guarantees (P01–P19)**:
  - Every Jira read uses `asUser()` and revalidates project, issue, and comment access per request; restricted comments (`visibility !== "public"`) are excluded.
  - Personal AI Teams and Project Shared AI Teams never auto-delegate to each other or exchange private material, notes, or memories.
  - Partial evidence feeds or callers with > 50 projects render explicit **Unavailable** states rather than misleading zero counts; revoking access immediately purges Pinned knowledge chunks, invalidates derived ledger rows, and removes derived counts.
  - Interrupted channel revocations are detected and retried before any channel restoration so revoked grants are never revived.

## 4. Role-Based Reviewer Setup & Verification Guide

> Use **synthetic test data only** (`docs/submission/SYNTHETIC_DEMO_SCRIPT.md`). Never connect customer projects or production credentials.

### Prerequisites
- Install Docket via `[PENDING: live reviewer install link]` on a Jira Cloud test site.
- Note on multi-account live testing: during Round 3/4 development, single-account baseline observations were verified on two Forge development sites (`QA KAN` and `Dev DD`, build `2.3.0`, read-only), while live second-account tests were deferred by owner request and covered via automated fake-Jira tests. Reviewers with two test accounts can verify both roles below:

### Role A — Project Admin (`Mina Park`)
1. Open **Project Settings -> Agent Settings**: verify initial state (`Off`), toggle manual/automatic mode, pause/resume (existing results stay visible while paused), and restore settings cleanly.
2. Open **Project Page -> Studio**: create, publish, and deploy one shared Project AI Team (max 15 AI members), manage explicit human participant grants (`Send` / `Pin`), and verify channel status & recovery controls.
3. Open **Global Page -> My Workspace**: create a personal AI Team, test Playground preview (0 live writes), run Skills under the unified installation ledger, connect a Markdown doc in Knowledge, verify stale citation checks & Pinned revocation purge, and test opt-in Work Insights / Work Coach with My Tasks.

### Role B — Project Member, Non-Admin (`Jin Kim`)
1. Open **Project Settings -> Agent Settings**: verify safe `AccessError` denial with zero admin controls leaked.
2. Open **Project Page -> Waiting On / Completion Check** and **Issue Panel**: verify Jira status is separated from Docket fulfillment, restricted comments and admin-only issues are absent from summaries and counts, and zero Jira writes occur.
3. Verify error recovery: trigger installation emergency stop (or revoke task/source access) and confirm derived counts immediately drop to `0` or `Unavailable` without stale UI remnants.

## 5. AI Tooling, Open-Source & Usability Disclosure

- **AI Development Tools Used**: OpenAI Codex and Anthropic Claude / Gemini coding assistants were used under human direction for architecture verification, TypeScript/React implementation, automated test authoring, and Playwright UI verification.
- **Usability Study (T09)**: Explicitly **excluded** for Codegeist 2026 (`commit 7f23e6c`). Zero usability participant timings or scores are fabricated.
- **Forge Platform Feedback**: `[PENDING: Consolidate live Forge SQL migration, queue retry, and Anthropic backend egress observations after final two-site regression]`
