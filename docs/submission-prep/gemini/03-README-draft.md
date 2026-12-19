# Docket for Jira

> **README Candidate Notice**: This file (`docs/submission-prep/gemini/03-README-draft.md`) is an English replacement candidate for the repository root `README.md`. The existing root `README.md` has not been modified. Replace all `[CONFIRM ...]` placeholders before promoting to the repository root.

**Evidence-backed completion checks and permission-safe AI teams, native to Jira Cloud.**

Docket for Jira is an Atlassian Forge application (`nodejs26.x`) that helps software teams distinguish **Jira issue status** from **acknowledgment, approval, and actual request fulfillment**—while allowing individuals and project administrators to configure isolated **Personal AI Teams** and a **Shared Project AI Team** directly inside Jira.

---

## Why Docket for Jira?

In Jira, workflow status (`To Do`, `In Progress`, `Done`) does not guarantee that every request in an issue's comments has been fulfilled:

- An issue can be marked **Done** while a security scan report, QA verification link, or final release sign-off is still missing.
- A stakeholder's acknowledgment (*"Saw this, will review later"*) is easily mistaken for explicit approval.
- When an approver withdraws sign-off after a regression or staging alert, the Jira status rarely changes automatically.
- Generic AI assistants often ignore Jira visibility boundaries, mix private notes with shared team views, or lack deterministic execution and cost guardrails.

Docket runs natively inside Jira to verify request fulfillment against verbatim source evidence and provide configurable, permission-checked AI teams (`P01`–`P19`).

---

## Key Features

### Evidence-Backed Request & Completion Tracking (`P14`, `P19`)
- **Completion Check (`jira:issuePanel` & `jira:issueContext`)**: Displays open vs. fulfilled requests and verbatim evidence quotes (preserving original comment language) without mutating Jira status.
- **Waiting On**: Separates *Waiting on me*, *Waiting on others*, *Team waiting*, and review items using the same underlying request and evidence records.
- **Agent Activity**: Records every fulfillment transition, approval withdrawal, reviewer correction, and active project instruction version.
- **Project Instructions**: Project administrators define structured scope rules and natural-language review criteria, with **Preview**, **Publish**, and **Restore** versioning.

### Configurable Personal & Shared AI Teams (`P01`–`P04`, `P06`–`P08`)
- **AI Studio & Templates**: 11 base roles (`PM`, `Scrum Master`, `Schedule Manager`, `Risk Analyst`, `QA Engineer`, `Tech Lead`, `Release Manager`, `Follow-up Manager`, `Reporter`, `Personal Assistant`, `Work Coach`) plus `Custom`, and 9 team templates (max 15 AI members per team, single-level hierarchy).
- **Strict Scope Isolation**: Individuals can create multiple **Personal AI Teams** linked explicitly to 0+ Jira projects; each Jira project can enable at most one **Project Shared AI Team**. Personal and shared teams have separate conversations, memories, and tasks and never auto-delegate to each other.
- **Messenger & Private Release Room**: 1:1 and team rooms with `@mention` routing, delegation tracking, and a private `PM -> QA -> PM` release review room.
- **Playground Preview**: Test agent and team configurations with zero live Jira writes, zero live delegations, and zero memory writes.

### Skills, Knowledge, Memory & Personal Workspace (`P09`–`P13`, `P15`)
- **Skill Library & Builder**: 57 built-in skills across 9 categories plus a multi-step Skill Builder (max 20 steps, nesting depth 3, cycle and arbitrary-code checks).
- **Knowledge & Long-Term Memory**: Connects approved reference sources with stale-citation detection and instant pinned-chunk purge on revocation *(current runtime prompts pass ID/title/version metadata; remote excerpt re-fetch remains partially integrated)*; explicit user approval (`/remember`) for memory with `project` vs. `agent_common` scope isolation and `Run without memory`.
- **My Tasks (`P12`–`P13`)**: Unified personal task view with per-task AI access controls (including **AI-blocked** private tasks) and user-initiated **Convert to Jira** preview/reconciliation *(actual live Jira write creation is disabled by release controls)*.
- **Opt-In Work Insights & Work Coach (`P15`)**: Personal 30-day trend comparisons with accessible tables and bounded suggestions (`Balanced`, <= 3/week, zero auto-mutations, zero team rankings). *(Source completeness is partially integrated: `requestFacts` forwarding and `dueHistory` persistence remain pending, so unavailable metrics display as unverified.)*

### Safety, Approvals & Budget Governance (`P05`, `P16`–`P18`)
- **Approval Inbox**: Displays target, final text, diff, evidence, approver rules, and expiration before any external action. AI models never hold direct Jira posting authority. *(Positive team approvals currently cover user-executed `save_memory` locally; live Jira comment posting, field changes, and batch approvals remain disabled by release controls or partially integrated.)*
- **Safety Engine (`P16`)**: Deterministic enforcement of root-task IDs, delegation depth/branching limits, cycle prevention, idempotency, and installation/scope **Emergency Stop**.
- **Usage & Budget (`P17`)**: Independent call-count and monetary ceilings with atomic pre-execution reservation and unknown-outcome reconciliation holds. *(Unified enforcement across all scheduler/model/release paths and 70% notification delivery remain partially integrated.)*
- **Optional Guardian (`P18`)**: Preferences (`Off`, `Observe`, `Alert`, `Intervene`, `Protect`) are configurable and stored, while automated Guardian review execution remains **disabled by release controls** pending multi-instance concurrency and cost verification.

---

## Screenshots

> All screenshots below will be captured on a live Jira Cloud site running the frozen submission build. See [07-screenshot-plan.md](./07-screenshot-plan.md) for capture specifications.

| View | Placeholder |
|---|---|
| **Completion Check (Issue Panel)** | `[CONFIRM SCREENSHOT: assets/live/SS-02-completion-check-issue-panel.png]` |
| **Waiting On & Agent Activity (Project Page)** | `[CONFIRM SCREENSHOT: assets/live/SS-04-waiting-on-project-page.png]` |
| **My Workspace & AI Studio (Global Page)** | `[CONFIRM SCREENSHOT: assets/live/SS-01-main-workspace-overview.png]` |
| **AI Team Messenger & Release Room** | `[CONFIRM SCREENSHOT: assets/live/SS-06-ai-team-messenger.png]` |
| **Approval Inbox & Safety Controls** | `[CONFIRM SCREENSHOT: assets/live/SS-09-approval-inbox.png]` |

---

## Example Workflows

1. **Catching an Unresolved Approval on a `Done` Issue**:
   Open a `Done` release ticket (`REL-101`) -> inspect **Completion Check** -> confirm Security and QA evidence are fulfilled while Final Release Approval is only acknowledged -> inspect **Waiting On** -> track explicit approval and any subsequent withdrawal in **Agent Activity**.
2. **Running a Personal Release Review Team**:
   Open **My Workspace** -> **Studio** -> create a personal team from the *Release Management* template -> test in **Playground** -> open **Messenger** to delegate a read-only readiness check without exposing private notes to the shared project team.
3. **Governing Shared Project Analysis**:
   As a Project Admin, open **Project Settings -> Docket** -> configure analysis mode (`Automatic` / `Manual`), edit and **Preview** project instructions against shared examples, **Publish** the new version, or **Pause** analysis at any time.

---

## Architecture Overview

Docket is deployed as a single Atlassian Forge app (`manifest.yml`):

- **Custom UI (`ui/`)**: React 18 + TypeScript + Vite bundle (`ui/dist`) served across five Jira modules (`docket-global`, `docket-project`, `docket-settings`, `docket-issue`, `docket-issue-context`).
- **Resolvers (`src/index.ts`)**: Server-side entry points (`resolve-global`, `resolve-project`, `resolve-settings`, `resolve-issue`) enforcing `api.asUser()` permission checks independently of client input.
- **Domain Layer (`src/domain/`)**: Pure business logic for access, request fulfillment, approvals, actions, policy, skills, knowledge, memory, workspace, safety engine, budget, guardian, and insights.
- **Forge Adapters (`src/forge/`)**: Storage (`docket-sql` MySQL via `RevisionStore`), Jira REST v3 evidence/permission readers, queue consumers, and model adapters.
- **Async Runtime (`manifest.yml`)**:
  - **Triggers**: `initialize-storage` (install/upgrade), `jira-project-events` (issue/comment events).
  - **Scheduled Triggers**: `project-reconcile` (hourly), `scheduled-messages` (5-minute), `migration-hourly` (hourly).
  - **Queue Consumers**: `project-worker` (`docket-projects`), `messenger-worker` (`docket-workflows`), `release-review-worker` (`docket-reviews`), `run-worker` (`docket-runs`).

For detailed Mermaid diagrams and invariants, see [08-technical-architecture.md](./08-technical-architecture.md).

---

## Repository Structure

```text
.
├── manifest.yml                 # Forge modules, triggers, queues, scopes, runtime (nodejs26.x)
├── package.json                 # Node scripts, dependencies, Forge CLI version pins
├── src/
│   ├── index.ts                 # Forge resolver entry points (global, project, settings, issue)
│   ├── analysis.ts              # Project event intake, reconciliation, and analysis consumer
│   ├── workflow.ts              # Messenger workflow queue consumer
│   ├── review.ts                # Release review queue consumer
│   ├── consumer.ts              # Governed run queue consumer
│   ├── delivery.ts              # Scheduled message delivery tick
│   ├── database.ts              # SQL schema migration handler
│   ├── domain/                  # Core domain logic (P01–P19)
│   └── forge/                   # Forge SQL, Jira REST v3, permissions, model adapters
├── ui/
│   ├── shell/                   # App shell, navigation destinations, project/personal pages
│   ├── studio/                  # AI Studio & Team Builder
│   ├── messenger/               # AI Team Messenger & Release Room
│   ├── skills/                  # Skill Library & Builder
│   ├── knowledge/               # Knowledge & Memory Manager
│   ├── overview/                # Workspace & Project Overview
│   ├── coach/                   # Opt-in Work Insights & Work Coach
│   └── components/              # Shared Atlassian-aligned workspace components
├── test/                        # Node, Vitest, Playwright browser tests, and synthetic fixtures
├── scripts/                     # Build, Forge packaging/staging, preflight, and skill setup scripts
└── docs/                        # Product specifications, architecture, QA results, submission docs
```

---

## Technology Stack

- **Platform**: Atlassian Forge (`@forge/cli` 16.2.0, `nodejs26.x`, `@forge/api`, `@forge/bridge`, `@forge/events`, `@forge/kvs`, `@forge/resolver`, `@forge/sql`)
- **Frontend**: React 18, TypeScript, Vite 8, `@atlaskit/icon`, `@tanstack/react-query`, Zod
- **Testing**: Node built-in test runner (`node --test`), Vitest, Playwright (`playwright-core`), Python `pytest` (harness tests)

---

## Installation: Reviewer vs. Developer

### For Reviewers (Installing the Pre-Deployed App)
Reviewers do **not** need to build or deploy from source:
1. Open the reviewer installation link: `[CONFIRM FINAL INSTALLATION URL]`
2. Select a **synthetic / test Jira Cloud site** (do not install on production customer sites).
3. Review the requested permissions (`read:jira-work` with `allowImpersonation: true`, `storage:app`, and backend egress if enabled in the frozen build).
4. Follow the step-by-step walkthrough in [04-reviewer-guide.md](./04-reviewer-guide.md).

### For Developers (Local Setup & Testing)

#### Prerequisites
- **Node.js**: Version matching `.nvmrc` (`engines` in `package.json`: `^22.23.4 || ^24.22.1 || >=26.12.1`)
- **Python**: 3.10+ (for harness regression tests and skill setup)
- **Local Chrome / Chromium**: Required for Playwright browser verification scripts (`test:surfaces`, `test:track-a`, `test:integration`)
- **Atlassian Forge CLI**: Included locally via `devDependencies` (`npm run forge -- --version`)

*(On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm`.)*

#### Setup & Verification Commands
```sh
# 1. Install Python dev requirements and Node dependencies
python -m pip install -r requirements-dev.txt
npm ci

# 2. Run full local verification (Forge pin check, TypeScript lint, build, Node + Vitest tests, pytest harness)
npm run check

# 3. Verify Forge CLI version
npm run forge -- --version
```

#### Build & Test Scripts (`package.json`)
| Command | Purpose |
|---|---|
| `npm run lint` | TypeScript type-check for backend (`tsc --noEmit`) and UI (`tsc -p ui/tsconfig.json`) |
| `npm run build` | Compile backend TypeScript and build Custom UI bundle (`vite build ui --base=./`) |
| `npm test` | Run Node unit/integration tests (`test/*.test.mjs`) and Vitest suite |
| `npm run harness:test` | Run Python harness tests (`python -m pytest -q scripts`) |
| `npm run check` | Run Forge pin check + lint + build + `npm test` + `harness:test` |
| `npm run test:surfaces` | Build UI and run Playwright surface browser verification against mock Bridge/fake Jira |
| `npm run test:track-a` | Run `npm run check` plus surface, messenger, and personal-workspace Chromium browser checks |
| `npm run test:integration` | Run `test:track-a` plus Round 2, Round 3, and Round 4 UI verification browser suites |
| `npm run forge:preflight` | Run Forge preflight checks (`scripts/forge-preflight.mjs`) |
| `npm run forge:stage` | Build and stage Forge bundle (`scripts/forge-stage.mjs`) |

---

## Forge Deployment Overview (Developers Only)

1. Authenticate with Atlassian Forge interactively:
   ```sh
   npm run forge -- login
   npm run forge -- whoami
   ```
2. Verify local checks pass (`npm run check`) and package the built server and UI bundle using `node scripts/forge-package.mjs` (see `docs/FORGE_SETUP.md` for the PowerShell packaging workflow).
3. Deploy and install to a **development/test Jira Cloud site** only:
   ```sh
   forge deploy -e development --non-interactive
   forge install -e development -p Jira -s <your-dev-site>.atlassian.net
   ```
4. Never commit real credentials, Forge tokens, API keys, or customer Jira data to Git, UI code, logs, or test fixtures.

---

## Permissions, Security & AI Configuration

- **Current Manifest Scopes (`manifest.yml`)**:
  - `read:jira-work` (`allowImpersonation: true`) — read Jira issues, projects, permissions, and comments in user context (`asUser()`).
  - `storage:app` — Forge SQL (`docket-sql`) and app storage.
  - `write:jira-work` is **not** declared in the current read-only baseline (`RELEASE_GATED`).
- **External Egress & AI Configuration (`manifest.yml`, `docs/FORGE_SETUP.md`)**:
  - Default `manifest.yml` allows backend fetch only to `https://api.anthropic.com`.
  - Model execution requires an operator-supplied encrypted Forge environment variable (`ANTHROPIC_API_KEY` for Anthropic) **plus** explicit installation/project grants, exact model ID, approved pricing, and budget reservation—with no silent provider fallback.
  - `[CONFIRM MODEL PROVIDER]` Confirm final submission model configuration and Runs on Atlassian eligibility disclosure before release.
- For full details on access control, restricted comment exclusion, data flows, and privacy boundaries, see [09-security-and-privacy.md](./09-security-and-privacy.md).

---

## Current Limitations & Known Issues

- **Live-Site Verification Pending (`REQUIRES_LIVE_VERIFICATION`)**: On local baseline `42cab2e`, **1,295 automated tests** (365 Node, 860 Vitest, 70 Python) and **9 local browser verification suites** pass locally. The historical official QA rollup stands at **169 passed, 0 failed, 11 blocked** across prior builds (not a frozen release certification). Two-site fresh installation, live multi-account isolation, and live UI acceptance remain pending.
- **Live Model Quality Evaluation Pending**: Live model quality evaluation remains blocked pending authorized model budget and execution on a frozen live build.
- **Disabled by Release Controls**: Actual Jira comment posting (`write:jira-work`), Jira field changes, live personal task conversion writes (currently `convertPreview` / `convertReconcile` only), and automated Guardian review execution (`P18`) remain disabled by release controls.
- **Partially Integrated Runtime Paths**: Proactive report scheduling (`ReportDelivery` event/scheduler wiring), full remote knowledge excerpt injection (current prompts pass ID/title/version metadata), Work Insights source completeness (`requestFacts` forwarding and `dueHistory` storage), and broader team approval execution beyond user-executed `save_memory` remain partially integrated.
- **Confluence & Native File Uploads (`PLANNED` / Incomplete)**: Confluence live reads require additional scopes not in the current `manifest.yml`; PDF/DOCX/Excel citation parsing has been verified with extracted JSON fixtures rather than live native binary uploads.
- **50+ Project Feeds**: Callers with more than 50 projects or partial Jira feeds display explicit `Unavailable` states rather than incomplete counts.
- **Usability Study (`T09`)**: Explicitly excluded for Codegeist 2026; no fabricated user-study metrics are claimed.

---

## Troubleshooting

| Symptom | Likely Cause | Action |
|---|---|---|
| `AccessError` in Project Settings | Current Jira user lacks `ADMINISTER_PROJECTS` permission | Switch to a Project Admin account or verify project role assignments in Jira. |
| `Unavailable` shown instead of counts | Partial Jira feed, >50 projects, or revoked browse permission | Refresh after verifying Jira permissions; Docket intentionally avoids showing `0` when data is incomplete. |
| `Project analysis is off.` on **Analyze now** | Shared project analysis has not been enabled by a Project Admin | Ask a Project Admin to enable analysis in **Project Settings -> Docket**. |
| `Stale citation. Search again.` in Knowledge | Linked source document revision changed after the quote was retrieved | Re-run search to verify citations against the latest revision. |
| PowerShell blocks `npm` scripts | Windows execution policy | Use `npm.cmd` (e.g., `npm.cmd run check`). |

---

## Roadmap

- **Current Release Gate**: Complete two-site live read-only verification, live model evaluation, live UI acceptance, and frozen reviewer installation link.
- **Post-Gate**: Enable human-approved Jira write actions (`write:jira-work`), evaluate optional Rovo bonus-track integration, and expand Confluence/document connectors (`PLANNED`).

---

## Reviewer Guides & Submission Documentation

- [Submission Package Index](./README.md)
- [Reviewer Experience Guide](./04-reviewer-guide.md)
- [Technical Architecture](./08-technical-architecture.md)
- [Security and Privacy](./09-security-and-privacy.md)
- [Synthetic Demo Data Plan](./10-demo-data-plan.md)
- [Claims Verification Register](./11-claims-register.md)

---

## License

`[CONFIRM LICENSE — verify repository LICENSE file and third-party asset attributions before public release]`
