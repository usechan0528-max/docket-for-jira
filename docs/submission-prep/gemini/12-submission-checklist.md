# Docket for Jira — Operational Submission Checklist

> **Notice**: Official competition rules, eligibility criteria, judging window, and final deadlines must be verified directly by the submitter in the logged-in Codegeist 2026 Devpost portal (`[CONFIRM SUBMISSION REQUIREMENTS]`). Do not deploy, push, or submit externally without explicit owner approval.

---

## Operational Readiness Matrix

| ID | Priority | Task | Owner | Dependency | Required Evidence | Current Status | Completion Criteria | Release Blocker? |
|---|---|---|---|---|---|---|---|---|
| `CHK-01` | `P0` | **Final Integration Merge** (Tracks A, B, C into frozen submission branch) | Codex (Track A) / Integration Owner | Track A/B/C fixes complete | Clean merged commit SHA | `IN_PROGRESS` | Single clean commit with `P01`–`P19` unified | **YES** |
| `CHK-02` | `P0` | **Build & Lint Verification** (`npm run lint && npm run build`) | Codex (Track A) | `CHK-01` | Zero TypeScript/Vite errors; `ui/dist/index.html` built | `LOCALLY_VERIFIED` | Re-verified on final frozen commit | **YES** |
| `CHK-03` | `P0` | **Automated Regression** (`npm run check` & `npm run test:integration`) | Codex (Track A) | `CHK-02` | 100% pass across Node, Vitest, pytest, Playwright | `LOCALLY_VERIFIED` | Re-verified on final frozen commit (`0` failures) | **YES** |
| `CHK-04` | `P0` | **Browser UI Verification** (4 surfaces, Light/Dark, 5 widths, keyboard focus) | Track C / Codex | `CHK-02` | Local Playwright pass + live Jira Cloud 4-surface pass | `LOCAL_ONLY` | Live Jira Cloud UI acceptance signed off | **YES** |
| `CHK-05` | `P0` | **Permission & Isolation Regression** (`asUser()`, restricted comments, personal/shared isolation) | Claude (Track B) | `CHK-01` | Automated tests + live verification log | `LOCAL_ONLY` | Zero unauthorized exposure or stale counts | **YES** |
| `CHK-06` | `P0` | **Live-Site QA (`M01`–`M10`, `T01`–`T08`)** | Codex & Claude | `CHK-01`, Forge deploy | Per-case results on authorized live Jira Cloud build | `BLOCKED` | All required read-only live gates passed | **YES** |
| `CHK-07` | `P0` | **Independent Fresh Installation Testing** (2nd Jira Cloud site) | Codex / User | `CHK-06`, frozen Forge deploy | Fresh install via reviewer link (`TC-A-M10`, `TC-A-T01`) | `BLOCKED` | Clean install, SQL migration, and smoke walkthrough | **YES** |
| `CHK-08` | `P0` | **Authorized Model Evaluation & Provider Confirmation** | User / Codex | Approved model budget & key | Evaluation results for 23 model TCs + Runs on Atlassian note | `BLOCKED` | `[CONFIRM MODEL PROVIDER]` resolved | **YES** |
| `CHK-09` | `P0` | **Reviewer Access & Synthetic Seed Setup** | User / Codex | `CHK-07`, `10-demo-data-plan.md` | Working `[CONFIRM FINAL INSTALLATION URL]` & reviewer instructions | `PENDING` | Reviewer can complete Path A & B without blockers | **YES** |
| `CHK-10` | `P0` | **Final Frozen Forge Deployment** | Codex / User | `CHK-06`, `CHK-08` | Frozen App ID & deployed version (`[CONFIRM FINAL BUILD VERSION]`) | `PENDING` | Stable build pinned for judging window | **YES** |
| `CHK-11` | `P1` | **Repository Accessibility Check** | User | `CHK-01` | Public or judge-accessible repo URL (`[CONFIRM PUBLIC/JUDGING REPOSITORY URL]`) | `PENDING` | Judges can inspect code & docs cleanly | **YES** |
| `CHK-12` | `P1` | **Root README English Publication** | User / Codex | `03-README-draft.md`, live screenshots | Promote reviewed `03-README-draft.md` to root `README.md` | `DRAFT_READY` | All `[CONFIRM ...]` placeholders resolved | **YES** |
| `CHK-13` | `P1` | **Project-Wide English Documentation Pass** | Codex / Claude / User | `14-documentation-gaps.md` | Submission-facing Markdown converted to English (`AGENTS.md`) | `PENDING` | No contradictory Korean/MVP-only wording in public docs | No (recommended) |
| `CHK-14` | `P0` | **Live Screenshots Capture** (`SS-01`–`SS-14`, min 6 primary) | User / Track C | `CHK-10`, `07-screenshot-plan.md` | Real Jira Cloud screenshots (zero PII/secrets) | `PENDING` | All primary gallery images captured & verified | **YES** |
| `CHK-15` | `P1` | **Submission Thumbnail & Banner Creation** | User | `CHK-14`, `07-screenshot-plan.md` | Final thumbnail matching Devpost aspect ratio | `PENDING` | Crisp, truthful visual asset ready | No (recommended) |
| `CHK-16` | `P0` | **Live Demo Video Recording (< 5 min)** | User | `CHK-10`, `05-demo-storyboard.md`, `06-demo-narration.md` | Public YouTube URL recorded on live Jira Cloud | `PENDING` | `[CONFIRM LIVE DEMO VIDEO URL]` verified playable | **YES** |
| `CHK-17` | `P1` | **Captions Upload / Sync** (`.srt` synced to final video) | User | `CHK-16`, `captions/*.srt` | Verified English captions uploaded to YouTube | `DRAFT_READY` | Timestamps synced to final recorded audio | No (recommended) |
| `CHK-18` | `P1` | **Architecture Diagrams Rendering Check** | User / Codex | `diagrams/*.mmd` | Visual verification of Mermaid diagrams on GitHub/Devpost | `DRAFT_READY` | All 7 `.mmd` diagrams render without syntax error | No |
| `CHK-19` | `P0` | **Privacy, Egress & Secrets Disclosure Audit** | Claude / User | `09-security-and-privacy.md`, `test/submission.test.ts` | Zero secrets in repo; egress & `T09` exclusion disclosed | `LOCAL_VERIFIED` | Final diff scanned; egress disclosure matches `manifest.yml` | **YES** |
| `CHK-20` | `P1` | **License & Third-Party Asset Attribution** | User | Repo `LICENSE` check | Valid `LICENSE` file + icon/dependency attribution verified | `NEEDS_CONFIRMATION` | `[CONFIRM LICENSE]` resolved | **YES** |
| `CHK-21` | `P0` | **Devpost Form Preparation & Claims Audit** | User | `02-devpost-submission.md`, `11-claims-register.md` | All fields filled; zero `REMOVE_FROM_SUBMISSION` claims | `DRAFT_READY` | Every placeholder replaced with verified facts | **YES** |
| `CHK-22` | `P0` | **Official Eligibility & Track Verification** | User | Devpost official rules (`[CONFIRM SUBMISSION REQUIREMENTS]`) | Eligibility, prior-asset disclosure, Rovo adopt/skip confirmed | `NEEDS_CONFIRMATION` | Verified directly in logged-in Devpost portal | **YES** |
| `CHK-23` | `P0` | **Official Deadline Confirmation** | User | Devpost official portal | Confirmed submission cutoff & judging window dates | `NEEDS_CONFIRMATION` | Calendar buffer set ahead of official cutoff | **YES** |
| `CHK-24` | `P0` | **Final Submission Review & Owner Approval Gate** | User | All `P0` checks above | Explicit written owner approval before hitting Submit | `PENDING` | Owner signs off on final form, video, and live install | **YES** |
| `CHK-25` | `P1` | **Judging-Window Operations, Backup & Recovery Plan** | User / Codex | `CHK-10` | Frozen build isolated from new dev; API budget/key monitored | `PENDING` | Submitted build stays operational through judging window | **YES** |
