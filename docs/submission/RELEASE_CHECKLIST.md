# Docket for Jira — Codegeist 2026 Release & Submission Checklist

Verified against actual repository build (`manifest.yml`, `package.json`, `docs/CODEGEIST.md`, `docs/ACCEPTANCE.md`, `docs/TRACKS.md`, `docs/handoff/round-3-integration.md`).

## 1. Local Code, Manifest & Security Freeze (Verified Against Actual Build)

- [x] Registered Forge App ID present in `manifest.yml` (`ari:cloud:ecosystem::app/60fb820c-42f0-4d80-81e2-486a7f08744f`, `nodejs26.x`).
- [x] Four required Jira modules present in `manifest.yml`: `jira:globalPage` (`docket-global`), `jira:projectPage` (`docket-project`), `jira:projectSettingsPage` (`docket-settings`), `jira:issuePanel` (`docket-issue`).
- [x] Read-only scope discipline enforced in current manifest (`read:jira-work` with `allowImpersonation: true`, `storage:app`; `write:jira-work` and Guardian remain disabled pending read-only gate).
- [x] Zero leaked secrets, `ANTHROPIC_API_KEY` values, API tokens, or wireframe-only demo buttons across `src/`, `ui/`, and `docs/submission/` (`test/submission.test.ts` & `test/round4-submission-check.test.ts`).
- [x] `npm run check` and `npm run test:integration` passing (Node, Vitest, Python harness, and 6 local Chromium bridge checks including Round 4 `test/round4-ui-verification.mjs` across 4 surfaces, 5 widths, Light/Dark, Compact/Comfortable, loading/empty/unavailable/stale/denied states, long Korean/English input, keyboard focus, and accessible chart table).
- [x] `T09` five-user usability study explicitly **Excluded for Codegeist 2026** (`commit 7f23e6c`); zero fabricated participant results.

## 2. Two-Site Development Baseline & Remaining Live Gates (Pending)

- [x] **Partial Development Smoke Observation (QA KAN & Dev DD, development `2.3.0`, single account)**: Verified `forge:preflight`, Forge lint, up-to-date upgrade on both sites, Global Overview/Studio, My Tasks persistence, Project Waiting On, Agent Settings toggle/pause/resume/restore, Completion Check, and zero ERROR/Unhandled/FATAL log lines (recorded in `docs/handoff/round-3-integration.md`).
- [x] The repository manifest allows backend egress to Anthropic. The [development record](../qa/results/development/README.md) documents the Runs on Atlassian exclusion and removal of temporary model grants on 3.19.0.
- [ ] Recheck the frozen build, installation consent and billing limits. Confirm that test grants and changes have been restored.
- [ ] Review the 11 remaining live cases against the [Round 5 evidence guide](../qa/results/round-5/README.md). Prior two-account observations cover selected transitions only. Repeat M01–M10 and T01–T08 in read-only mode on a single build, including an independent clean install.
- [ ] **Track B — Authorized Guardian & Write Verification**: Execute on test sites only after read-only gate and explicit authorization.
- [ ] **Track C — Live Jira Site UI Acceptance**: Complete live four-surface UI verification on Track A's authorized integrated build after the read-only gate.
- [ ] **Track A — Same-Build Full Regression (`P01`–`P19`, `A01`–`A37`)**: Record per-case outcomes with revision, role, expected/observed results, and rollback.

## 3. Product acceptance after merge

- [ ] Record the merged candidate SHA, Forge version, scopes, configuration and per-case evidence in the [round plan](../TRACKS.md). Repeat npm run check and npm run test:integration on this revision.
- [ ] Close all required cases across P01–P19 and A01–A37. Confirm zero unauthorized disclosures, executions, duplicate writes and unsupported approvals. Resolve failures and repeat acceptance on the replacement build.
- [ ] Freeze the passing product with no further implementation required. Missing mandatory live evidence blocks acceptance.

## 4. Reviewer assets and external submission

Start this separate stage after product acceptance. Verify the reviewer installation link and public video before submitting.

- [ ] Replace every `[PENDING]` field in `docs/submission/DEVPOST_SUBMISSION.md` with verified live reviewer install link, Runs on Atlassian egress note, Forge feedback, and live YouTube URL.
- [ ] Run final project-wide Markdown English localization pass immediately prior to submission (`AGENTS.md` policy).
- [ ] Record and verify `< 5 minute` live Jira YouTube demo video following `docs/submission/VIDEO_STORYBOARD.md`.
- [ ] Verify frozen installation link on a second independent Jira site and keep submitted build operational through the judging window (`2027-01-06 06:00 KST` – `2027-02-04 10:00 KST`).
- [ ] **Explicit User Approval Gate**: Obtain explicit written authorization from the user before any external Devpost submission, public sharing, or production deployment (deadline: `2026-12-23 05:00 KST`).
