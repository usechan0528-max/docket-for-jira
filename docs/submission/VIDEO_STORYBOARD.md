# Docket for Jira — Demo Video Storyboard (< 5 Minutes)

> **Recording Policy**: Per Codegeist 2026 rules (`docs/CODEGEIST.md`), the final public YouTube video MUST be under 5 minutes and recorded strictly on a real Jira Cloud site running the frozen installed Forge build. Do NOT use wireframes, slide mockups, or local fake-bridge footage as proof of live Jira execution.
> **Recording Status**: `[PENDING: Record after Track A/B live two-site verification and frozen build install]`

## Target Runtime: 4 minutes 35 seconds (275s)

| Timecode | Duration | Screen / Jira Entry Point | Narration & Key Visual Proof |
|---|---|---|---|
| `00:00–00:35` | 35s | Jira Issue `PAY-42` + `jira:issuePanel` | **The Problem**: Jira says `PAY-42` is `Done`, yet QA sign-off is still unresolved in comments. Open the narrow Docket Issue Panel: Docket separates Jira status from request fulfillment (`0/1 fulfilled`), cites the original bilingual comment verbatim, and never touches Jira status automatically. |
| `00:35–01:25` | 50s | `jira:projectPage` (`Project AI Team` -> `Overview`, `Waiting On`, `Risks`) | **Shared Project Visibility with Strict ACLs**: Show the single shared Project AI Team for `PAY`. Highlight `Waiting On` approvals and `Risks`, then briefly switch to non-admin view to prove restricted comments and restricted issue `PAY-99` are excluded from summaries and counts. |
| `01:25–02:20` | 55s | `jira:globalPage` (`AI Studio` + `Playground` + `Messenger`) | **Build Your Own AI Team**: Create a personal AI Team from template (11 base roles + Custom, 9 team templates, max 15 AI members), run a zero-write Playground preview showing permissions/evidence/cost, publish, and deploy into scoped Messenger channels with leader presets (`Manager`) and autonomy (`Proactive`). |
| `02:20–03:10` | 50s | `jira:globalPage` (`Skills` + `Knowledge & Memory`) | **Skills, Knowledge & Guarded Memory**: Show the 57 base skills and Skill Builder (<= 20 steps, no arbitrary code) connected to the unified safety/budget ledger. Connect a release doc, show prompt-injection quarantine, propose a `/remember` rule requiring explicit approval, and show instant Pinned purge on source revocation. |
| `03:10–04:00` | 50s | `jira:globalPage` (`My Tasks`, `Overview`, `Work Insights & Coach`) | **Personal Productivity & Privacy First**: Share a personal task with a personal team -> My Workspace Overview updates `0 -> 1`, private notes stay hidden. Opt in to Work Insights (accessible 30-day comparison table, zero employee rankings) and Work Coach (`Balanced`, <= 3/week, zero auto-mutations). Revoke task access -> count immediately returns to `0`. |
| `04:00–04:35` | 35s | `jira:projectSettingsPage` & Safety Execution Control | **Governance & Close**: Show Project Admin settings, installation emergency stop/resume, and recap native Forge architecture (`P01`–`P19`). End with App ID and reviewer guide reference. |

## Pre-Recording Checklist

- [ ] Recorded on real Jira Cloud site with frozen Forge deployment (no mock bridge, no dev tools overlay).
- [ ] Light mode primary capture + brief Jira Dark theme verification clip.
- [ ] Zero real customer data, tokens, API keys, or personal emails visible on screen.
- [ ] Captions / clear English audio verified; total duration strictly `< 05:00`.
- [ ] YouTube video set to Public or Unlisted per Devpost rules (`[PENDING: Live YouTube URL]`).
