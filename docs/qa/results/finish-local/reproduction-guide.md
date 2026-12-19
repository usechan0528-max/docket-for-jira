# Offline Reproduction Guide (`finish-local`)

> **Baseline Commit**: `42cab2ea9bc91ee1817a07fc3f934c8265715607` (`codex/round-6-integration`)
> **Branch**: `codex/finish-gemini`
> **Environment**: Strictly local/offline (Node.js, installed `node_modules`, local Chrome/Chromium via `playwright-core`, Python `pytest`). No Jira site, Forge CLI, paid model calls, or network access required.

---

## 1. Run Focused Independent Regression Suites (27 Vitest Tests)

```powershell
npx.cmd vitest run --config vitest.config.mts `
  test/finish-local-cache-integrity.test.ts `
  test/finish-local-permission-leakage.test.ts `
  test/finish-local-execution-behavior.test.ts `
  test/finish-local-workflow-consistency.test.tsx
```

## 2. Run Local Demo Rehearsal, Screenshot Capture & UI Audit

```powershell
npm.cmd run build
node test/finish-local-browser-rehearsal.mjs
```

Outputs:
- 10 synthetic UI PNGs in `docs/submission-prep/gemini/assets/local-final/`
- Raw observations JSON in `docs/qa/results/finish-local/browser-rehearsal-observations.json`

## 3. Run Submission Package & Narration Validators

```powershell
node docs/submission-prep/gemini/validation/validate-package.mjs
node docs/submission-prep/gemini/validation/validate-narration.mjs
```

## 4. Run Full Baseline Offline Verification Commands

```powershell
npm.cmd run lint
npm.cmd run check
npm.cmd run test:integration
node test/claude-ui-browser.mjs
```
