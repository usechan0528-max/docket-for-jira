# Docket for Jira — Codegeist 2026 Submission Package Index

> **Owner**: Gemini (Submission Preparation & Product Documentation)
> **Output Directory**: `docs/submission-prep/gemini/`
> **Status**: Complete English draft package audited against local baseline `42cab2ea9bc91ee1817a07fc3f934c8265715607` (`codex/round-6-integration`) and `docs/CLOSURE_INTEGRATION_REVIEW.md`. All unresolved live-site, model-provider, and competition-form items are explicitly marked with `[CONFIRM ...]` placeholders.

---

## Executive Summary

This package provides the complete, factually audited English submission suite for **Docket for Jira** (full target scope `P01`–`P19`):

- **Zero Fabricated Evidence**: No invented customer testimonials, `T09` user-study metrics (explicitly excluded for Codegeist 2026), unverified model accuracy numbers, security certifications, or fabricated live screenshots.
- **Honest Verification Boundaries**: Clearly separates **Implemented & Locally Verified** capabilities (on local baseline `42cab2e`: 1,295 automated tests across 365 Node, 860 Vitest, and 70 Python tests; 9 local browser verification suites; and separately 342 submission package checks plus 3 narration/caption variants) from **Partially Integrated** paths (e.g., proactive report delivery wiring, Work Insights `requestFacts`/`dueHistory`, full remote knowledge excerpt injection, non-`save_memory` team approvals), **Disabled by Release Controls** (`write:jira-work` comment/field/task-conversion writes, Guardian automated execution), and **Requires Live Verification** (historical official QA rollup: 169 passed, 0 failed, 11 blocked across prior builds — not a frozen release certification; two-site fresh installation and live model evaluation remain pending).
- **Consistent Demo Scenario**: Uses one unified fictional project (`REL` — *Atlas Payments Release*, hero `Done` issue `REL-101`) across the Reviewer Guide, Demo Storyboards, Narration, SRT Captions, Screenshot Plan, and JSON Synthetic Data Blueprints.

---

## Complete File Inventory & Recommended Reading Order

| # | Deliverable | Path | Readiness Tier |
|---|---|---|---|
| 1 | **Product Positioning** | [01-product-positioning.md](./01-product-positioning.md) | Publication-Ready Copy |
| 2 | **Devpost Submission Draft (3 Versions)** | [02-devpost-submission.md](./02-devpost-submission.md) | Draft (Pending `[CONFIRM ...]` fields) |
| 3 | **English README Candidate** | [03-README-draft.md](./03-README-draft.md) | Draft (Pending screenshots & install URL) |
| 4 | **Reviewer Experience Guide (2/5/10-min + 4 Roles)** | [04-reviewer-guide.md](./04-reviewer-guide.md) | Publication-Ready (Pending install URL) |
| 5 | **Demo Video Storyboard (60s / 180s / 300s)** | [05-demo-storyboard.md](./05-demo-storyboard.md) | Production-Ready Script (Not recorded) |
| 6 | **English Narration & SRT Captions** | [06-demo-narration.md](./06-demo-narration.md) · [demo-60s.srt](./captions/demo-60s.srt) · [demo-180s.srt](./captions/demo-180s.srt) · [demo-300s.srt](./captions/demo-300s.srt) | Draft Timing Guides (Not recorded) |
| 7 | **Screenshot & Visual Asset Plan** | [07-screenshot-plan.md](./07-screenshot-plan.md) | Capture Plan (Pending live captures) |
| 8 | **Technical Architecture & 7 Mermaid Diagrams** | [08-technical-architecture.md](./08-technical-architecture.md) · [diagrams/](./diagrams/) (`01`–`07.mmd`) | Publication-Ready (Verify rendering) |
| 9 | **Security and Privacy Disclosure** | [09-security-and-privacy.md](./09-security-and-privacy.md) | Publication-Ready (Pending retention/egress confirmation) |
| 10 | **Synthetic Demo Data & Recording Guide** | [10-demo-data-plan.md](./10-demo-data-plan.md) · [demo-data/](./demo-data/) (`users`, `projects`, `issues`, `comments`, `expected-results`, `demo-sequence`) | Ready for Approved Sandbox Seeding |
| 11 | **Claims Verification Register** | [11-claims-register.md](./11-claims-register.md) · [claims-register.json](./claims-register.json) | Active Audit Register |
| 12 | **Operational Submission Checklist** | [12-submission-checklist.md](./12-submission-checklist.md) | Active Release Tracker |
| 13 | **Judge Questions & Answers (25 Q&As)** | [13-judge-questions.md](./13-judge-questions.md) | Publication-Ready Reference |
| 14 | **Documentation Gap Review** | [14-documentation-gaps.md](./14-documentation-gaps.md) | Actionable Review for Integration/Safety/Owner |
| 15 | **Final Editorial Review** | [15-final-editorial-review.md](./15-final-editorial-review.md) | Reconciled Against Baseline `42cab2e` |
| 16 | **Editorial Change Log** | [16-editorial-change-log.md](./16-editorial-change-log.md) | Complete Applied Edit Audit |
| 17 | **Local Demo Rehearsal (`REL-101`)** | [17-local-demo-rehearsal.md](./17-local-demo-rehearsal.md) | Local Synthetic Rehearsal Complete |
| 18 | **Local Screenshot Asset Index (10 PNGs)** | [18-local-asset-index.md](./18-local-asset-index.md) · `assets/local-final/` | Local Synthetic Captures Only (Not Live Proof) |
| 19 | **180-Second Primary Recording Sheet** | [19-recording-sheet.md](./19-recording-sheet.md) | Ready for Live Jira Cloud Recording |
| 20 | **Submission Readiness Assessment** | [20-submission-readiness.md](./20-submission-readiness.md) | Categorized Readiness Gate Tracker |
| 21 | **Local Validation Scripts** | [validation/validate-package.mjs](./validation/validate-package.mjs) · [validation/validate-narration.mjs](./validation/validate-narration.mjs) | Local QA Verifiers |

---

## Readiness Classification

### Publication-Ready Materials (Subject to Final Build Freeze)
- [01-product-positioning.md](./01-product-positioning.md)
- [04-reviewer-guide.md](./04-reviewer-guide.md) *(insert `[CONFIRM FINAL INSTALLATION URL]`)*
- [08-technical-architecture.md](./08-technical-architecture.md) & `diagrams/*.mmd`
- [09-security-and-privacy.md](./09-security-and-privacy.md) *(confirm retention & egress note)*
- [11-claims-register.md](./11-claims-register.md) & [claims-register.json](./claims-register.json)
- [13-judge-questions.md](./13-judge-questions.md)

### Draft-Only / Pending Real Captures & Live Confirmation
- [02-devpost-submission.md](./02-devpost-submission.md) — requires frozen build version, install URL, video URL, repo URL, Rovo decision, and official form check.
- [03-README-draft.md](./03-README-draft.md) — requires live screenshots, install URL, and `LICENSE` confirmation before replacing root `README.md`.
- [05-demo-storyboard.md](./05-demo-storyboard.md), [06-demo-narration.md](./06-demo-narration.md), and `captions/*.srt` — ready for live Jira Cloud recording; not yet recorded.
- [07-screenshot-plan.md](./07-screenshot-plan.md) — requires real Jira Cloud screenshots (`SS-01`–`SS-14`, min 6 primary) on the frozen build.

---

## Recommended Submission Workflow & Role Responsibilities

| Owner | Immediate Responsibilities |
|---|---|
| **Integration Owner** | Complete remaining runtime wiring (`P05` Jira/batch approvals, `P08` `ReportDelivery` scheduler wiring, `P15` `requestFacts`/`dueHistory`, `P16`–`P17` unified limit enforcement), re-run `npm run check` & `npm run test:integration` on frozen commit, resolve `GAP-02`/`GAP-03`/`GAP-05`, verify fresh install on 2nd Jira Cloud site, and provide `[CONFIRM FINAL BUILD VERSION]` and `[CONFIRM FINAL INSTALLATION URL]`. |
| **Safety & Permissions Reviewer** | Complete live read-only permission/analysis gate (`M01`–`M10`, `T01`–`T08`), verify multi-account restricted-comment exclusion and access revocation on live Jira Cloud, finalize Rovo adopt/skip decision, and review `09-security-and-privacy.md` and `11-claims-register.md` against the frozen release commit. |
| **User (Project Owner & Submitter)** | Confirm `[CONFIRM MODEL PROVIDER]`, `[CONFIRM LICENSE]`, and `[CONFIRM SUBMISSION REQUIREMENTS]` in logged-in Devpost portal; seed synthetic `REL` sandbox; capture live Jira Cloud screenshots (`SS-01`–`SS-14`) and `< 5 min` YouTube demo video; give explicit final approval before any deployment, push, or Devpost submission. |
