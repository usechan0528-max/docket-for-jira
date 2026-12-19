# Docket for Jira — English Narration Script & Caption Timing Guide

> **Status**: **DRAFT NARRATION — NO AUDIO OR VIDEO RECORDED YET**.
> **Word-Count Method**: Whitespace-delimited spoken words across all narration paragraphs (excluding headings, scene labels, and horizontal rules). Validated programmatically by [validation/validate-narration.mjs](./validation/validate-narration.mjs).
> **Matching SRT Files** (100% verbatim match to scripts below):
> - [captions/demo-60s.srt](./captions/demo-60s.srt)
> - [captions/demo-180s.srt](./captions/demo-180s.srt)
> - [captions/demo-300s.srt](./captions/demo-300s.srt)

---

## Pace & Timing Summary (Measured Programmatically)

| Variant | Planned Duration | Exact Spoken Words | Effective WPM | Notes |
|---|---|---|---|---|
| **60-Second Teaser** | `01:00` (60s) | 104 words | 104.0 WPM | Leaves comfortable pause for UI transitions |
| **180-Second Primary Demo** | `03:00` (180s) | 302 words | 100.7 WPM | Full hero scenario (`REL-101`) + governance + personal workspace |
| **300-Second Extended Demo** | `05:00` (300s) | 544 words | 108.8 WPM | Deep walkthrough aligned with `docs/CLOSURE_INTEGRATION_REVIEW.md` (baseline `42cab2e`) |

---

## Script 1 — 60-Second Teaser (`captions/demo-60s.srt`)

**[00:00–00:12 | Jira Issue `REL-101`]**
In Jira, an issue marked Done does not mean every release request was fulfilled. Meet Docket for Jira, a native Atlassian Forge app.

**[00:12–00:26 | Completion Check Panel]**
Security and QA provided verified links, but Priya only acknowledged the thread. Docket separates acknowledgment from explicit approval—without touching Jira status.

**[00:26–00:40 | Waiting On & Agent Activity]**
In Waiting On, teams see who needs to act. When Priya approves—or later withdraws approval—Agent Activity records the exact evidence and active rule.

**[00:40–00:52 | My Workspace & AI Studio]**
Beyond completion checks, build isolated Personal AI Teams and one shared Project AI Team—with per-user Jira permissions, Approval Inbox, and Emergency Stop.

**[00:52–01:00 | Closing]**
Docket for Jira: verifiable request fulfillment and configurable AI teams, built natively on Atlassian Forge.

---

## Script 2 — 180-Second Primary Demonstration (`captions/demo-180s.srt`)

**[00:00–00:18 | The Problem on `REL-101`]**
Before a production release, REL-101 is already marked Done in Jira. Yet three critical requests live inside the comments: security review, QA verification, and final release approval.

**[00:18–00:44 | Completion Check & Evidence]**
Opening Docket's Completion Check panel immediately reveals the gap. Security and QA are fulfilled with linked reports. Priya Nair replied that she saw the updates and will check after her two o'clock sync. Docket marks that as acknowledged, not approved—and excludes restricted admin comments from shared analysis.

**[00:44–01:08 | Waiting On]**
Across the project, Waiting On aggregates every open obligation using the exact same request records and evidence. Mina sees REL-101 under Waiting on others, alongside missing-evidence and conditional-approval tickets, while read-only members never see admin-only issues like REL-108.

**[01:08–01:36 | Explicit Approval, Withdrawal & Agent Activity]**
When Priya posts an explicit release approval, Docket updates REL-101 to fulfilled and clears Waiting On. Later, when a staging alert causes Priya to withdraw approval, Docket catches the withdrawal immediately. Agent Activity logs both transitions, the exact comment quotes, and the active instruction version.

**[01:36–02:02 | Agent Settings & Project Instructions]**
Project administrators govern one shared Project AI Team in Agent Settings. Mina can pause analysis without hiding existing results, or edit project instructions—such as requiring a report link for QA—and Preview the impact on shared examples before publishing. Non-admins receive a safe AccessError.

**[02:02–02:32 | Personal Workspace, AI Studio & Playground]**
Switching to My Workspace opens each user's private environment. Personal AI Teams are strictly isolated from shared project teams—no automatic delegation or private note leakage. Users can mark personal tasks AI-blocked, build custom teams from templates, and test behavior in Playground with zero live writes.

**[02:32–02:52 | Approval Inbox & Execution Control]**
Every external Jira action requires human confirmation in Approval Inbox; AI models never hold direct posting authority, and live Jira writes remain release-gated. Underneath, a deterministic Safety Engine enforces root-task budgets, atomic cost reservations, and an Emergency Stop that halts queued runs immediately.

**[02:52–03:00 | Closing]**
Docket for Jira—verifiable completion checks and permission-safe AI teams, built natively on Atlassian Forge.

---

## Script 3 — 300-Second Extended Demonstration (`captions/demo-300s.srt`)

**[00:00–00:20 | Opening on `REL-101`]**
Welcome to Docket for Jira. Before a critical release, REL-101 looks complete on the Jira board—its status is Done. In reality, Jira status tracks workflow movement, not whether every request in the comments was actually fulfilled.

**[00:20–00:50 | Completion Check Panel]**
Docket's Completion Check panel inspects shared issue content without altering Jira status. Alex's security scan and Jin's QA regression run are verified with linked evidence. Priya Nair replied that she saw the updates and would review after her meeting. Docket recognizes that as an acknowledgment, not explicit approval. Meanwhile, an administrator-only comment on this issue is completely excluded from shared analysis.

**[00:50–01:20 | Project Waiting On]**
At the project level, Waiting On groups open requests into Waiting on me, Waiting on others, and Team waiting. Alongside REL-101, Docket surfaces conditional approvals on REL-103 and missing test-report links on REL-104. Every read revalidates Jira permissions via asUser, so restricted issues like REL-108 never leak into counts or summaries.

**[01:20–01:50 | Approval Lifecycle & Agent Activity]**
When Priya posts an explicit approval for the release window, Docket marks REQ-101-APP fulfilled and clears it from Waiting On. When a staging alert prompts Priya to withdraw her approval thirty minutes later, Docket immediately flags the request for review. Agent Activity preserves the full audit trail—linking the new withdrawal, the superseded approval, verbatim quotes, and the active rule version.

**[01:50–02:20 | Project Settings & Versioned Rules]**
Project administrators control shared analysis in Agent Settings. Mina can configure Automatic or Manual mode, set daily call limits, designate Reviewers, and write Project Instructions in plain English. Clicking Preview compares the new rule against shared examples before publishing—and Pausing analysis stops new runs while keeping verified evidence visible.

**[02:20–02:55 | AI Studio, Playground & Messenger]**
Beyond shared project tracking, Docket lets every user build configurable Personal AI Teams in AI Studio. Choose from eleven specialized roles and nine templates, test routing and permissions in the zero-write Playground, and collaborate in Messenger or a private PM-to-QA release review room. Personal teams and the Project Shared AI Team remain strictly isolated—neither can auto-delegate to the other or read private conversations.

**[02:55–03:35 | Skills, Knowledge & Memory]**
Teams can standardize repeatable procedures using built-in skills or the visual Skill Builder, which enforces step and nesting limits and blocks arbitrary code. In Knowledge, connected sources are treated as untrusted data—never executable instructions—with stale-citation checks and instant purge when access is revoked. Long-term memory requires explicit user approval per item and supports running without memory at any time.

**[03:35–04:10 | My Tasks, Opt-In Work Insights & Availability]**
In My Tasks, users combine Jira obligations with private personal tasks. Marking a task AI-blocked excludes it from search, summaries, memory, and reports. Work Insights and Work Coach are strictly opt-in, displaying accessible thirty-day trend tables with zero team rankings and zero automatic changes. Whenever a Jira feed is partial or exceeds fifty projects, Docket shows an explicit Unavailable state rather than misleading zeros.

**[04:10–04:45 | Approval Inbox, Safety Engine & Budgets]**
Safety is enforced by deterministic server code, not prompts. AI models hold zero direct Jira posting authority; every proposed write goes through Approval Inbox with version and duplicate checks, and live write scope remains release-gated until read-only verification completes. A root-task budget ledger reserves costs atomically before model calls, Guardian preferences are stored with monitoring currently disabled by release gate, and Emergency Stop halts queued and scheduled runs immediately.

**[04:45–05:00 | Architecture Recap & Close]**
Built natively on Atlassian Forge with Forge SQL, Async Events, and per-user permission checks, Docket for Jira turns buried Jira comments into verifiable, human-governed execution. Thank you for reviewing Docket for Jira.

---

## Recording & Pronunciation Notes

- Pronounce **REL-101** as *"R-E-L one-oh-one"* (or *"Rel one-oh-one"*, consistently throughout).
- Pronounce **REQ-101-APP** as *"request one-oh-one app"* or refer to it naturally as *"the final release approval request"*.
- Pronounce **asUser** as *"as-user"*.
- Leave 0.5–1.0 seconds of visual breathing room when switching between Jira surfaces so viewers can read badges and quotes.
