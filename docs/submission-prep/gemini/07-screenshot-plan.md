# Docket for Jira — Screenshot & Visual Asset Plan

> **Status**: **CAPTURE PLAN — NO LIVE SCREENSHOTS FABRICATED OR CAPTURED YET**.
> **Policy**: All final submission screenshots must be captured on a live Jira Cloud test site running the frozen submission build (`[CONFIRM FINAL BUILD VERSION]`) using synthetic `REL` (*Atlas Payments Release*) data. Do not modify production UI to stage screenshots, and do not present local mock-harness renders as live Jira Cloud screenshots.

---

## 1. Prioritized Screenshot Asset List (14 Candidate Assets)

### `SS-01` — Main Workspace Overview
- **Recommended Filename**: `SS-01-main-workspace-overview.png`
- **Purpose**: Introduce the native Global Page (`docket-global` — **My Workspace**) showing Personal scope, quick destinations (*Plan your day*, *Build and learn*), and Overview cards.
- **Priority**: `P0` (Required for Devpost & README)
- **Required Application State**: Authenticated as `Mina Park` on `docket-global`; 1 deployed personal team, 2 personal tasks, Jira evidence feed healthy.
- **Required Synthetic Data**: `REL` project linked to Mina's personal team; synthetic task `"Verify Q4 vendor checklist"`.
- **Recommended Viewport**: `1440 x 900` (desktop standard)
- **Appearance**: Jira Light theme (primary); optional Dark theme companion (`SS-01-dark.png`)
- **Exact Capture Steps**: Navigate to Jira top bar -> **Apps -> Docket** -> click **Overview** -> wait for `Checking access…` to settle.
- **Areas to Crop**: Crop browser chrome and Jira site URL bar if containing personal test subdomain; keep Jira top nav and Docket scope header (`Personal`) visible.
- **Suggested English Caption**: *Docket's Global Workspace (`docket-global`) brings together personal AI teams, My Tasks, Approval Inbox, and workspace overview inside Jira.*
- **Accessibility Alt Text**: *Screenshot of Docket for Jira Global Workspace Overview in Jira Light theme showing Personal scope header, navigation destinations, and active personal team cards.*
- **Sensitive Information to Exclude**: Personal email addresses, real Atlassian account IDs, non-synthetic project names, browser bookmarks/extensions.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/overview/OverviewView.tsx`, `ui/shell/Destinations.tsx`); live capture requires `[CONFIRM LIVE VERIFICATION]`.
- **Can Be Captured Locally?**: Yes (against local mock Bridge for layout preview only, clearly labeled under `assets/local/` — **never** used as live submission proof).

### `SS-02` — Jira Issue Completion Check (`REL-101`)
- **Recommended Filename**: `SS-02-completion-check-issue-panel.png`
- **Purpose**: Hero visual demonstrating the core value proposition: `REL-101` marked `Done` in Jira while Docket shows `2/3 fulfilled, 1 waiting`.
- **Priority**: `P0` (Hero screenshot — #1 in submission gallery)
- **Required Application State**: `REL-101` open in Jira with **Completion Check** (`docket-issue` / `docket-issue-context`) visible alongside the Jira `Done` status badge.
- **Required Synthetic Data**: `REL-101` (`REQ-101-SEC` fulfilled, `REQ-101-QA` fulfilled, `REQ-101-APP` acknowledged/waiting, restricted `CMT-101-5` excluded).
- **Recommended Viewport**: `1440 x 900` (with issue panel at ~`320px–420px` width)
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open `REL-101` -> verify Jira status reads `Done` -> open **Completion Check** panel -> ensure all 3 requests are visible.
- **Areas to Crop**: Keep Jira issue key (`REL-101`), `Done` status lozenge, and full Completion Check panel in one frame.
- **Suggested English Caption**: *REL-101 is marked Done in Jira, but Docket's Completion Check panel highlights an unresolved final release approval without altering Jira status.*
- **Accessibility Alt Text**: *Jira issue REL-101 showing status Done alongside Docket's Completion Check panel listing two fulfilled requests and one waiting approval.*
- **Sensitive Information to Exclude**: Restricted admin comment `CMT-101-5` (must be absent), real Jira site URL, user emails.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/ProjectPages.tsx`); live model interpretation requires `[CONFIRM MODEL PROVIDER]`.
- **Can Be Captured Locally?**: Yes (mock fixture only for layout verification).

### `SS-03` — Evidence-Backed Request Details
- **Recommended Filename**: `SS-03-evidence-backed-request-details.png`
- **Purpose**: Show expanded request details on `REL-101` quoting Priya Nair's acknowledgment (`CMT-101-4`) verbatim alongside `"Based on shared issue content"`.
- **Priority**: `P0`
- **Required Application State**: `REQ-101-APP` expanded inside Completion Check showing verbatim quote, author, timestamp, and reason it is acknowledged rather than approved.
- **Required Synthetic Data**: `REL-101` comments `CMT-101-2`, `CMT-101-3`, `CMT-101-4`.
- **Recommended Viewport**: `1280 x 800` (or tight crop around issue panel)
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: From `SS-02`, expand `REQ-101-APP` detail card and verify verbatim quote and shared-content notice are legible.
- **Areas to Crop**: Focus tightly on Completion Check detail view so quote text is readable without zooming.
- **Suggested English Caption**: *Every Docket assessment links directly to verbatim comment evidence, distinguishing acknowledgment from explicit release approval.*
- **Accessibility Alt Text**: *Expanded Docket request detail for REQ-101-APP quoting Priya Nair's reply verbatim and explaining why explicit approval is still pending.*
- **Sensitive Information to Exclude**: Internal admin notes, account tokens, private notes.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED`; live model output depends on `[CONFIRM MODEL PROVIDER]`.
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-04` — Waiting On (Project Page)
- **Recommended Filename**: `SS-04-waiting-on-project-page.png`
- **Purpose**: Show project-wide aggregation of open requests across `REL-101`, `REL-103`, `REL-104`, `REL-106`, separated into *Waiting on me*, *Waiting on others*, and *Team waiting*.
- **Priority**: `P0`
- **Required Application State**: `docket-project` -> **Waiting On** loaded as `Mina Park`.
- **Required Synthetic Data**: `REL-101` (acknowledged/waiting), `REL-103` (conditional), `REL-104` (missing evidence), `REL-106` (overdue).
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open Project `REL` -> **Docket** -> click **Waiting On** -> select *Waiting on others* or *Team waiting*.
- **Areas to Crop**: Keep `Project · REL` scope indicator, tab bar, and full table rows visible.
- **Suggested English Caption**: *Waiting On aggregates open requests across the project using the same evidence records as Completion Check, filtered per viewer's Jira permissions.*
- **Accessibility Alt Text**: *Docket Waiting On view for project REL listing open approval and evidence requests with responders, due dates, and fulfillment states.*
- **Sensitive Information to Exclude**: Admin-only issue `REL-108` if capturing non-admin view; real site URL.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/ProjectPages.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-05` — Agent Activity (Approval & Withdrawal Audit Trail)
- **Recommended Filename**: `SS-05-agent-activity.png`
- **Purpose**: Show chronological judgment history on `REL-101`, including explicit approval (`CMT-101-6`), subsequent withdrawal (`CMT-101-7`), superseded badge, and active instruction version (`v1`).
- **Priority**: `P0`
- **Required Application State**: `docket-project` -> **Agent Activity** after Transition A and Transition B.
- **Required Synthetic Data**: `REL-101` approval and withdrawal sequence.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open Project `REL` -> **Docket** -> click **Agent Activity** -> expand top withdrawal entry.
- **Areas to Crop**: Keep top 3–4 activity rows and detail pane visible.
- **Suggested English Caption**: *Agent Activity records why a request's state changed—linking approval withdrawals, superseded prior approvals, verbatim quotes, and rule versions.*
- **Accessibility Alt Text**: *Docket Agent Activity timeline showing a release approval withdrawal at the top and the earlier approval marked as superseded.*
- **Sensitive Information to Exclude**: Any restricted comment quotes or internal IDs.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/ProjectPages.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-06` — AI Team Messenger & Private Release Room
- **Recommended Filename**: `SS-06-ai-team-messenger.png`
- **Purpose**: Demonstrate structured multi-agent collaboration in Messenger / Private Release Team (`PM -> QA -> PM`) with scope isolation badge.
- **Priority**: `P1`
- **Required Application State**: `docket-project` -> **Private release team** (or `docket-global` -> **Open Messenger**) with a synthetic release readiness thread.
- **Required Synthetic Data**: Synthetic `REL-101` release review thread (`PM` requesting QA evidence, `QA` replying with `CMT-101-3` citation).
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Private release team** or **Open Messenger** -> select room -> ensure scope banner and cited thread are visible.
- **Areas to Crop**: Keep room list, active thread, and scope isolation banner visible.
- **Suggested English Caption**: *Teams collaborate with specialized AI roles in scoped Messenger channels and private PM-to-QA release review rooms without cross-team data leakage.*
- **Accessibility Alt Text**: *Docket Messenger interface showing a scoped release review conversation between PM and QA agents referencing REL-101.*
- **Sensitive Information to Exclude**: Real user names, real project keys, API keys.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/messenger/Messenger.tsx`, `ui/messenger/ReleaseRoom.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-07` — Agent and Team Studio (with Playground Preview)
- **Recommended Filename**: `SS-07-agent-team-studio.png`
- **Purpose**: Showcase configurable AI teams (11 base roles, 9 templates, max 15 AI members, zero-write Playground preview).
- **Priority**: `P1`
- **Required Application State**: `docket-global` -> **Studio** showing template selector or *Release Management* team configuration + Playground preview result.
- **Required Synthetic Data**: Synthetic `"My Release Team"` personal deployment.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Apps -> Docket -> Studio** -> select team -> run Playground preview on synthetic `REL-101` prompt.
- **Areas to Crop**: Keep team roster, version controls, and Playground output visible.
- **Suggested English Caption**: *AI Studio lets users assemble Personal or Shared AI Teams from 11 roles and 9 templates and test routing in a zero-write Playground before deploying.*
- **Accessibility Alt Text**: *Docket AI Studio showing team templates, agent role assignments, and a Playground preview output with zero operational writes.*
- **Sensitive Information to Exclude**: Personal tokens, real org names.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/studio/StudioView.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-08` — My Tasks (with AI-Blocked Private Task)
- **Recommended Filename**: `SS-08-my-tasks.png`
- **Purpose**: Highlight unified personal task management (`P12`–`P13`) and per-task **AI-blocked** privacy control.
- **Priority**: `P1`
- **Required Application State**: `docket-global` -> **My Tasks** displaying Jira items alongside a synthetic **AI-blocked** private task.
- **Required Synthetic Data**: `PRIV-1` (`"Verify Q4 vendor checklist"`, AI-blocked) + linked `REL-101` obligation.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Apps -> Docket -> My Tasks** -> show AI-blocked badge and task detail.
- **Areas to Crop**: Keep `Personal` scope header and task privacy controls visible.
- **Suggested English Caption**: *My Tasks unifies Jira obligations with private personal tasks—letting users mark sensitive items AI-blocked so they never enter AI summaries or shared teams.*
- **Accessibility Alt Text**: *Docket My Tasks page showing a personal task marked AI-blocked alongside Jira release obligations.*
- **Sensitive Information to Exclude**: Real personal notes or real customer issues.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/PersonalPages.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-09` — Approval Inbox
- **Recommended Filename**: `SS-09-approval-inbox.png`
- **Purpose**: Demonstrate human-in-the-loop governance (`P05`): proposed action target, final text, before/after diff, evidence, and expiry.
- **Priority**: `P0`
- **Required Application State**: `docket-global` or `docket-project` -> **Approval Inbox** displaying a pending follow-up proposal (or read-only copy-only review card).
- **Required Synthetic Data**: Synthetic follow-up draft for `REL-101` (`REQ-101-APP`).
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Approval Inbox** -> select pending approval item -> show diff, evidence citation, and approve/reject controls.
- **Areas to Crop**: Keep full approval card and metadata header visible.
- **Suggested English Caption**: *Approval Inbox enforces human accountability—showing exact targets, final text, supporting evidence, and expiration before any external Jira write.*
- **Accessibility Alt Text**: *Docket Approval Inbox displaying a proposed follow-up action for REL-101 with target details, draft body, evidence link, and human confirmation controls.*
- **Sensitive Information to Exclude**: Real emails, tokens.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/PersonalPages.tsx`); positive team approvals currently cover user-executed `save_memory` locally, while live Jira comment/field/task-conversion writes remain disabled by release controls.
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-10` — Skill Library & Builder
- **Recommended Filename**: `SS-10-skill-library.png`
- **Purpose**: Show 57 built-in skills across 9 categories and visual Skill Builder guardrails.
- **Priority**: `P2`
- **Required Application State**: `docket-global` -> **Skills** with `"release"` search filter or category list visible.
- **Required Synthetic Data**: Built-in catalog (`src/domain/skills/catalogSkills.ts`).
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Apps -> Docket -> Skills** -> display catalog and one expanded skill definition.
- **Areas to Crop**: Keep search input, skill count/cards, and builder trigger visible.
- **Suggested English Caption**: *Skill Library includes 57 built-in skills and a guarded Skill Builder for reusable multi-step procedures.*
- **Accessibility Alt Text**: *Docket Skill Library displaying built-in software delivery skills and search controls.*
- **Sensitive Information to Exclude**: None (built-in catalog only).
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/skills/SkillsView.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-11` — Knowledge & Long-Term Memory
- **Recommended Filename**: `SS-11-knowledge-and-memory.png`
- **Purpose**: Show citation verification (`Verify citations`), explicit `/remember` approval items, and `Run without memory` toggle.
- **Priority**: `P2`
- **Required Application State**: `docket-global` -> **Knowledge** with 1 synthetic Markdown release checklist connected and 1 approved project-scoped memory.
- **Required Synthetic Data**: Synthetic `"Release Rollback Checklist.md"` and project-scoped preference `"Exclude weekends from release reminders"`.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Apps -> Docket -> Knowledge** -> show connected source citation status and Memory panel.
- **Areas to Crop**: Keep both Knowledge sources and Memory approval controls legible.
- **Suggested English Caption**: *Knowledge treats external sources as untrusted reference data with stale-citation checks, while Long-Term Memory requires explicit approval per item.*
- **Accessibility Alt Text**: *Docket Knowledge and Memory view showing a connected Markdown checklist with citation verification and explicit memory approval controls.*
- **Sensitive Information to Exclude**: Any real internal docs or PII.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/knowledge/KnowledgeMemoryView.tsx`); remote knowledge excerpt re-fetch remains partially integrated (current prompts pass ID, title, and version metadata).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-12` — Work Insights & Coach (Opt-In)
- **Recommended Filename**: `SS-12-work-insights-coach.png`
- **Purpose**: Show opt-in personal 30-day comparison table (`coach-table`) and bounded coaching suggestions with zero team rankings.
- **Priority**: `P2`
- **Required Application State**: `docket-global` -> **Coach** after user opts in, displaying accessible comparison table and `Balanced` (<= 3/week) indicator.
- **Required Synthetic Data**: Synthetic 30-day task completion sample for `Mina Park`.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme (also good candidate for Dark theme check)
- **Exact Capture Steps**: Open **Apps -> Docket -> Coach** -> opt in -> capture accessible comparison table and consent revocation button.
- **Areas to Crop**: Keep consent controls and comparison table clearly readable.
- **Suggested English Caption**: *Opt-in Work Insights and Coach provide personal 30-day trend tables and bounded suggestions—never team rankings or manager auto-reports.*
- **Accessibility Alt Text**: *Docket Work Insights and Coach interface showing an accessible 30-day comparison table and explicit consent management controls.*
- **Sensitive Information to Exclude**: Real employee metrics or names.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/coach/CoachView.tsx`); source completeness (`requestFacts` forwarding and `dueHistory` persistence) remains partially integrated so missing metrics display as unverified.
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-13` — Safety & Execution Controls (Emergency Stop)
- **Recommended Filename**: `SS-13-safety-execution-controls.png`
- **Purpose**: Show deterministic installation-level **Execution Control** (`Emergency Stop` / `Resume`) and Safety/Budget governance (`P16`–`P17`).
- **Priority**: `P1`
- **Required Application State**: `docket-global` logged in as Jira Admin showing `ExecutionControl` panel.
- **Required Synthetic Data**: Synthetic installation status (`Active` with Emergency Stop control visible).
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Apps -> Docket** as Jira Admin -> locate **Execution Control** panel -> capture clean active state.
- **Areas to Crop**: Keep status badge, Emergency Stop button, and scope label visible.
- **Suggested English Caption**: *Jira Administrators have a deterministic Emergency Stop that immediately halts queued runs and scheduled triggers (automated Guardian execution remains disabled by release controls).*
- **Accessibility Alt Text**: *Docket Execution Control panel displaying active installation status and Emergency Stop governance button.*
- **Sensitive Information to Exclude**: Installation UUID if sensitive, admin emails.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/ExecutionControl.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

### `SS-14` — Project Settings (`Agent Settings` & Instruction Preview)
- **Recommended Filename**: `SS-14-project-settings.png`
- **Purpose**: Show Project Admin controls (`docket-settings`): Automatic/Manual mode, Pause/Resume, daily limit, and side-by-side **Project instructions** Preview.
- **Priority**: `P1`
- **Required Application State**: `docket-settings` logged in as `Mina Park` (`ADMINISTER_PROJECTS`) with a draft instruction Preview open.
- **Required Synthetic Data**: `REL` project instruction draft requiring QA report links.
- **Recommended Viewport**: `1440 x 900`
- **Appearance**: Jira Light theme
- **Exact Capture Steps**: Open **Project `REL` -> Project settings -> Docket** -> click **Preview** on draft instruction -> capture side-by-side comparison.
- **Areas to Crop**: Keep Jira project settings header, mode/pause controls, and instruction preview diff visible.
- **Suggested English Caption**: *Project Admins configure analysis mode, daily limits, and versioned Project Instructions—previewing rule changes against shared examples before publishing.*
- **Accessibility Alt Text**: *Docket Agent Settings page in Jira Project Settings showing analysis mode toggles, Pause button, and a Project Instructions preview comparison.*
- **Sensitive Information to Exclude**: Real admin usernames, internal site URLs.
- **Implementation Dependency**: `IMPLEMENTED` / `LOCALLY_VERIFIED` (`ui/shell/ProjectPages.tsx`).
- **Can Be Captured Locally?**: Yes (mock fixture only).

---

## 2. Thumbnail Concepts (3 Options for Devpost / YouTube)

1. **Concept T1 — "Done ≠ Fulfilled" Split Contrast (Recommended)**:
   - Left side: Crisp Jira `Done` status badge on `REL-101`.
   - Right side: Docket **Completion Check** card showing `2/3 fulfilled · 1 waiting` with highlighted *"Acknowledged ≠ Approved"* callout.
   - Headline: **Done in Jira ≠ Fulfilled** · Sub-badge: *Native on Atlassian Forge*.
2. **Concept T2 — "Build Your AI Team for Jira" Multi-Surface Mosaic**:
   - Foreground: Completion Check panel; background angled cards showing AI Studio and Approval Inbox.
   - Headline: **Docket for Jira** · Subhead: *Evidence-Backed AI Teams*.
3. **Concept T3 — Clean Atlassian Design System Card**:
   - Minimal white/blue Atlassian-aligned layout with Docket icon, `REL-101` evidence quote snippet, and 3 crisp pillars: *Evidence · Permissions · Human Approval*.

---

## 3. Submission Banner Concepts (3 Options)

1. **Banner B1 — Release Gate Narrative**: Wide 16:9 banner pairing `REL-101` Completion Check on the left with Waiting On and Agent Activity on the right; caption: *"Separate Jira Status from Real Fulfillment."*
2. **Banner B2 — Dual-Scope Architecture Visual**: Side-by-side framing of **Personal Workspace (`My Workspace`)** and **Project AI Team (`Project · REL`)** with a clear visual firewall between them; caption: *"Isolated Personal & Shared AI Teams Inside Jira."*
3. **Banner B3 — Enterprise Trust Strip**: Clean hero screenshot (`SS-02`) framed above four factual badges: *Atlassian Forge Native* · *Per-User `asUser()` Checks* · *Human Approval Inbox* · *Deterministic Safety & Budget Engine*.

---

## 4. Visual Composition Plan & Recommended Gallery Sequence

- **Typography & Color Discipline**: Follow Atlassian Design System neutrals (`#FFFFFF`, `#F7F8F9`, `#172B4D`) and Jira Blue (`#0C66E4`) for callouts; avoid neon gradients, synthetic 3D illustrations, or overcrowded text overlays.
- **Recommended 6-Image Primary Submission Gallery Order**:
  1. `SS-02` — Completion Check on `Done` issue `REL-101` *(immediate hook)*
  2. `SS-03` — Expanded verbatim evidence quote *(proves acknowledgment vs. approval)*
  3. `SS-04` — Project Waiting On *(shows project-wide operational value)*
  4. `SS-05` — Agent Activity approval & withdrawal trail *(proves auditability)*
  5. `SS-07` — AI Studio & zero-write Playground *(shows configurable AI teams)*
  6. `SS-09` + `SS-14` — Approval Inbox & Project Settings *(proves human governance & safety)*
- **Secondary / README / Technical Gallery**: `SS-01`, `SS-06`, `SS-08`, `SS-10`, `SS-11`, `SS-12`, `SS-13`.
- **Local Capture Rule**: Local synthetic browser captures saved during independent verification go under `docs/submission-prep/gemini/assets/local-final/` (indexed in `18-local-asset-index.md`) and must **never** be uploaded to Devpost or presented as live Jira Cloud screenshots.
