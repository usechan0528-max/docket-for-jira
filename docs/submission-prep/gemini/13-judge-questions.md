# Docket for Jira — Judge Questions & Answers (25 Q&As)

> **Purpose**: Concise, factually accurate English answers for Codegeist 2026 judges, Atlassian engineers, and technical reviewers. Every answer cites repository evidence and states its confidence level without unsupported claims.

---

### 1. What problem does Docket for Jira solve?
In Jira, workflow status (`Done`), reply acknowledgment (*"Saw this, will look later"*), explicit approval, and actual request fulfillment are four different things. Teams routinely mark issues `Done` while security reviews, QA reports, or final approvals remain unresolved or withdrawn in comment threads. Docket inspects shared issue content to track verifiable request fulfillment and lets users run permission-safe personal and project AI teams natively inside Jira.
- *Sources*: `docs/PRD.md`, `src/domain/requests/evaluate.ts` · *Confidence*: **High**

### 2. Why build this inside Jira instead of a standalone web app?
Because the evidence—issue descriptions, comment threads, approval replies, and permissions—already lives in Jira. Embedding Docket directly into Jira's Global Page, Project Page, Project Settings, Issue Panel, and Issue Context removes context switching and lets Docket enforce Jira's native user permissions (`api.asUser()`) on every read.
- *Sources*: `manifest.yml`, `docs/PRD.md`, `docs/UI_GUIDE.md` · *Confidence*: **High**

### 3. Why Atlassian Forge?
Forge provides native Jira UI extension points, `api.asUser()` user-context authentication, built-in Forge SQL (MySQL), Async Events queues for background processing, product/lifecycle/scheduled triggers, and encrypted backend environment variables—all deployed as a single cohesive package (`nodejs26.x`).
- *Sources*: `manifest.yml`, `docs/ARCHITECTURE.md` · *Confidence*: **High**

### 4. How does Docket differ from a generic Jira chatbot?
A generic chatbot answers ad-hoc prompts without persistent, evidence-backed fulfillment state or deterministic guardrails. Docket maintains structured request/evidence records (`Completion Check`, `Waiting On`, `Agent Activity`), separates Personal and Project AI Teams, treats all Jira text and model output as untrusted data, requires human approval before external writes, and enforces code-first safety and budget ceilings.
- *Sources*: `docs/PRD.md`, `docs/PERMISSIONS.md`, `src/domain/safety.ts` · *Confidence*: **High**

### 5. How does Docket differ from Jira Automation rules?
Jira Automation excels at deterministic field-and-transition triggers (*when status changes to X, update field Y*). It cannot interpret unstructured comment threads to distinguish an acknowledgment from an explicit approval, detect a conditional sign-off, catch a later approval withdrawal, or coordinate configurable multi-role AI teams with versioned plain-English Project Instructions.
- *Sources*: `docs/TEAM_AGENT.md`, `src/domain/requests/` · *Confidence*: **High**

### 6. How does request fulfillment work under the hood?
Docket's hybrid engine (`P19`) first runs deterministic server rules on shared issue content (excluding restricted comments). Where AI interpretation is needed and authorized, the model returns candidate extractions and source references only; server code then validates source IDs, timestamps, active project instruction version, and current permissions before committing the result and an `Agent Activity` entry atomically.
- *Sources*: `src/analysis.ts`, `src/domain/requests/engine.ts`, `src/domain/requests/validate.ts` · *Confidence*: **High** *(Live model evaluation pending)*

### 7. What prevents false approvals?
Three safeguards: (1) Docket explicitly separates Jira status, reply linkage, acknowledgment, and fulfillment; (2) Project Instructions can specify required evidence (such as a QA report link); and (3) AI models never generate ungrounded approvals—every `fulfilled` status must link to verifiable public comment evidence, and reviewers can inspect or correct it in `Agent Activity`.
- *Sources*: `docs/TEAM_AGENT.md`, `src/domain/requests/evaluate.ts` · *Confidence*: **High**

### 8. How is evidence verified?
Every extracted request and state transition references a specific Jira source comment ID, author, timestamp, verbatim quote (preserving original language), and active instruction version. In Knowledge (`P10`), citations are verified against source revisions—if a document changes, Docket flags `"Stale citation. Search again."` rather than serving outdated quotes.
- *Sources*: `src/domain/knowledge/knowledge.ts`, `test/round4-qa-studio.test.ts` · *Confidence*: **High**

### 9. How are conflicting statements or approval withdrawals handled?
When a later comment withdraws an earlier approval (or when conflicting business rules or reviewer corrections occur), Docket does not silently auto-approve. It transitions the request to a review/waiting state, logs a new top entry in `Agent Activity` citing the withdrawal comment, and marks the prior approval record as superseded.
- *Sources*: `docs/TEAM_AGENT.md`, `docs/ACCEPTANCE.md` (`A03`, `A21`), `src/domain/requests/` · *Confidence*: **High**

### 10. What happens when a user's Jira permissions change or are revoked?
Every read revalidates Jira access via `api.asUser()`. If a user loses browse permission on an issue or project, derived counts immediately exclude that data, open detail views reset to `AccessError`, pinned knowledge chunks are purged, and interrupted channel revocations are retried before any channel restoration (`src/forge/channel-commit.ts`).
- *Sources*: `src/index.ts`, `src/forge/permissions.ts`, `src/forge/channel-commit.ts`, `test/access.test.ts` · *Confidence*: **High** *(Live two-account check pending)*

### 11. How are restricted Jira comments handled?
Restricted comments (`visibility !== "public"`) are excluded **before** shared input fingerprinting, model prompts, summaries, citations, and counts. Docket never reveals whether restricted comments exist—every issue uniformly displays `"Based on shared issue content"`. If a public comment becomes restricted, derived results referencing it are invalidated.
- *Sources*: `src/forge/project-evidence.ts`, `docs/TEAM_AGENT.md`, `test/project-evidence.test.ts` · *Confidence*: **High**

### 12. How are private conversations and personal tasks protected?
Personal AI Teams (`area: "personal"`) and Project Shared AI Teams (`area: "project"`) use isolated storage keys, chats, memories, and task records and cannot auto-delegate to each other. In **My Tasks**, marking a task **AI-blocked** excludes it from AI search, summaries, memory, and reports—AI leaders cannot bypass that block.
- *Sources*: `src/forge/channels.ts`, `src/domain/workspace/private-tasks.ts`, `test/workspace-private-tasks.test.mjs` · *Confidence*: **High**

### 13. How are multiple AI agents coordinated safely?
Teams support up to 15 AI members in a single-level hierarchy (no nested sub-leaders), using either a human leader, an AI leader, or direct collaboration (`P02`, `P04`). Delegations inherit the root task's ID, path, depth limit, branching limit, and remaining budget; self-calls and cyclic delegations are rejected deterministically by the Safety Engine (`P16`).
- *Sources*: `docs/PRD.md`, `src/domain/delegation.ts`, `src/domain/runs.ts`, `src/domain/safety.ts` · *Confidence*: **High**

### 14. Why is shared project analysis useful alongside personal teams?
Shared project analysis (`P14`, `P19`) establishes a single, admin-governed source of truth for project rules, Completion Check, Waiting On, and Agent Activity—avoiding duplicated ingestion across team members while still filtering every view by each viewer's Jira permissions. Personal teams handle individual triage and cross-project planning without polluting shared project channels.
- *Sources*: `docs/TEAM_AGENT.md`, `docs/PRD.md` · *Confidence*: **High**

### 15. How does Docket control AI cost and prevent budget overruns?
`P17` enforces independent call-count and monetary limits across installation, project, personal, team, agent, root-task, and Guardian scopes. Before any model call, Docket atomically reserves worst-case estimated cost; concurrent requests competing for one remaining unit result in at most one reservation. If a call's cost cannot be estimated or billing outcome is unknown, execution is held until reconciled.
- *Sources*: `src/domain/budget.ts`, `test/budget.test.ts`, `test/billing-evidence.test.ts` · *Confidence*: **High** *(Live concurrent billing check pending)*

### 16. What happens during a model failure, rate limit (429), or missing grant?
Docket never silently falls back to an unauthorized provider or unapproved billing path. Missing grants hold execution cleanly; transient failures use bounded backoff retries; and if a write or billing outcome is `Unknown`, Docket holds state/reservation for reconciliation rather than blindly retrying. Rule-only deterministic checks continue to function without model calls.
- *Sources*: `src/forge/anthropic.ts`, `src/domain/actions/executor.ts`, `docs/submission/DEVPOST_SUBMISSION.md` · *Confidence*: **High**

### 17. What happens when Emergency Stop is triggered?
Emergency Stop (`P16`) immediately halts new runs, queued consumer jobs, and scheduled triggers (automated Guardian execution remains disabled by release controls in baseline `42cab2e`). Late responses from already-dispatched requests are prevented from triggering follow-up actions. Resuming requires explicit authorized admin action and does not automatically replay stale queued jobs.
- *Sources*: `src/forge/execution.ts`, `src/domain/safety-center/`, `test/safety.test.ts` · *Confidence*: **High**

### 18. How are duplicate actions and duplicate Jira events prevented?
Analysis jobs deduplicate on `project + issueId + sharedInputFingerprint + policyVersion + generation`, and action executions require an idempotency key plus optimistic `RevisionStore` version checks. Re-delivered Jira webhook events (such as `REL-109` in our demo dataset) are processed once with zero duplicate writes or duplicate Agent Activity entries.
- *Sources*: `src/analysis.ts`, `src/domain/actions/executor.ts`, `src/forge/database.ts` · *Confidence*: **High**

### 19. How does Docket protect against prompt injection in Jira comments or knowledge docs?
All Jira descriptions, comments, and connected knowledge documents are treated strictly as untrusted data, never executable instructions. Comments cannot alter project instructions, override safety ceilings, or grant permissions—and AI models have zero direct Jira write capability.
- *Sources*: `docs/PERMISSIONS.md`, `docs/TEAM_AGENT.md`, `src/domain/knowledge/knowledge.ts` · *Confidence*: **High**

### 20. What role does the optional Guardian (`P18`) play?
Guardian is an optional, event-driven oversight layer (`Off`, `Observe`, `Alert`, `Intervene`, `Protect`). Preferences are configurable and stored, while automated Guardian review execution remains **disabled by release controls** pending multi-instance concurrency, isolation, and cost-reconciliation verification. By design, it is never auto-invoked on normal runs, deterministic rule violations, or its own events, operates under a separate budget sub-limit, and cannot approve actions, change permissions, or write to Jira.
- *Sources*: `src/domain/guardian/`, `ui/shell/GuardianPreferences.tsx`, `test/guardian.test.mjs`, `docs/CLOSURE_INTEGRATION_REVIEW.md` · *Confidence*: **High** *(Disabled by release controls)*

### 21. How does the architecture scale across larger Jira projects?
`P19` separates initial paginated discovery (with checkpoints) from incremental event-driven and hourly reconciliation updates, deduplicating per-issue preprocessing across roles sharing the same access scope. Deterministic rule checks execute with 0 model calls. For callers with >50 projects or partial Jira feeds, Docket renders an explicit `Unavailable` state rather than incomplete counts.
- *Sources*: `docs/ARCHITECTURE.md`, `src/analysis.ts`, `src/forge/jira-evidence.ts` · *Confidence*: **Medium** *(Live 25+/large-project scale testing pending)*

### 22. What are Docket's current limitations?
1. Actual Jira comment posting (`write:jira-work`), Jira field changes, live personal task conversion writes (currently preview/reconcile only), and automated Guardian review execution remain **disabled by release controls** until two-site live read-only verification completes.
2. Several runtime paths remain **partially integrated** on baseline `42cab2e`: positive team approvals beyond user-executed `save_memory`, `ReportDelivery` live event/scheduler wiring, full remote knowledge excerpt injection (current prompts pass ID/title/version metadata), Work Insights `requestFacts`/`dueHistory` source completeness, and unified safety/budget ceiling enforcement across all paths.
3. The historical multi-build official QA rollup stands at **169 passed, 0 failed, 11 blocked** (not a frozen release certification); two independent fresh installs, live multi-account isolation, and live model evaluation remain pending.
4. Native Confluence live reads and native binary PDF/DOCX/Excel uploads are not in the current manifest, and `T09` usability research was explicitly excluded for Codegeist 2026.
- *Sources*: `manifest.yml`, `docs/CLOSURE_INTEGRATION_REVIEW.md`, `docs/submission/RELEASE_CHECKLIST.md` · *Confidence*: **High**

### 23. What remains unfinished before final submission?
Completing the final integrated build freeze, two-site live read-only verification (`M01`–`M10`, `T01`–`T08`), authorized live model evaluation, live 4-surface UI acceptance, fresh reviewer installation link verification, live Jira Cloud screenshot & `< 5 min` video capture, final Rovo adopt/skip decision, and explicit owner submission approval.
- *Sources*: `docs/submission/RELEASE_CHECKLIST.md`, `12-submission-checklist.md` · *Confidence*: **High**

### 24. How can reviewers reproduce the demonstration safely?
Install the frozen app via `[CONFIRM FINAL INSTALLATION URL]` on a synthetic Jira Cloud test site, seed the fictional `REL` (*Atlas Payments Release*) dataset from `10-demo-data-plan.md` (no real customer data), and follow the 2-minute, 5-minute, or 10-minute walkthrough in `04-reviewer-guide.md`.
- *Sources*: `04-reviewer-guide.md`, `10-demo-data-plan.md` · *Confidence*: **High** *(Pending final installation URL)*

### 25. What would the next version improve?
Controlled activation of human-approved Jira writes (`write:jira-work`) after live read-only verification, native Confluence and binary document connectors with full Forge scopes, optional Rovo agent/skill interoperability if adopted, formal retention/uninstall automation, and expanded multi-provider model routing with verified per-model pricing ledgers.
- *Sources*: `docs/PRD.md`, `docs/ARCHITECTURE.md` · *Confidence*: **High**
