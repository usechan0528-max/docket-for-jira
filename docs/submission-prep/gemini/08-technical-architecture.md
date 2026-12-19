# Docket for Jira — Technical Architecture

> **Source Verification Notice**: Every architectural component below is grounded in actual repository files (`manifest.yml`, `package.json`, `src/`, `ui/`, `docs/ARCHITECTURE.md`, `docs/PRD.md`, `docs/PERMISSIONS.md`, `docs/TEAM_AGENT.md`). Planned or release-gated capabilities are marked explicitly.
> **Mermaid Diagram Sources**: Standalone `.mmd` files are stored under [diagrams/](./diagrams/). *(Note: Diagram syntax is structured for standard Mermaid renderers; visual rendering has not been executed in this documentation pass.)*

---

## 1. Platform Overview: Single Native Atlassian Forge App

Docket for Jira is packaged and deployed as a single **Atlassian Forge** application (`manifest.yml`, runtime `nodejs26.x`, App ID `ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f`).

- **Frontend (`ui/`)**: Single React 18 + TypeScript + Vite bundle (`ui/dist`, resource key `shell`) using Atlassian Design System icons (`@atlaskit/icon`), `@tanstack/react-query`, and `zod`.
- **Backend (`src/`)**: TypeScript Forge resolvers, product/lifecycle triggers, scheduled triggers, Async Events queue consumers, pure domain services (`src/domain/`), and Forge adapters (`src/forge/`).

### 1.1 System Context Diagram (`diagrams/01-system-context.mmd`)

```mermaid
flowchart LR
  User["Jira Cloud User (Admin / Member / Reviewer)"] -->|"Browser UI"| Jira["Jira Cloud (Global, Project, Settings, Issue)"]
  Jira -->|"Forge Bridge"| UI["Docket Custom UI (ui/dist)"]
  UI -->|"invoke()"| Resolvers["Forge Resolvers (src/index.ts)"]
  Jira -->|"Product Events"| Triggers["Forge Triggers & Schedules"]
  Resolvers -->|"api.asUser()"| JiraAPI["Jira REST API v3"]
  Resolvers -->|"SQL / KVS"| Storage["Forge SQL (docket-sql MySQL)"]
  Resolvers -->|"enqueue"| Queues["Forge Async Events Queues"]
  Triggers -->|"enqueue"| Queues
  Queues -->|"consume"| Workers["Async Queue Workers"]
  Workers -->|"api.asUser() / Grants"| JiraAPI
  Workers -->|"RevisionStore"| Storage
  Workers -->|"Grant-Gated Egress"| LLM["External Model API (https://api.anthropic.com)"]
```

*Sources*: `manifest.yml`, `src/index.ts`, `src/forge/database.ts`, `src/forge/anthropic.ts`, `docs/ARCHITECTURE.md`.

---

## 2. Jira Entry Points & Resolver Boundaries

`manifest.yml` declares five Jira UI modules backed by four server-side resolver entry points in `src/index.ts`. Each entry point binds its `moduleKey` **on the server**, never trusting browser-supplied surface claims:

| Forge Module (`manifest.yml`) | Key | Resolver Function | Allowed Interactive Routes (`src/index.ts`) |
|---|---|---|---|
| `jira:globalPage` | `docket-global` | `resolve-global` (`index.global`) | `resolveSurface`, `workspace.call`, `approval.call`, `jira.actions`, `execution.control`, `studio.call`, `messenger.rooms`, `messenger.apply` |
| `jira:projectPage` | `docket-project` | `resolve-project` (`index.project`) | `resolveSurface`, `project.call`, `approval.call`, `release.review`, `release.room`, `studio.call`, `messenger.rooms`, `messenger.apply` |
| `jira:projectSettingsPage` | `docket-settings` | `resolve-settings` (`index.settings`) | `resolveSurface`, `project.call` (requires `ADMINISTER_PROJECTS`) |
| `jira:issuePanel` | `docket-issue` | `resolve-issue` (`index.issue`) | `resolveSurface`, `project.call` |
| `jira:issueContext` | `docket-issue-context` | `resolve-issue` (`index.issue`) | `resolveSurface`, `project.call` |

- `resolveSurface` (`src/surface.ts`, `src/surface-contract.ts`) returns a minimal safe `SurfaceState` (`loading`, `unavailable`, or `ready` with `surface`, `canManage`, `projectKey`, `issueKey`) and never forwards raw Forge context or Jira responses to the UI.

### 2.1 Component Architecture Diagram (`diagrams/02-component-architecture.mmd`)

```mermaid
flowchart TD
  subgraph UI["Custom UI (ui/)"]
    Shell["Shell & Destinations (ui/shell/)"]
    StudioUI["AI Studio & Skills (ui/studio/, ui/skills/)"]
    MsgUI["Messenger & Release Room (ui/messenger/)"]
    KMUI["Knowledge, Memory & Coach (ui/knowledge/, ui/coach/)"]
  end

  subgraph Entry["Forge Entrypoints (src/)"]
    Idx["Resolvers (src/index.ts)"]
    Ana["Analysis Worker (src/analysis.ts)"]
    Wfl["Workflow Worker (src/workflow.ts)"]
    Rev["Review Worker (src/review.ts)"]
    Con["Run Worker (src/consumer.ts)"]
    Del["Delivery Tick (src/delivery.ts)"]
    Mig["SQL Migration (src/database.ts)"]
  end

  subgraph Domain["Pure Domain Layer (src/domain/)"]
    Req["Requests & Evidence (requests/, facts.ts)"]
    App["Approvals & Actions (approvals/, actions/, policy/)"]
    Team["Studio, Messenger, Release Team (playground/, messenger.ts, release-team/)"]
    SKM["Skills, Knowledge, Memory (skills/, knowledge/, memory/)"]
    Work["Workspace & Insights (workspace/, insights/, coach/)"]
    Safe["Safety, Budget, Guardian (safety.ts, budget.ts, guardian/, safety-center/)"]
  end

  subgraph Forge["Forge Adapters (src/forge/)"]
    DB["RevisionStore / Forge SQL (database.ts)"]
    JiraAd["Jira Evidence & Permissions (jira-evidence.ts, permissions.ts)"]
    ModelAd["Model Adapters (anthropic.ts, model.ts, offline-model.ts)"]
  end

  UI --> Idx
  Idx --> Domain
  Idx --> Forge
  Ana --> Req
  Ana --> Safe
  Wfl --> Team
  Rev --> Team
  Con --> Safe
  Del --> Team
  Mig --> DB
  Domain --> Forge
```

*Sources*: `src/index.ts`, `src/analysis.ts`, `src/workflow.ts`, `src/review.ts`, `src/consumer.ts`, `src/delivery.ts`, `src/database.ts`, `src/domain/`, `src/forge/`.

---

## 3. Application Storage & Optimistic Concurrency

- **Primary Engine**: Forge SQL (`docket-sql`, `engine: mysql` in `manifest.yml`) wrapped by `RevisionStore` (`src/forge/database.ts`).
- **Schema Initialization**: Triggered automatically on `avi:forge:installed:app` and `avi:forge:upgraded:app` (`initialize-storage` -> `database.migrate`), backed by hourly `migration-hourly` scheduled trigger and lazy `CREATE TABLE IF NOT EXISTS` retry on `SQL_EXECUTION_ERROR` (`docs/FORGE_SETUP.md`).
- **Storage Isolation Keys (`docs/ARCHITECTURE.md`)**:
  - Project settings & scope: `installationId + projectId`
  - Analysis job deduplication: `project + issueId + sharedInputFingerprint + policyVersion + generation`
  - Requests: `project + issueId + stable requestId`
  - Results & Activity: `request + resultVersion` (committed atomically so result changes and activity records share the same version)
  - Personal settings & drafts: `project + accountId + request`

---

## 4. Event-Driven Shared Analysis & Hybrid Engine (`P14`, `P19`)

- **Triggers**: `jira-project-events` (`avi:jira:created:issue`, `avi:jira:updated:issue`, `avi:jira:deleted:issue`, `avi:jira:commented:issue`, `avi:jira:deleted:comment`) -> `analysis.intake` (`src/analysis.ts`).
- **Reconciliation**: `project-reconcile` (hourly scheduled trigger) -> `analysis.reconcile` to recover missed events, deletions, issue moves, and permission changes.
- **Queue Consumer**: `project-worker` (`docket-projects`, `timeoutSeconds: 120`) -> `analysis.consume`.
- **Hybrid Processing (`P19`)**:
  1. Event payloads act strictly as revalidation signals—never sent directly to an LLM.
  2. Deterministic server code fetches shared content, excludes restricted comments (`visibility !== "public"`), computes input fingerprints, deduplicates concurrent work, and evaluates rule-decidable checks with **0 model calls**.
  3. Only ambiguous segments proceed through Safety (`P16`) and Budget (`P17`) reservation to an authorized model adapter.
  4. Model responses are treated as untrusted candidates; the server validates source IDs, timestamps, active policy version, and installation/project state before committing judgment + Agent Activity atomically.

### 4.1 Issue Analysis Sequence Diagram (`diagrams/03-issue-analysis-sequence.mmd`)

```mermaid
sequenceDiagram
  participant Jira as Jira Cloud
  participant Intake as analysis.intake
  participant Queue as docket-projects Queue
  participant Worker as analysis.consume
  participant Safety as Safety & Budget (P16/P17)
  participant Model as Authorized Model Adapter
  participant Store as Forge SQL (RevisionStore)

  Jira->>Intake: Issue/Comment Event (revalidation signal only)
  Intake->>Queue: Enqueue project analysis job (dedup key)
  Queue->>Worker: Deliver job
  Worker->>Jira: Fetch issue & comments (exclude visibility != public)
  Worker->>Worker: Compute shared input fingerprint & deterministic rules (P19)
  alt Deterministic result sufficient
    Worker->>Store: Commit Request Result + Agent Activity (same version)
  else Ambiguous request requires AI analysis
    Worker->>Safety: Validate stop state, limits & reserve atomic budget
    Safety-->>Worker: Reservation granted
    Worker->>Model: Send bounded shared content + policy version
    Model-->>Worker: Candidate extraction + evidence references
    Worker->>Worker: Revalidate source IDs, policy version & stop state
    Worker->>Store: Commit Result + Activity atomically & settle budget
  end
```

*Sources*: `manifest.yml`, `src/analysis.ts`, `src/domain/requests/`, `src/forge/project-evidence.ts`, `src/forge/project-results.ts`, `docs/ARCHITECTURE.md`.

---

## 5. Personal vs. Shared Scope Separation & Agent Roles (`P01`–`P04`)

- **Personal AI Teams (`area: "personal"`)**: Owned by a single `accountId`, explicitly linked to 0+ Jira projects. Stored and executed independently from any Project Shared AI Team.
- **Project Shared AI Team (`area: "project"`)**: At most one per Jira project, configured by Project Admins (`ADMINISTER_PROJECTS`).
- **Hard Isolation**: Neither side can auto-delegate to the other, inspect each other's chat threads/memories, or copy private task notes into project channels (`src/forge/channels.ts`, `src/forge/channel-sources.ts`, `src/domain/delegation.ts`).
- **Role Architecture**: 11 base roles + `Custom`, 9 team templates, max 15 AI members per team, single-level group hierarchy (no nested sub-leaders).

---

## 6. Approval Handling, Execution Controls & Budget Inheritance (`P05`, `P16`–`P18`)

### 6.1 Approval & Execution Sequence (`diagrams/04-approval-execution-sequence.mmd`)

- Models never hold direct Jira write authority (`src/domain/actions/executor.ts`, `src/domain/approvals/service.ts`).
- Proposed actions enter `Approval Inbox` with target, final text, diff, evidence, approver rule (`single`, `all`, `any`, `sequential`), and expiry.
- Prior to execution, the server re-checks: user confirmation, latest Jira source, transition validity, current `asUser()` permissions, active policy, draft hash/version, and idempotency key.
- *(Note: `write:jira-work` is currently omitted from `manifest.yml` — `RELEASE_GATED` until the live read-only verification gate passes.)*

```mermaid
sequenceDiagram
  participant Agent as AI Team / Workflow
  participant Inbox as Approval Service (P05)
  participant Human as Designated Human Approver
  participant Exec as Action Executor (P16)
  participant Jira as Jira REST v3 (asUser)

  Agent->>Inbox: Propose action (target, draft text, diff, evidence, hash)
  Inbox-->>Human: Display in Approval Inbox (Pending)
  Human->>Inbox: Explicit Confirm / Approve
  Inbox->>Exec: Dispatch approved action (expectedVersion, idempotencyKey)
  Exec->>Exec: Re-check Emergency Stop, policy, expiry & draft hash
  Exec->>Jira: Revalidate user permissions & latest issue state (asUser)
  alt Valid & write scope authorized
    Exec->>Jira: Execute action once (asUser only; never asApp)
    Jira-->>Exec: Result ID (or Unknown on timeout -> hold, no blind retry)
    Exec->>Inbox: Record outcome + Agent Activity
  else Stale / Revoked / Read-Only Gate
    Exec-->>Human: Block write & offer safe copy-only / re-review
  end
```

*Sources*: `src/domain/approvals/`, `src/domain/actions/`, `src/forge/action-policy.ts`, `docs/PERMISSIONS.md`.

### 6.2 Permission Revocation Flow (`diagrams/05-permission-revocation-flow.mmd`)

```mermaid
flowchart TD
  Revoke["Jira Access Revoked / Restricted Comment Added"] --> Trigger["Next User Read OR Reconcile / Channel Commit"]
  Trigger --> Check["Revalidate via api.asUser()"]
  Check -->|"Access Denied / Visibility Restricted"| Purge["Purge Pinned Knowledge Chunks & Invalidate Derived Rows"]
  Purge --> Retry{"Interrupted Revocation?"}
  Retry -->|"Yes"| Hold["Block Channel Restore until Revocation Retried (channel-commit.ts)"]
  Retry -->|"No"| UI["Clear Stale UI Detail -> Show AccessError / Updated Count / Unavailable"]
```

*Sources*: `src/forge/permissions.ts`, `src/forge/channel-commit.ts`, `src/domain/knowledge/knowledge.ts`, `src/domain/access.ts`.

### 6.3 Background Processing & Failure Recovery Flow (`diagrams/06-background-recovery-flow.mmd`)

```mermaid
flowchart LR
  Events["Jira Product Events"] --> Intake["analysis.intake"]
  Cron["Scheduled Triggers (hourly / 5-min)"] --> Reconcile["analysis.reconcile & delivery.tick"]
  Intake --> Q["Forge Async Queues (projects, workflows, reviews, runs)"]
  Reconcile --> Q
  Q --> Consumer["Queue Consumer"]
  Consumer --> Guard{"Stop Flag / Dedup Key / Permissions OK?"}
  Guard -->|"Stopped / Stale / Revoked"| Drop["Hold (waiting-input) or Discard Safely"]
  Guard -->|"Transient Error"| Retry["Backoff Retry (Bounded)"]
  Guard -->|"Unknown Write Outcome"| HoldUnknown["Mark Unknown -> Reconcile before Retry"]
  Guard -->|"Valid"| Commit["Optimistic RevisionStore Commit"]
```

*Sources*: `manifest.yml`, `src/consumer.ts`, `src/delivery.ts`, `src/workflow.ts`, `src/review.ts`, `src/domain/runs.ts`.

### 6.4 Root Execution Budget & Guardian Flow (`diagrams/07-root-budget-flow.mmd`)

```mermaid
flowchart TD
  Root["Root Task Issued (rootTaskId + limits)"] --> Child["Sub-tasks, Delegations, Retries, Skills, Guardian"]
  Child --> CheckLimits["Safety Engine (P16): Depth, Branching, Cycles, Stop Flag"]
  CheckLimits -->|"Clear Violation"| Block["Reject Immediately (0 Guardian calls)"]
  CheckLimits -->|"Normal Deterministic"| RunFree["Execute Rule Engine (0 Model / 0 Guardian calls)"]
  CheckLimits -->|"Model Call Needed"| Reserve["Atomic Budget Reservation (P17): Install/Project/Personal/Team/Agent/Root"]
  Reserve -->|"Insufficient / Unknown Cost"| HoldBudget["Hold Execution (No Overrun)"]
  Reserve -->|"Reserved"| CallModel["Execute Authorized Model"]
  CallModel --> Settle["Settle Once per Run ID & Refund Delta (Hold if Billing Unknown)"]
  CheckLimits -->|"Ambiguous Risk & Guardian Enabled"| Guardian["Optional Event-Driven Guardian (P18, Separate Sub-Limit)"]
  Guardian -->|"Advise / Request Stop"| Enforce["Safety Engine Enforces Allowed Intervention Only"]
```

*Sources*: `src/domain/safety.ts`, `src/domain/budget.ts`, `src/domain/guardian/`, `src/domain/runs.ts`, `docs/PRD.md`.

---

## 7. Implementation Status Matrix (Baseline `42cab2e`)

| Component | Current Status | Notes |
|---|---|---|
| Core Request Fulfillment, Completion Check, Waiting On, Activity, Access Revalidation & Cache Integrity (`P14`, `P19`) | `IMPLEMENTED_AND_LOCALLY_VERIFIED` | Verified on baseline `42cab2e` (`codex/round-6-integration`): **1,295 automated tests** (365 Node, 860 Vitest, 70 Python) and **9 local browser verification suites** passing. *(Separately, 342 submission package checks and 3 narration/caption variants pass.)* |
| Direct Anthropic Backend Adapter (`https://api.anthropic.com`) | `IMPLEMENTED_REQUIRES_LIVE_VERIFICATION` | Present in `manifest.yml` and `src/forge/anthropic.ts`; requires explicit encrypted `ANTHROPIC_API_KEY`, grants, and authorized live model evaluation. |
| Team Approvals Beyond `save_memory` (`P05`) | `PARTIALLY_INTEGRATED` | Positive team approvals currently cover user-executed `save_memory` locally; cross-executor Jira proof, low-risk label batch approval, and exception paths remain pending. |
| Proactive Report Scheduling Delivery (`P08`) | `PARTIALLY_INTEGRATED` | Policy configuration and `ReportDelivery` service exist (`src/forge/studio-report-delivery.ts`), while wiring to live events, scheduled re-evaluation, recipient permission re-checks, and idempotent delivery remains pending. |
| Remote Knowledge Excerpt Injection (`P10`) | `PARTIALLY_INTEGRATED` | Runtime prompts currently pass knowledge ID, title, and version metadata; remote source re-fetch and body excerpt citation injection require live wiring and verification. |
| Work Insights Source Completeness (`P15`) | `PARTIALLY_INTEGRATED` | `src/forge/studio-host.ts` does not yet pass `requestFacts`, and `dueHistory` persistence is pending; missing timestamps and bottlenecks remain explicitly marked unverified. |
| Unified Limit Enforcement & 70% Notifications (`P16`–`P17`) | `PARTIALLY_INTEGRATED` | Core safety/budget controls are locally verified; unified ceiling enforcement across all reservation/scheduler/model/release paths, 70% alert delivery, and live model pricing feeds remain pending. |
| Actual Jira Comment Posting & Field Changes (`write:jira-work`) | `DISABLED_BY_RELEASE_CONTROLS` | Intentionally excluded from `manifest.yml` until two-site live read-only verification passes. |
| Personal Task Conversion Live Writes (`P13`) | `DISABLED_BY_RELEASE_CONTROLS` | `src/forge/interactive.ts` exposes `convertPreview` and `convertReconcile` only; live Jira issue creation writes remain blocked. |
| Optional Guardian (`P18`) Automated Execution | `DISABLED_BY_RELEASE_CONTROLS` | Preferences are configurable and stored; automated Guardian review execution remains disabled pending multi-instance concurrency, isolation, and cost-reconciliation verification. |
| Confluence Live Reads & Native Binary Uploads (`P10`) | `PLANNED_OR_INCOMPLETE` | Mocked/extracted-JSON tested locally; requires additional Forge scopes and live binary upload handling. |
| Rovo Bonus Track (`rovo:agent` / `rovo:skill` / `rovo:action`) | `PLANNED_OR_INCOMPLETE` | Not declared in `manifest.yml`; pending Safety Reviewer / Project Owner adoption decision. |
