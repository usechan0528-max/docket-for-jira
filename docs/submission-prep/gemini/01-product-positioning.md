# Docket for Jira — Product Positioning

> **Document Status**: Draft for Codegeist 2026 submission preparation (`docs/submission-prep/gemini/01-product-positioning.md`).
> **Scope**: Full product target (`P01`–`P19`, `docs/PRD.md`, `docs/SPEC.md`).
> **Accuracy Notice**: All capabilities below distinguish between implemented/locally verified behavior, partially integrated runtime paths, release-gated controls (such as live Jira writes and automated Guardian execution), and live-verification-pending items on baseline `42cab2e`. See [11-claims-register.md](./11-claims-register.md) for claim-by-claim evidence.

---

## 1. One-Sentence Product Description

Docket for Jira is a native Atlassian Forge application that embeds evidence-based request tracking and configurable personal and project AI teams inside Jira, separating issue status from actual acknowledgment, approval, and fulfillment.

---

## 2. Three Alternative Product Taglines

1. **Tagline A (Core Problem Focus)**: *Done in Jira does not mean fulfilled—track real approvals and build your AI team inside Jira.* (97 characters)
2. **Tagline B (Product Vision Focus)**: *Build your AI team for Jira, grounded in verifiable issue evidence and strict permission boundaries.* (100 characters)
3. **Tagline C (Concise / Action-Oriented)**: *Evidence-backed completion checks and permission-safe AI teams, native to Jira.* (78 characters)

---

## 3. Elevator Pitch (~30 Words)

Jira status shows workflow movement, not whether requests were actually fulfilled. Docket for Jira checks issue evidence, surfaces unresolved approvals, and lets users run permission-safe personal and project AI teams inside Jira.

*(33 words)*

---

## 4. Short Introduction (~75 Words)

Software teams frequently mark Jira issues **Done** while security reviews, QA reports, or release approvals remain unresolved in comment threads. Docket for Jira runs natively inside Jira on Atlassian Forge to distinguish issue status, reply acknowledgment, explicit approval, and actual request fulfillment. Users can inspect verifiable evidence in an issue panel, track open obligations in Waiting On, and configure isolated personal and shared project AI teams with human approval gates, execution limits, and per-user permission checks.

*(76 words)*

---

## 5. Product Overview (~150 Words)

In busy Jira projects, critical commitments live in comments rather than workflow fields. An issue can move to **Done** while a named approver has only acknowledged a thread without granting approval, or after an earlier approval was withdrawn.

**Docket for Jira** addresses this gap directly inside Jira through four Forge surfaces: a Global Workspace, a Project AI Team page, Project Settings, and an Issue Completion Check panel. Docket extracts requests, links verifiable evidence from shared issue content, and separates Jira status from actual fulfillment. Teams see what was requested, who is responsible, what evidence exists, and what remains unresolved—without mutating Jira status automatically.

Beyond completion checking, Docket introduces configurable AI teams (`P01`–`P19`): individuals can organize private personal AI teams across selected projects, while project administrators govern a single shared Project AI Team. Strict isolation, per-request Jira permission checks (`asUser()`), explicit human approvals, execution limits, and budget controls keep every workflow auditable and under human control.

*(156 words)*

---

## 6. Detailed Product Explanation (~300 Words)

Modern delivery teams rely on Jira to track work, yet Jira's workflow status field rarely tells the whole story. A developer may transition a release ticket to **Done** once code reaches staging, even though a security scan link is missing, QA requested a re-check, or the release approver only replied "I'll take a look later." When approvals are buried in long comment threads—or quietly withdrawn after a regression—teams face late surprises, duplicated follow-ups, and unclear ownership.

**Docket for Jira** is a native Atlassian Forge application built to close the gap between Jira status and real-world fulfillment. Rather than acting as an unconstrained chatbot or replacing Jira workflows, Docket inspects shared issue content to answer eight operational questions:

1. **What was requested?** (Approvals, deliverables, or answers extracted from issue context.)
2. **Who is responsible?** (Named requesters, responders, and reviewers.)
3. **What evidence exists?** (Verbatim quotes and source references preserved in their original language.)
4. **Was a reply received?** (Reply linkage tracked independently from fulfillment.)
5. **Was the request actually fulfilled?** (Explicit approval or required artifact verified against project rules.)
6. **What remains unresolved?** (Open requests, missing evidence, or withdrawn approvals surfaced in **Waiting On** and **Completion Check**.)
7. **Who should follow up?** (Role-scoped views—Waiting on me, Waiting on others, Team waiting—and human-reviewed follow-up drafts.)
8. **What actions require human approval?** (Explicit confirmation in the **Approval Inbox** before any external write or state change.)

Docket pairs this evidence engine with configurable AI teams targeting `P01`–`P19`. Users can assemble personal AI teams in **AI Studio** from 11 base roles and 9 team templates, connect reusable skills and approved knowledge sources, and manage private tasks alongside Jira work—while keeping personal workspaces strictly isolated from shared Project AI Teams. Execution is governed by a deterministic Safety Engine (`P16`), atomic Usage & Budget reservations (`P17`), optional Event-driven Guardian preferences (`P18`, disabled by release controls in the current baseline), and a hybrid shared analysis engine (`P19`). Live Jira writes remain disabled by release controls pending live read-only verification.

*(315 words)*

---

## 7. Primary User Problems

1. **Status-vs.-Fulfillment Mismatch**: Jira issues are marked **Done** while requested approvals, QA artifacts, or follow-up answers remain incomplete in comments.
2. **Acknowledgment Mistaken for Approval**: Replies such as "Looks good, I'll check later" or "LGTM" (code review only) are confused with explicit release sign-off.
3. **Missed Approval Withdrawals**: When a reviewer revokes an earlier approval due to a new defect or staging alert, the workflow status rarely reverts automatically.
4. **Fragmented Personal Obligations**: Commitments made across multiple Jira projects, comment threads, and private tasks are scattered, forcing manual tracking.
5. **Unverified AI Outputs and Permission Leakage**: Generic AI assistants often summarize without citing evidence, ignore Jira visibility restrictions, or blur private notes with shared team views.
6. **Uncontrolled Automation Risk**: Allowing AI agents to post comments or change Jira fields without version checks, budgets, or human confirmation risks duplicate writes and unintended changes.

---

## 8. Target Personas

| Persona | Core Responsibility | Key Friction in Jira | How Docket Helps |
|---|---|---|---|
| **Individual Contributor (Developer / Engineer)** | Delivers code, answers review requests, tracks personal commitments across projects | Obligations buried in mentions across multiple projects; unclear which comments still block a release | Consolidates Jira items and private tasks in **My Tasks** (`P12`–`P13`), surfaces exact open requests in **Completion Check**, and keeps private notes strictly off-limits to shared teams. |
| **Project Manager** | Coordinates deliverables, dependencies, and cross-team handoffs | Manually chasing status updates, reconciling conflicting interpretations of team rules, and repeating follow-ups | Uses **Waiting On** (`P14`) to distinguish *Waiting on me*, *Waiting on others*, and *Team waiting*; configures shared **Project instructions** and previews rule changes before publishing. |
| **Engineering Manager** | Oversees multiple workstreams, delivery risk, and team workload | Hard to see hidden approval bottlenecks without reading every comment thread; needs governance over AI usage | Reviews **Project Overview**, **Risks**, **Agent Activity**, and **Safety Center / Budget** controls (`P16`–`P17`) without accessing private individual workspaces. |
| **QA Engineer** | Verifies test evidence, regression results, and acceptance criteria | Issues close before test reports are linked; withdrawn QA sign-offs are overlooked | Inspects **Completion Check** evidence quotes, uses the **QA Engineer** role and **Private release team** (`PM -> QA -> PM`) to verify required artifacts before release. |
| **Release Manager** | Enforces release gates (security, QA, final sign-off) across tickets | High stakes when a `Done` ticket still lacks explicit final approval or has a withdrawn sign-off | Tracks release readiness across issues, detects approval withdrawals in **Agent Activity**, and verifies every gate against verbatim comment evidence. |
| **Cross-Functional Team Leader** | Aligns product, engineering, QA, and security across multiple projects | Re-explaining reporting formats and review procedures in every new project | Builds reusable AI teams and **Skills** (`P03`, `P09`) in **AI Studio** and deploys them to new projects without carrying over prior project data or permissions. |

---

## 9. Jobs to Be Done (JTBD)

1. *When a Jira issue is marked **Done** before a release*, I want to verify whether every requested review, artifact, and approval was actually fulfilled so that we do not ship with unresolved obligations.
2. *When a stakeholder replies to a request*, I want to distinguish acknowledgment from explicit approval—and detect if an approval is later withdrawn—so that our team acts on current, verified intent.
3. *When I work across multiple Jira projects*, I want a single personal workspace combining my Jira obligations, private tasks, and personal AI assistants without exposing my private notes to project channels.
4. *When I manage a Jira project*, I want one shared Project AI Team governed by explicit, versioned project instructions so that every authorized member sees consistent, evidence-backed tracking.
5. *When an AI agent proposes a Jira comment or field update*, I want to review the exact target, diff, evidence, and expiration in an **Approval Inbox** before anything is written so that humans remain accountable.
6. *When operating AI workflows at scale*, I want deterministic execution limits, budget reservations, and an Emergency Stop so that runaway loops, duplicate writes, or unexpected model spend are prevented.

---

## 10. Product Differentiation

Docket for Jira is designed around verifiable operational boundaries rather than open-ended chat:

- **Fulfillment vs. Status**: Separates Jira workflow status, reply linkage, and request fulfillment (`P14`), refusing to generate unverified approvals or silently alter Jira status.
- **Native Forge Multi-Surface Integration**: Operates inside Jira (`jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`, `jira:issueContext`) using Atlassian Design System conventions—no separate external web app signup required.
- **Dual-Scope Isolation (`P01`–`P02`)**: Clearly separates **Personal AI Teams** (owned by an individual, linked to 0+ projects) from the single **Project Shared AI Team** (governed by project administrators), prohibiting automatic cross-delegation or private data transfer.
- **Per-User Permission Revalidation**: Evaluates Jira access per request via `asUser()`, excludes restricted comments (`visibility !== "public"`) from shared analysis, and revokes derived counts immediately when access is lost.
- **Deterministic Governance (`P16`–`P19`)**: Code-first safety rules, root-task budget inheritance, atomic reservation, optional Event-driven Guardian oversight, and hybrid shared analysis that processes deterministic rules without unnecessary model calls.

*(Note: Docket does not claim benchmarked productivity gains, cost-reduction percentages, or superiority over specific commercial competitors. All differentiation points describe observable architectural properties.)*

---

## 11. Distinction Between Core Operating Concepts

| Concept | Scope & Ownership | Purpose | Strict Boundaries |
|---|---|---|---|
| **Personal AI Teams** (`P01`, `P03`, `P06`–`P08`) | Owned by an individual user; explicitly linked to 0 or more Jira projects | Personal triage, private task tracking, custom workflows, and cross-project briefings | Never automatically delegate to a Project Shared AI Team; never share private tasks, chats, or memories without explicit user action. |
| **Shared Project Analysis** (`P02`, `P14`, `P19`) | One shared Project AI Team per Jira project; configured by Project Administrators | Consistent project-wide request extraction, Completion Check, Waiting On, and Agent Activity | Restricted to shared issue content; excludes restricted comments; revalidates every viewer's Jira access on every read. |
| **Human Approval** (`P05`) | Executed by designated human approvers / requesters in **Approval Inbox** | Explicit review of target, final text, diff, evidence, and expiry before any external write | AI models hold zero direct posting authority; positive team approvals currently cover user-executed `save_memory` locally, while live Jira comment posting, Jira field changes, and personal task conversion writes remain `DISABLED_BY_RELEASE_CONTROLS` (`write:jira-work` omitted). |
| **Configurable Execution Controls** (`P16`–`P18`) | Enforced deterministically by the server (Safety Engine, Usage & Budget, Guardian preferences) | Prevent runaway delegation, duplicate actions, stale writes, and budget overruns | Cannot be bypassed by prompts, project instructions, leader presets, or P05 exceptions; Emergency Stop halts queued runs and scheduled triggers immediately. Automated Guardian execution (`P18`) remains disabled by release controls pending multi-instance concurrency and cost verification. |

---

## 12. First-Use Experience

1. **Instant Value on an Existing Issue**: A user opens a `Done` Jira issue and checks the **Completion Check** issue panel (`docket-issue` / `docket-issue-context`). Even before building any custom agent, Docket shows whether requests in that issue are fulfilled or waiting, alongside verbatim comment quotes.
2. **Project-Level Visibility**: Opening the **Docket** Project Page (`docket-project`) reveals **Waiting On** (grouped by *Waiting on me*, *Waiting on others*, *Team waiting*, and review items) and **Agent Activity** showing why a request's state changed.
3. **Guided Personal Team Setup**: Opening **My Workspace** (`docket-global`) lets a user choose a template in **AI Studio** (such as *Release Management* or *Project Management*), preview behavior in the zero-write **Playground**, and deploy a personal team without exposing private tasks to anyone else.
4. **Safe Defaults**: Read-only analysis is the baseline; Jira writes, Guardian, and Work Insights are disabled or opt-in by default until explicitly authorized.

---

## 13. Long-Term Product Vision

Beyond the Codegeist 2026 `P01`–`P19` scope, Docket is architected so that agent role definitions, skill workflows, and execution policies remain decoupled from the Jira adapter (`docs/PRD.md`, `docs/ARCHITECTURE.md`):

- **Expanded Atlassian & External Connectors (`PLANNED`)**: Native Confluence read scopes, optional Rovo agent/skill integration (subject to adoption decision), and governed MCP / external API extensions for skills.
- **Broader Enterprise Governance (`PLANNED`)**: Organization-wide template sharing, configurable retention policies, and multi-provider model routing with verified per-model pricing ledgers.
- **Evidence-First Delivery Intelligence (`PLANNED`)**: Extending verifiable request-and-fulfillment tracking across the full software lifecycle while preserving the core invariant: **humans approve actions, and every AI conclusion links back to verifiable, permission-checked source evidence.**
