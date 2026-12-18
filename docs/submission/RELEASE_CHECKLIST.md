# Docket for Jira — Codegeist 2026 Release & Submission Checklist

Mapped to `docs/CODEGEIST.md`, `docs/ACCEPTANCE.md`, `docs/TRACKS.md`, and `src/domain/verification/submission.ts`.

## 1. Local Code & Security Freeze (Automated Evidence)

- [x] Four required Forge Jira modules present in `manifest.yml` (`jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:issuePanel`).
- [x] Zero leaked secrets, API keys, or credentials across `src/` and `ui/` (`test/submission.test.ts` & `security-audit` scan).
- [x] Zero wireframe-only demo controls (`Simulate event`, `Reset demo`, `Switch demo role`) in `ui/`.
- [x] `npm run check` (`forge-pins --check`, `tsc --noEmit`, `tsc -p ui/tsconfig.json`, `tsc && vite build`, `node --test`, `vitest run`, `pytest -q scripts`) passing.
- [x] Local Playwright Chromium verification passing across all four entry points, 5 viewports (`1200/960/768/480/320px`), Light/Dark, Compact/Comfortable, keyboard Escape focus return, long bilingual text, empty/error states, and accessible chart tables (`test/surface-browser.mjs`, `test/round2-ui-browser.mjs`, `test/round3-ui-verification.mjs`).
- [x] T09 five-user usability study explicitly marked **Excluded for Codegeist 2026** (`commit 7f23e6c`); zero fabricated participant data.

## 2. Live Forge & Multi-Track Integration Gates (Pending)

- [ ] **Track A — Forge Registration & Two-Site Provisioning**: `forge login`, registered Developer Console App ID (replace temporary placeholder), installation & upgrade verified on two distinct Jira Cloud sites.
- [ ] **Track B + A — Read-Only Gate (`M01`–`M10`, `T01`–`T08`)**: Passed on the exact same read-only build in both environments with zero Jira writes and zero Guardian calls.
- [ ] **Track B — Guardian & Approved Writes**: Enabled and verified on test sites only after both read-only sites pass.
- [ ] **Track C — Live Jira Site UI Verification**: Re-run the four-entry-point UI/UX checklist on the live installed Jira site after the read-only gate.
- [ ] **Track A — Full Regression (`P01`–`P19`, `A01`–`A37`)**: Executed on the single integrated release build with per-case outcomes recorded.
- [ ] **Track B — Rovo Adoption Decision**: Document adopt vs skip; if adopted, verify `B01`, `T10`, `A38` and repeat Track A regression.

## 3. Final Pre-Submission Freeze & External Submission Gate (Pending)

- [ ] Replace every `[PENDING]` placeholder in `docs/submission/DEVPOST_SUBMISSION.md` with verified App ID, live install link, Rovo decision, and live Forge feedback.
- [ ] Perform final project-wide Markdown English localization pass (`AGENTS.md` policy: immediately before submission).
- [ ] Record and upload `< 5 minute` YouTube demo video following `docs/submission/VIDEO_STORYBOARD.md` on the frozen live Jira site.
- [ ] Re-verify installation link on a fresh second Jira site and freeze the submitted build (keep service active through judging window: 2027-01-06 06:00 KST to 2027-02-04 10:00 KST).
- [ ] **Explicit User Approval Gate**: Obtain explicit written confirmation from the project owner before clicking submit on Devpost (deadline: 2026-12-23 05:00 KST). External submission MUST NOT be automated without approval.
