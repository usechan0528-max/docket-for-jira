# Local UI and Accessibility Review (`finish-local`)

> **Baseline Commit**: `42cab2ea9bc91ee1817a07fc3f934c8265715607` (`codex/round-6-integration`)
> **Harness**: `node test/finish-local-browser-rehearsal.mjs` (local Playwright Chromium against built `ui/dist`, synthetic fixtures, zero external network)
> **Raw Evidence**: [browser-rehearsal-observations.json](./browser-rehearsal-observations.json) and `docs/submission-prep/gemini/assets/local-final/*.png`
> **Scope Notice**: Only the screen/viewport/theme combinations executed below are claimed as verified. Live Jira Cloud iframe chrome and real-site multi-account rendering remain `REQUIRES_LIVE_VERIFICATION`.

---

## 1. Executed Viewport, Theme & Accessibility Matrix

| Screen | Viewports Tested | Theme | Steps | Observed Result | Expected Result | Severity | Evidence |
|---|---|---|---|---|---|---|---|
| **Completion Check (`docket-issue`)** | `320px`, `480px`, `768px`, `960px`, `1200px` | Light & Dark (`data-color-mode="dark"` + `prefers-color-scheme: dark`) | Load `REL-101` (`Done`, 3 requests); inspect overflow, focusable controls, landmarks | `overflowPx: 0` across all 10 viewport×theme pairs; `focusableCount: 1`; `ariaLandmarks: 1`; `CMT-101-5` absent | Zero horizontal overflow at narrow Jira panel (`320px`) through desktop (`1200px`); clean Dark mode rendering | **Pass** | `01-completion-check-rel-101.png`, `03-evidence-detail-rel-101.png` |
| **Waiting On (`docket-project`)** | `320px`, `480px`, `768px`, `960px`, `1200px` | Light | Open `docket-project` -> click **Waiting On**; check overflow, focusable controls, landmarks | `overflowPx: 0` across all 5 widths; `focusableCount: 10`; **`ariaLandmarks: 0`** | Zero overflow; semantic landmark (`<main>` or `role="region"`) present | **Low (`FIN-UI-001`)** | `02-waiting-on-rel.png`, `browser-rehearsal-observations.json` |
| **Agent Activity (`docket-project`)** | `1200px` | Light | Trigger approval (`CMT-101-6`) and withdrawal (`CMT-101-7`), open **Agent Activity** | `overflowPx: 0`; withdrawal entry rendered at top superseding prior approval (`v1`) | Chronological audit trail without clipped text | **Pass** | `04-agent-activity-rel-101.png` |
| **Permission Withdrawal (`docket-project`)** | `1200px` | Light | Revoke project access (`allowProjectAccess = false`) and reload | Rendered `"Docket is unavailable. Check your access and try again. Try again"`; `leakedRel101: false` | Safe unavailable alert with zero leaked `REL-101` data | **Pass** | `browser-rehearsal-observations.json` |
| **Workspace Overview (`docket-global`)** | `320px`, `480px`, `768px`, `960px`, `1200px` | Light | Open `docket-global` -> **Overview**; check overflow and landmarks | `overflowPx: 0` across all 5 widths; `focusableCount: 2`; `ariaLandmarks: 1` | Zero overflow; Personal scope clearly indicated | **Pass** | `05-workspace-overview.png` |
| **My Tasks — Long Bilingual Input (`docket-global`)** | `320px`, `480px`, `768px`, `960px`, `1200px` | Light | Seed task `"Verify Q4 vendor checklist — 결제 배포 전 비공개 확인 (AI-blocked)"`; check overflow & controls | `overflowPx: 0` across all 5 widths; `focusableCount: 60`; `ariaLandmarks: 1`; bilingual text wraps cleanly | Zero clipping or horizontal scroll on long Korean + English task titles | **Pass** | `08-my-tasks.png` |
| **Messenger / Studio / Approval Inbox (`docket-global`)** | `1200px` | Light | Navigate to each destination from `My Workspace` | `overflowPx: 0` on all 3 screens; `0` page errors; synthetic data rendered cleanly | Clean navigation and rendering without runtime errors | **Pass** | `06-messenger.png`, `07-agent-studio.png`, `09-approval-inbox.png` |
| **Safety Center & Keyboard Focus (`docket-global`)** | `320px`, `480px`, `768px`, `960px`, `1200px` | Light | Open **Safety Center**, verify overflow, press `Tab` key | `overflowPx: 0` across all 5 widths; `focusableCount: 5`; `ariaLandmarks: 1`; first `Tab` focused `BUTTON`; `pageErrors: 0` | Keyboard-reachable interactive controls with visible focus | **Pass** | `10-safety-center.png` |

---

## 2. Companion Browser Suite Coverage

Additional states (loading skeletons, empty states, failed-state retry recovery, repeated button activation idempotency, and Dark mode on Studio/Skills/Knowledge/Coach) are exercised by the 9 existing local browser suites (`npm run test:integration` + `node test/claude-ui-browser.mjs`).

## 3. Open Minor Accessibility Observation

- **`FIN-UI-001` (`Low`)**: `Waiting On` (`docket-project`) reported `ariaLandmarks: 0` across all 5 viewports (`320px`–`1200px`), whereas `Completion Check`, `Workspace Overview`, `My Tasks`, and `Safety Center` each exposed `ariaLandmarks: 1`. Recommend wrapping the Waiting On project container in a `<main>` or named `role="region"` landmark in a future UI polish pass (not modified here due to exclusive file ownership).
