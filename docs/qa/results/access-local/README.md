# Populated Approval Visibility Regression (`codex/access-gemini`)

> **Baseline Commit**: `efba44d2735e4dad4b2aaa0dc0119aa2a4209534`
> **Phase**: `07-release/full-regression` (offline approval verification only)
> **Owner**: Gemini
> **Isolation**: Isolated `npm ci --offline` dependencies, in-memory SQLite `RevisionStore` with real `schema`, public `approvalsHost` / `approvalPortsFor` / `approvalHandlers` interfaces, and synthetic sentinels. Zero product code edits, zero live Jira/Forge/network calls, zero real writes, zero Guardian or model calls.
> **Live Status**: Live Dev acceptance remains **unexecuted** in this worktree (`T09` remains **excluded**). Local evidence does **not** constitute live Jira Cloud certification.

---

## Deliverables

- [approval-visibility-matrix.json](./approval-visibility-matrix.json) — Sanitized machine-readable role/installation/sentinel matrix
- `test/access-gemini-approval-visibility.test.ts` — Populated regression suite exercising `approvalsHost` and `approvalPortsFor` (4 tests)

---

## Expected Policy vs. Observed Behavior

| Scenario | Expected Policy | Observed Local Behavior | Positive Control | Side Effects | Status |
|---|---|---|---|---|---|
| Requester (`usr-mina`) project list (`filter: "all"`) | Sees all 4 project records (public, restricted, withdrawn, revocable); excludes personal private & second installation | `total: 4`; contains `SENTINEL_PUBLIC_PENDING_101`, `SENTINEL_RESTRICTED_108`, `SENTINEL_WITHDRAWN_103`, `SENTINEL_REVOCABLE_102`; excludes `SENTINEL_PRIVATE_MINA_104` and `SENTINEL_SECOND_INST_999` | Same query returns 4 records | 0 writes, 0 Guardian, 0 model | **PASS** |
| Authorized reviewer (`usr-jin`) project list & `awaiting_me` | Sees `REL-101` & withdrawn `REL-103` on `all` (`total: 2`), only pending `REL-101` on `awaiting_me` (`total: 1`); never restricted `REL-108` | Exact match; `get` on restricted `REL-108` ID returns `ok: false` with 0 sentinel leakage | `usr-jin` sees `SENTINEL_PUBLIC_PENDING_101` | 0 writes, 0 Guardian, 0 model | **PASS** |
| Unrelated member (`usr-sam`), viewer (`usr-lee`), unknown authority (`usr-unk`) | `total: 0` on list; `get` by known ID denied (`NOT_AVAILABLE`) with 0 sentinel leakage | All 3 return `total: 0` and `ok: false` on known ID with 0 sentinel leakage | `usr-mina` (`4`) and `usr-jin` (`2`) see populated records in same DB | 0 writes, 0 Guardian, 0 model | **PASS** |
| Cross-installation isolation (`INST-B` / `usr-second`) | Sees only `INST-B` record (`SENTINEL_SECOND_INST_999`); `get` of `INST-A` ID fails closed | `total: 1` (`SENTINEL_SECOND_INST_999` only); cross-installation `get` returns `ok: false` | `usr-second` sees populated `INST-B` record | 0 writes, 0 Guardian, 0 model | **PASS** |
| Prior access → revocation (`usr-kim` on `REL-102`) | Immediately excluded from list, count, and detail-by-ID after revocation | Before: `total: 1`, `get` ok. After: `total: 0`, `get` `ok: false`, 0 sentinel leakage | Verified `beforeList` & `beforeDetail` succeed first | 0 writes, 0 Guardian, 0 model | **PASS** |
| Stale revision (`v1` → `v2`) & unknown target version (`null`) | `get` flags `targetChanged: true`, `canDecide: false`; `decide` fails `STALE_DRAFT`; `null` version fails closed `NOT_AVAILABLE` | Exact match; zero state mutation | `freshDetail` (`v1`) returns `targetChanged: false`, `canDecide: true` | 0 writes, 0 Guardian, 0 model | **PASS** |
| Personal private scope isolation (`usr-mina` vs `usr-jin`) | Only owner sees private record; cross-user `list` and `get` by ID return `0` / `ok: false` | Exact match; zero `SENTINEL_PRIVATE_MINA_104` leakage | `usr-mina` personal list returns `total: 1` | 0 writes, 0 Guardian, 0 model | **PASS** |

---

## Reproducible Local Command

```powershell
npx.cmd vitest run --config vitest.config.mts test/access-gemini-approval-visibility.test.ts
```

## Remaining Risks & Untested Live Boundaries

- Live Jira Cloud multi-account approval visibility (`M05`, `M07`, `T07`) with real `asUser()` REST responses and real Forge SQL remains **unexecuted**.
- Open browser tabs showing prior approval state before next navigation/refresh are **not** covered by this server-side host test (Codex tracks live revocation UI).
- `T09` (five-participant usability study) remains **excluded** for Codegeist 2026.
