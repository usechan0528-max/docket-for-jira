# Docket for Jira — Demo Video Storyboard (< 5 Minutes)

> **Recording Policy**: Per Codegeist 2026 rules (`docs/CODEGEIST.md`), the final YouTube video MUST be under 5 minutes and recorded exclusively on a real Jira Cloud site running the frozen installed Forge build. Do NOT present wireframes, mockups, or local fake-bridge footage as live Jira proof.
> **Recording Status**: `[PENDING: Record on live Jira Cloud site after two-site read-only gate, authorized build freeze, and live UI acceptance]`

## Target Runtime: 4 minutes 30 seconds (270s)

| Timecode | Duration | Jira Surface | Narration & Key Visual Proof |
|---|---|---|---|
| `00:00–00:35` | 35s | `jira:issuePanel` on `KAN-1` | **The Problem**: Jira shows `KAN-1` as `Done`, yet QA sign-off is still unresolved in comments. Open the 320px Completion Check panel: Docket separates Jira status from request fulfillment, quotes the original Korean/English comment verbatim, omits restricted comments, and performs zero Jira writes. |
| `00:35–01:20` | 45s | `jira:projectPage` (`Project AI Team`) | **Shared Project Governance**: Show `Overview`, `Waiting On`, and `Private release team` (`PM -> QA -> PM`). Explain per-request `asUser()` revalidation, restricted issue/comment exclusion, and strict separation between private and shared teams. |
| `01:20–02:15` | 55s | `jira:globalPage` (`AI Studio` + `Playground` + `Messenger`) | **Customizable AI Teams**: Build a team from templates (11 base roles + Custom, 9 team templates, max 15 AI members), run a zero-write Playground preview, deploy to scoped Messenger channels, and show participant grants & safe channel recovery controls. |
| `02:15–03:05` | 50s | `jira:globalPage` (`Skills` + `Knowledge & Memory`) | **Guarded Skills, Citations & Memory**: Show 57 base skills and Skill Builder running on the unified installation safety/budget ledger. Connect a Pinned doc, demonstrate stale citation detection (`Stale citation. Search again.`), instant Pinned purge on revocation, and explicit `/remember` approval with `Run without memory`. |
| `03:05–03:55` | 50s | `jira:globalPage` (`My Tasks`, `Overview`, `Work Insights & Coach`) | **Personal Workspace & Honest Availability**: Share a personal task (`0 -> 1`), show private notes stay hidden, opt in to Work Insights (accessible 30-day table, zero rankings) and Work Coach (`Balanced`, <= 3/week, zero auto-mutations), highlight explicit `Unavailable` vs `Empty` handling for partial/50+ project feeds, and revoke access (`1 -> 0`). |
| `03:55–04:30` | 35s | `jira:projectSettingsPage` & Execution Control | **Safety Controls & Close**: Show Project Admin settings (pause/resume), installation emergency stop/resume, and recap native Forge architecture (`P01`–`P19`, direct Anthropic backend grant model with no silent fallback). Close with frozen App ID and reviewer guide pointer. |

## Pre-Recording Verification Checklist

- [ ] Captured strictly on a real Jira Cloud site with the frozen submission build (no mock bridge, no dev overlays).
- [ ] Demonstrates Jira Light theme primary walkthrough plus a brief Jira Dark theme check.
- [ ] Zero real customer data, API keys, `ANTHROPIC_API_KEY` values, tokens, or personal emails visible anywhere on screen.
- [ ] Clear English narration/captions verified; final duration strictly `< 05:00`.
- [ ] YouTube link verified and inserted into `DEVPOST_SUBMISSION.md` (`[PENDING: YouTube URL]`).
