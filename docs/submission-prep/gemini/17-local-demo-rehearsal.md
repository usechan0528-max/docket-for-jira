# Local Demo Rehearsal — Canonical `REL-101` Scenario

> **Baseline Commit**: `42cab2ea9bc91ee1817a07fc3f934c8265715607` (`codex/round-6-integration`)
> **Harness Script**: `node test/finish-local-browser-rehearsal.mjs` (local Chromium + built `ui/dist` + synthetic `docs/submission-prep/gemini/demo-data/*.json`)
> **Honesty Boundary**: This rehearsal verifies the built Custom UI and synthetic `REL-101` scenario locally against a loopback mock Forge bridge and in-memory SQLite `RevisionStore`. It does **not** replace live Jira Cloud recording or live AI model evaluation.

---

## 1. Exact Local Setup

1. Ensure dependencies are linked/installed offline and build bundles are fresh:
   ```powershell
   npm.cmd run build
   ```
2. Run the local rehearsal harness (uses local Chromium via `playwright-core`, zero external network):
   ```powershell
   node test/finish-local-browser-rehearsal.mjs
   ```
3. Fixture consistency verified across:
   - `demo-data/users.json` (5 synthetic `@example.invalid` accounts: Mina Park, Jin Kim, Alex Rivera, Priya Nair, Sam Chen)
   - `demo-data/projects.json` (`REL` — *Atlas Payments Release*, `projectId: "10420"`, `v1` instructions)
   - `demo-data/issues.json` (10 issues, `REL-101`–`REL-110`)
   - `demo-data/comments.json` (16 comments, including `CMT-101-5` restricted, `CMT-101-6` explicit approval, `CMT-101-7` withdrawal)
   - `demo-data/expected-results.json`, `demo-data/demo-sequence.json`, `04-reviewer-guide.md`, `05-demo-storyboard.md`, `06-demo-narration.md`, `captions/demo-*.srt`, and `07-screenshot-plan.md`.

---

## 2. Starting State

- **Project**: `REL` (`10420`), Project Analysis `Active (Automatic)`, Project Instructions `v1`.
- **Hero Issue**: `REL-101` (*Checkout webhook idempotency release gate*), Jira Status = **`Done`**.
- **Seeded Comments**: `CMT-101-1` (3 requests), `CMT-101-2` (Alex Rivera security scan link), `CMT-101-3` (Jin Kim QA staging regression link), `CMT-101-4` (Priya Nair acknowledgment only), `CMT-101-5` (restricted `INTERNAL_ADMIN_NOTE`).

---

## 3. Rehearsed Transitions & Actual Observed Results

| # | Transition / Requirement | Navigation & Action | Expected Result | Actual Observed Result (Local Harness) | Status |
|---|---|---|---|---|---|
| 1 | Jira issue marked Done | Load `docket-issue` on `REL-101` | Jira status badge displays `Done` without mutation | Observed `"Done"` alongside Docket summary; Jira status unchanged | **OBSERVED PASS** |
| 2 | Three expected requests | Inspect Completion Check sections | 3 requests (`REQ-101-SEC`, `REQ-101-QA`, `REQ-101-APP`) rendered | All 3 deliverables rendered cleanly | **OBSERVED PASS** |
| 3 | Security evidence present | Expand `REQ-101-SEC` | Fulfilled with Alex Rivera scan link (`CMT-101-2`) | Observed fulfilled with `CMT-101-2` quote | **OBSERVED PASS** |
| 4 | QA evidence present | Expand `REQ-101-QA` | Fulfilled with Jin Kim staging link (`CMT-101-3`) | Observed fulfilled with `CMT-101-3` quote | **OBSERVED PASS** |
| 5 | Final acknowledgment without approval | Inspect `REQ-101-APP` | Waiting state quoting Priya Nair (`CMT-101-4`); `CMT-101-5` absent | Observed `waiting` with `CMT-101-4` quote; `INTERNAL_ADMIN_NOTE` confirmed absent | **OBSERVED PASS** |
| 6 | Two of three requests fulfilled | Check panel summary label | `2/3 fulfilled · 1 waiting` | Observed `"2/3 fulfilled · 1 waiting"` | **OBSERVED PASS** |
| 7 | Waiting On shows remaining request | Open `docket-project` -> **Waiting On** | `REQ-101-APP` listed under Priya Nair | Observed `REQ-101-APP` listed under Waiting On for Priya Nair | **OBSERVED PASS** |
| 8 | Explicit approval resolves remaining request | Apply Transition A (`CMT-101-6`) and reload Completion Check | `3/3 fulfilled`; removed from Waiting On | Observed `"3/3 fulfilled"` on `REL-101` | **OBSERVED PASS** |
| 9 | Withdrawal invalidates approval | Apply Transition B (`CMT-101-7`) and reload Completion Check | `2/3 fulfilled · 1 needs review` | Observed `"2/3 fulfilled · 1 needs review"` | **OBSERVED PASS** |
| 10 | Activity reflects transition | Open `docket-project` -> **Agent Activity** | Top entry shows withdrawal superseding prior approval (`v1`) | Observed `"Prior approval superseded after staging retry-storm alert (CMT-101-7)."` at top of Agent Activity | **OBSERVED PASS** |

---

## 4. Reset Procedure

- **Local Harness**: Re-run `node test/finish-local-browser-rehearsal.mjs` (in-memory SQLite `RevisionStore` and state machine reset cleanly on every run).
- **Live Jira Cloud Sandbox**: Delete or archive transient comments `CMT-101-6` and `CMT-101-7` on `REL-101`, discard any draft Project Instructions in `Agent Settings` so `v1` remains published, and remove temporary private tasks created during the take.

---

## 5. Recording Checklist & Alternative Scenes

- Verify zero horizontal overflow (`0px`) at narrow Jira panel (`420px`) and desktop (`1200px`).
- Confirm `CMT-101-5` (`INTERNAL_ADMIN_NOTE`) and `REL-108` never appear in non-admin views.
- **Alternative / Fallback Scenes**:
  - If live Jira issue panel rendering lags, open `REL-101` via Project Page -> **Issue Lookup**.
  - If live AI model evaluation remains held on the review site, demonstrate deterministic rule-only output and pre-seeded Agent Activity transitions while explicitly stating live model evaluation is pending.

---

## 6. Current Limitations & Missing Fixture Capabilities

- **Local Mock Bridge vs. Live Jira**: `test/finish-local-browser-rehearsal.mjs` drives the real compiled `ui/dist` Custom UI and real `TrackCPersistentHost` / `buildOverview` / `resolveSurface` code, while `project.call` (`completionCheck`, `waitingOn`, `activity`) serves deterministic synthetic payloads mapped from `demo-data/comments.json` rather than invoking live Jira REST v3 or a live Anthropic model.
- **Live Jira Writes & Guardian**: Actual Jira comment posting (`write:jira-work`), Jira field changes, personal task conversion writes, and automated Guardian execution remain disabled by release controls in baseline `42cab2e`.
