# Closure Local Reproduction Guide

All commands run from `C:\Users\dldyd\.codex\worktrees\closure-gemini\JIRA` (commit `9cda95e3feebdc252c648dcbbf3cdcec2f3ed320`, branch `codex/closure-gemini`).

```powershell
# 1. Baseline lint, build, unit/integration tests, and Python harness
npm.cmd run lint
npm.cmd run build
npm.cmd test
npm.cmd run harness:test

# 2. Local Claude UI browser check
node test/claude-ui-browser.mjs

# 3. Deterministic scale benchmark (100 / 1,000 / 1,000x5 scopes / 5,000 issues)
node test/closure-local-benchmark.mjs

# 4. Submission package & narration/SRT synchronization validators
node docs/submission-prep/gemini/validation/validate-package.mjs
node docs/submission-prep/gemini/validation/validate-narration.mjs

# (Optional) Regenerate synchronized SRT captions directly from 06-demo-narration.md
node docs/submission-prep/gemini/validation/sync-captions.mjs
```
