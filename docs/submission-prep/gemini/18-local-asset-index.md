# Local Synthetic Screenshot Asset Index

> **Directory**: `docs/submission-prep/gemini/assets/local-final/`
> **Baseline Commit**: `42cab2ea9bc91ee1817a07fc3f934c8265715607` (`codex/round-6-integration`)
> **Capture Command**: `node test/finish-local-browser-rehearsal.mjs`
> **Strict Honesty Policy**: All 10 assets below are **locally rendered screenshots of the actual built Custom UI (`ui/dist`)** driven by synthetic fixtures (`demo-data/`). They contain zero PII, zero credentials, zero developer tool overlays, and zero clipped content (`0px` horizontal overflow across all 10 captures). They must **never** be represented as live Jira Cloud screenshots; live Jira Cloud captures (`SS-01`–`SS-14` in [07-screenshot-plan.md](./07-screenshot-plan.md)) remain required before final Devpost submission.

---

## Captured Local Assets (10 of 10 Prioritized Screens)

| # | Asset File | Application Screen | Viewport | Theme | Source Fixture | Overflow | Suggested English Caption | Accessibility Alt Text |
|---|---|---|---|---|---|---|---|---|
| 1 | [01-completion-check-rel-101.png](./assets/local-final/01-completion-check-rel-101.png) | **Completion Check** (`docket-issue`, narrow panel) | `420x850` | Light | `demo-data/issues.json` (`REL-101` baseline) | `0px` | `[LOCAL SYNTHETIC]` REL-101 Completion Check in a 420px Jira issue panel showing Jira status `Done` alongside `2/3 fulfilled · 1 waiting` with restricted comment `CMT-101-5` excluded. | Local synthetic screenshot of Docket Completion Check panel at 420px width showing REL-101 Done in Jira with two fulfilled requests and one waiting approval. |
| 2 | [02-waiting-on-rel.png](./assets/local-final/02-waiting-on-rel.png) | **Waiting On** (`docket-project`) | `1200x850` | Light | `demo-data/issues.json` (`REL-101`, `REL-104`) | `0px` | `[LOCAL SYNTHETIC]` Project `REL` Waiting On list grouping open obligations by responder (`Priya Nair` on `REL-101`, `Sam Chen` on `REL-104`). | Local synthetic screenshot of Docket Waiting On view for project REL showing pending requests grouped by responder. |
| 3 | [03-evidence-detail-rel-101.png](./assets/local-final/03-evidence-detail-rel-101.png) | **Evidence Detail** (`docket-issue`, wide view) | `1200x850` | Light | `demo-data/comments.json` (`CMT-101-2`–`4`) | `0px` | `[LOCAL SYNTHETIC]` Expanded evidence quotes for `REL-101` distinguishing fulfilled security/QA links from Priya Nair's acknowledgment-only reply. | Local synthetic screenshot of Docket evidence details for REL-101 displaying verbatim comment quotes and fulfillment states. |
| 4 | [04-agent-activity-rel-101.png](./assets/local-final/04-agent-activity-rel-101.png) | **Agent Activity** (`docket-project`) | `1200x850` | Light | `demo-data/comments.json` (`CMT-101-6`, `CMT-101-7`) | `0px` | `[LOCAL SYNTHETIC]` Chronological Agent Activity history recording explicit approval (`CMT-101-6`) and subsequent withdrawal (`CMT-101-7`) superseding prior approval under rule `v1`. | Local synthetic screenshot of Docket Agent Activity timeline showing a release approval withdrawal at the top and prior explicit approval below. |
| 5 | [05-workspace-overview.png](./assets/local-final/05-workspace-overview.png) | **Workspace Overview** (`docket-global`) | `1200x850` | Light | `buildOverview` + `REL-101` synthetic summary | `0px` | `[LOCAL SYNTHETIC]` My Workspace Overview (`Personal` scope) summarizing My Day, Waiting On, Approval Inbox, and personal AI teams. | Local synthetic screenshot of Docket My Workspace Overview in Light theme showing Personal scope widgets and navigation. |
| 6 | [06-messenger.png](./assets/local-final/06-messenger.png) | **Messenger** (`docket-global`) | `1200x850` | Light | Synthetic personal room (`Atlas Release Readiness`) | `0px` | `[LOCAL SYNTHETIC]` Scoped Messenger interface showing a personal-scope AI team room separated from shared project channels. | Local synthetic screenshot of Docket Messenger showing a personal release readiness conversation thread. |
| 7 | [07-agent-studio.png](./assets/local-final/07-agent-studio.png) | **Agent Studio** (`docket-global`) | `1200x850` | Light | `TrackCPersistentHost` (`Atlas Release Team`) | `0px` | `[LOCAL SYNTHETIC]` AI Studio displaying saved personal team definitions, templates, and role configuration controls. | Local synthetic screenshot of Docket Agent Studio showing saved personal AI team definitions and template options. |
| 8 | [08-my-tasks.png](./assets/local-final/08-my-tasks.png) | **My Tasks** (`docket-global`) | `1200x850` | Light | `workspace-scenario.mjs` + long bilingual AI-blocked task | `0px` | `[LOCAL SYNTHETIC]` My Tasks combining Jira items with a private Korean/English AI-blocked personal task. | Local synthetic screenshot of Docket My Tasks showing a long bilingual private task marked AI-blocked alongside task controls. |
| 9 | [09-approval-inbox.png](./assets/local-final/09-approval-inbox.png) | **Approval Inbox** (`docket-global`) | `1200x850` | Light | Synthetic `REL-101` follow-up draft | `0px` | `[LOCAL SYNTHETIC]` Approval Inbox showing target, draft text diff, supporting evidence (`CMT-101-4`), and human confirmation boundary (live Jira writes disabled by release controls). | Local synthetic screenshot of Docket Approval Inbox showing a pending follow-up proposal for REL-101 with target and draft diff. |
| 10 | [10-safety-center.png](./assets/local-final/10-safety-center.png) | **Safety Center** (`docket-global`) | `1200x850` | Light | Synthetic usage/budget & Guardian gate fixture | `0px` | `[LOCAL SYNTHETIC]` Safety Center displaying call/token/cost usage summaries, scope pause controls, and Guardian preference gating (`effective: off`). | Local synthetic screenshot of Docket Safety Center displaying usage counters, budget state, and Guardian release-gate status. |

---

## Verification Summary

- **Total Captured**: 10/10 prioritized screens.
- **Page Errors**: `0` JavaScript runtime errors during capture.
- **Sensitive Data Audit**: Confirmed zero real Atlassian account IDs, zero real Jira URLs, zero API keys, and zero restricted comment text (`CMT-101-5` / `INTERNAL_ADMIN_NOTE`).
- **Live Replacement Requirement**: All 10 local assets are for local layout verification and pre-recording reference only; replace with live Jira Cloud captures (`SS-01`–`SS-14`) on the frozen deployed build before external Devpost submission.
