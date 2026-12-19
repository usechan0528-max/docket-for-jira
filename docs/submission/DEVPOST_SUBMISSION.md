# Docket for Jira — Codegeist 2026 Submission Draft (English)

> Internal draft for the Round 5 review. The [development results](../qa/results/development/README.md) combine multiple builds. Of 180 cases, 169 passed and 11 remained blocked. Recheck the reviewer build, remove unverified claims and obtain owner approval before publication.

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
  - Forge SQL stores versioned records. The project, messenger, release review and run workers process queued tasks. Scheduled reconciliation checks for missed changes.
  - Current Read-Only Permissions: `read:jira-work` (`allowImpersonation: true`) and `storage:app` only (`write:jira-work` and Guardian remain disabled until the two-site read-only gate passes).
- **Model access and data transfer**
  - The manifest allows backend requests to `https://api.anthropic.com`. The operator supplies `ANTHROPIC_API_KEY` through an encrypted Forge variable. Scoped grants, pricing and budget checks apply, with **no silent provider fallback**.
  - The last recorded development build `3.19.0` had temporary model grants removed. Installing the app alone does not enable paid analysis. The Forge CLI reported this build as ineligible for Runs on Atlassian. Recheck the final manifest and installation consent before sharing a link.
  - Before activating analysis, explain which synthetic Jira content may leave Atlassian. Keep restricted comments out of shared analysis. If authorization expires, stop the exercise and ask the operator to check the grant.

## 4. Role-Based Reviewer Setup & Verification Guide

> Use **synthetic test data only** (`docs/submission/SYNTHETIC_DEMO_SCRIPT.md`). Never connect customer projects or production credentials.

### Prerequisites
1. A site administrator opens [PENDING: verified reviewer installation link], selects the uninstalled Jira Cloud test site, checks the app identity and permissions, and installs the frozen build. Stop if the site or scopes differ from the release checklist.
2. For the independent installation test, choose a fresh project key and create a synthetic issue. Record the key, open the project page and the issue's Completion Check panel, and verify both resolve to that issue. An existing installation with a new project only tests project discovery.
3. If consent is declined, confirm that access remains unavailable. Reopen the link with the authorized site administrator and retry on the same site. If setup is incomplete, record the failed step and build. Never paste credentials into a Jira issue.
4. Use two authorized test accounts. A project administrator checks Agent Settings and a project member checks the issue panel. If the model is disabled, limit the walkthrough to existing authorized results and record new analysis as blocked.

### Project administrator
Record the initial configuration. On an approved test project, check manual and automatic analysis, pause and resume, then restore the initial settings. Compare the project list with the issue panel after refresh.

### Project member
Open a synthetic issue marked Done. Compare the named responder, quoted request and decision in Completion Check with Waiting On. A promise leaves approval outstanding. An explicit approval can fulfil it. A withdrawal requires review. Verify that a stale draft cannot be copied. Do not post a follow-up.

Confirm that the member cannot access administrator controls. If the issue becomes inaccessible, reopen the panel and previous links. Record any stale quote, count or action as a failed access check. Ask the authorized administrator to restore the test state.

## 5. AI Tooling, Open-Source & Usability Disclosure

- **AI Development Tools Used**: OpenAI Codex and Anthropic Claude / Gemini coding assistants were used under human direction for architecture verification, TypeScript/React implementation, automated test authoring, and Playwright UI verification.
- **Usability Study (T09)**: Explicitly **excluded** for Codegeist 2026 (`commit 7f23e6c`). Zero usability participant timings or scores are fabricated.
- **Forge Platform Feedback**: `[PENDING: Consolidate live Forge SQL migration, queue retry, and Anthropic backend egress observations after final two-site regression]`
