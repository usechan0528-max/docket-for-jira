# Docket for Jira — Codegeist 2026 Submission Draft (English)

> **Release Gate Notice**: This submission package is a pre-release draft prepared by Track C. Final values marked `[PENDING]` require: (1) two-site read-only verification (`M01`–`M10`, `T01`–`T08`), (2) Track A full regression (`P01`–`P19`, `A01`–`A37`), (3) Track B Rovo adoption decision, and (4) explicit owner approval before any external Devpost submission.

## 1. Track & Category Selection

- **Primary Track**: **Apps for Software Teams**
- **Bonus Track (Rovo / Best Agents)**: `[PENDING: Track B Rovo adoption decision — include only if real rovo:agent / rovo:action / rovo:skill integration is verified on live Jira sites]`
- **Developer Console App ID**: `[PENDING: Registered Forge App ID from Track A — never submit placeholder ID]`
- **Reviewer Installation Link**: `[PENDING: Live Forge installation link verified on a second Jira site]`
- **Project Start Date & Prior Asset Disclosure**:
  - Prior concept: Docket v0.2 standalone concept notes (`PRODUCT_PLAN.md`, `docs/PRD_v0.2.md`).
  - Codegeist 2026 rebuild (post October 27, 2026): Ground-up Atlassian Forge native Jira Cloud application (`manifest.yml`, four Forge Jira modules, Forge SQL / KVS / Async Events / Bridge Custom UI, Atlassian Design System tokens, P01–P19 architecture).

## 2. What Docket for Jira Does

Software teams lose critical approvals, QA handoffs, and follow-up obligations inside long Jira comment threads while Jira issue statuses still read "Done". Docket for Jira embeds permission-aware, customizable **AI Teams** directly inside Jira across four native entry points:

1. **Global Page (`My Workspace`)**: Personal AI Teams (0+ linked projects), My Tasks, Approval Inbox, Work Insights (opt-in 30-day comparison), Work Coach (`Balanced` <= 3/week, zero auto-mutations), AI Studio, Skill Library & Builder (57 base skills), Knowledge & Long-term Memory Manager, and Messenger.
2. **Project Page (`Project AI Team`)**: Single shared Project AI Team per project, Waiting On, Completion Check (separating Jira status, reply linkage, and request fulfillment), Risks, Reports, Agent Activity, and private Release Review Team room (`PM -> QA -> PM`).
3. **Project Settings Page (`Agent Settings`)**: Project-admin-only configuration, pause/resume controls, and shared team governance.
4. **Issue Panel (`Completion Check`)**: Compact 320px-safe panel showing evidence-backed fulfillment counts and direct quotes without altering Jira status.

## 3. Architecture & Trust Guarantees (P01–P19)

- **Native Forge Architecture**: Runs on Atlassian Forge (`jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`), Forge SQL optimistic concurrency (`RevisionStore`), KVS display preferences, and Forge Async Events (`RunService`).
- **Strict Permission & Privacy Boundaries**:
  - Every Jira read uses `asUser()` and revalidates current issue, comment, and project access before returning derived summaries or counts.
  - Restricted Jira comments (`visibility !== "public"`) are excluded from shared analysis and knowledge ingestion.
  - Personal AI Teams and Project Shared AI Teams are strictly isolated: zero auto-delegation and zero automatic transfer of private tasks, notes, or memories.
  - Revoking access to a source or personal task immediately purges cached/Pinned chunks, invalidates derived ledger entries, and zeroes inaccessible counts.
- **Execution Safety & Cost Governance (P16–P19)**:
  - Unified installation execution ledger enforces emergency stop epochs, root-task budgets, reservation/settlement accounting, and non-bypassable approval boundaries.
  - Models never hold direct Jira posting authority; Playground previews execute with zero operational writes, zero real delegations, and zero long-term memory saves.
  - Untrusted Jira text and connected documents are tagged `untrustedData: true, executableInstruction: false` to neutralize prompt injection.

## 4. Reviewer Setup & Role-Based Verification Guide

1. **Install via Reviewer Link** (`[PENDING: live install link]`) on a Jira Cloud test site with at least two test accounts:
   - **Account A (Project Admin)**: Manages Project Settings, shared AI Team deployment, and participant grants.
   - **Account B (Project Member — non-admin)**: Views Project Overview, Waiting On, Completion Check, and personal My Workspace; denied Project Settings and shared deployment mutations.
2. **Run Synthetic Demo Scenario**: Follow `docs/submission/SYNTHETIC_DEMO_SCRIPT.md` using dummy project `PAY` (zero real customer data).
3. **Verify Error Recovery**:
   - Revoke Account B's access to a restricted issue or personal task -> reload Overview / Knowledge -> verify inaccessible summaries and counts disappear immediately.
   - Trigger emergency stop in Execution Control -> verify scheduled/skill runs halt cleanly (`status: "stopped"`).

## 5. AI Tooling & Open-Source Disclosure

- **AI Development Tools Used**: OpenAI Codex and Anthropic Claude / Gemini coding assistants were used for iterative architecture review, TypeScript/React implementation, automated test authoring, and Playwright UI verification under human direction and code review.
- **Third-Party Libraries**: React 18, Vite, Zod, Atlassian Design System tokens & `@atlaskit/icon`, `@forge/*` official SDKs, TanStack React Query. No proprietary customer data, external credentials, or unlicensed media assets are included.

## 6. Usability Scope Note

- **T09 Five-User Study**: Explicitly **excluded** for Codegeist 2026 (`commit 7f23e6c`). No participant timings or usability scores are fabricated.

## 7. Forge Platform Feedback

- `[PENDING: Consolidate live-site deployment, Forge SQL migration, and @forge/llm quota observations from Track A & Track B after two-site verification]`
