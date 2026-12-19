# Local Reproduction Guide (Round 2)

All commands are strictly local-only and run from the worktree root.

## 1. Strict TypeScript Check on `final-local` Test Files

```powershell
npx.cmd tsc --ignoreConfig --noEmit --strict --noUncheckedIndexedAccess --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --types node test/final-local-permission-privacy.test.ts test/final-local-approval-execution.test.ts test/final-local-safety-budget-guardian.test.ts test/final-local-shared-analysis-scale.test.ts test/final-local-acceptance-adversarial.test.ts
```

Expected exit code: `0` (0 errors).

## 2. All Five `final-local` Vitest Suites

```powershell
npx.cmd vitest run final-local --config vitest.config.mts
```

Expected result: `5 passed (5)`, `37 passed (37)`.

## 3. Existing Acceptance Node Test Suites (279 tests)

```powershell
node --test test/request-engine.test.mjs test/project-runtime.test.mjs test/project-surfaces.test.mjs test/jira-actions.test.mjs test/jira-conversion.test.mjs test/guardian.test.mjs test/safety-center.test.mjs test/approval-inbox.test.mjs test/action-policy.test.mjs test/workspace-private-tasks.test.mjs test/workspace-my-work.test.mjs test/knowledge-memory.test.mjs test/skills.test.mjs test/deployments.test.mjs test/library.test.mjs test/leadership.test.mjs test/playground.test.mjs test/insights-coach-overview.test.mjs test/release-team.test.mjs test/surface.test.mjs
```

Expected result: `279 pass`, `0 fail`.

## 4. Lint, Build, and Existing Full Check

```powershell
npm.cmd run lint
npm.cmd run build
npm.cmd test
npm.cmd run harness:test
```

Note: `node scripts/forge-pins.mjs --check` (first step of `npm run check`) fails in this worktree only when `node_modules` is a Windows directory junction pointing to the shared checkout (`ENV-001`).

## 5. Local Browser Verification Harnesses

```powershell
node test/surface-browser.mjs
node test/messenger-browser.mjs
node test/track-c-ui-browser.mjs
node test/round2-ui-browser.mjs
node test/round3-ui-verification.mjs
node test/round4-ui-verification.mjs
```

All six exit with code `0` using loopback-only synthetic bridge fixtures.
