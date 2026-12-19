# Docket for Jira — Demo Video Storyboard (< 5 Minutes)

> **Recording Policy**: Per Codegeist 2026 rules (`docs/CODEGEIST.md`), the final YouTube video MUST be under 5 minutes and recorded exclusively on a real Jira Cloud site running the frozen installed Forge build. Do NOT present wireframes, mockups, or local fake-bridge footage as live Jira proof.
> **Recording Status**: `[PENDING: Record on live Jira Cloud site after two-site read-only gate, authorized build freeze, and live UI acceptance]`

## Target Runtime: 4 minutes 30 seconds (270s)

| Timecode | Duration | Jira Surface | Narration & Key Visual Proof |
|---|---|---|---|
| `00:00–00:35` | 35s | Issue panel | Open a synthetic issue marked Done. Ask “Who still needs to approve this release?” Show the original request and named responder. |
| `00:35–01:20` | 45s | Project page | Find the same request in Waiting On. Point out the due date and the exact words of the promise. Show why the request remains open. |
| `01:20–02:15` | 55s | Issue panel | Use verified footage from the authorized responder. Compare the explicit approval with the earlier promise. Read the updated count while Jira status stays unchanged. |
| `02:15–03:05` | 50s | Activity and Risks | Show the withdrawal and its source. Trace the change back to the panel and verify that the old follow-up draft is unavailable. |
| `03:05–03:55` | 50s | Project settings and member view | Compare administrator and member access. Show the same issue in both views, keeping private material off screen. |
| `03:55–04:30` | 35s | Project page | Return to the unresolved approval. Explain the next human action and point reviewers to the installation guide. |

Use one approved test project throughout. Omit any segment that cannot be reproduced on the frozen build. Do not replay a model call solely for recording without an approved budget.

## Pre-Recording Verification Checklist

- [ ] Captured strictly on a real Jira Cloud site with the frozen submission build (no mock bridge, no dev overlays).
- [ ] Demonstrates Jira Light theme primary walkthrough plus a brief Jira Dark theme check.
- [ ] Zero real customer data, API keys, `ANTHROPIC_API_KEY` values, tokens, or personal emails visible anywhere on screen.
- [ ] Clear English narration/captions verified; final duration strictly `< 05:00`.
- [ ] YouTube link verified and inserted into `DEVPOST_SUBMISSION.md` (`[PENDING: YouTube URL]`).
