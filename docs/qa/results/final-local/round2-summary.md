# Round 1 vs Round 2 Verification Summary

Date: 2026-12-19 KST

| Metric | Round 1 | Round 2 | Change / Note |
|---|---:|---:|---|
| `final-local` test files | 4 | 5 | Added `test/final-local-acceptance-adversarial.test.ts` |
| `final-local` Vitest tests | 30 pass / 0 fail | 37 pass / 0 fail | +7 exact A25/A26/A31/A36 & adversarial tests |
| Strict `tsc --ignoreConfig --noEmit` on `final-local` tests | 18 errors (1 + 17) | **0 errors** | All real exported types used; 0 `@ts-ignore`, 0 `any`, 0 unsafe casts |
| Existing `node:test` acceptance suites freshly re-run | Baseline only | **279 pass / 0 fail** | Fresh execution backing A01–A37 |
| Historical `legacy.json`-only matrix entries | 21 | **0** | Every `LOCAL_PASS` backed by freshly executed tests |
| A25 / A26 / A31 / A36 exact scenario coverage | Mismatched | **Exact tests added & passing** | Same-TS 25+1 paging, 3-viewer shared ID/exclusion, dailyLimit=2 UTC reset, restricted-only zero-leak |
| A01–A37 `LOCAL_PASS` / `PARTIAL` | 37 / 0 | **36 / 1** | A03 honestly marked `PARTIAL` pending `NOTE-001` (`conditional` state confirmation) |
| Required baseline `645c4dd14406e3a7952682af82942a80c79d8996` | Not noted clearly | **Explicitly reported (`BASELINE-001`)** | Sandbox cannot read external `.git` metadata |
| Confirmed product defects | 0 | 0 | 1 clarification note (`NOTE-001`), 1 env note (`ENV-001`), 1 baseline blocker (`BASELINE-001`) |

## Key Fixes Made in Round 2

1. Removed unsupported `revision` and `quote` properties from `RequestBase` in `test/final-local-approval-execution.test.ts` and added valid `origin: EvidenceRef`.
2. Fixed all 17 TypeScript errors in `test/final-local-permission-privacy.test.ts`:
   - `appAuthored`: replaced boolean with `{ dispatchId: string }` or omitted it.
   - Removed invalid `"unknown"` `SourceVisibility` value.
   - Changed `sourceVersion` from string `"1"` to number `1`.
   - Added required `role` property to `TeamMember`.
   - Completed `PersonalTask` fixture with zero casts.
   - Updated `LibraryScope` to `SharedLibraryScope` (`scopeType: "shared"`).
   - Completed `AssessedRequest` fixture for `waitingOn`.
3. Removed `as unknown as` casts in `test/final-local-safety-budget-guardian.test.ts` by constructing valid `EffectiveGuardianPolicy` and `IncidentEvent` records.
4. Added `test/final-local-acceptance-adversarial.test.ts` with exact A25, A26, A31, A36 and adversarial version-mismatch, tight-concurrency, stop-before-dispatch, exclusion-label, and disabled-project tests.
