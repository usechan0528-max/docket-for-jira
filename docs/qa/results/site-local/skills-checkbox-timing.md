# Round 6.1 Skills Checkbox Timing Verification

> **Baseline Commit**: `4132158cc69b0465f4b154488be0b79616b31145`
> **Target Flake**: `docs/handoff/pilot-integration.md` L14 — *"Round 6.1의 Skills 목록에 두 에이전트가 표시되는지 확인하는 검사가 한 번 실패했다."*
> **Source Locations**: `test/round61-ui-verification.mjs` L183–187 · `ui/skills/SkillJourneys.tsx` L158
> **Raw Evidence**: [skills-checkbox-timing.json](./skills-checkbox-timing.json)
> **Constraint**: Neither `test/round61-ui-verification.mjs` nor application source was modified.

---

## 1. Confirmed Root Cause

1. In `ui/skills/SkillJourneys.tsx` L158, `<Section label="Equip a skill on agents" title="Equip on agents" data={agents} ...>` renders the `<section>` element and its heading **immediately** while `skills.agents` is still loading.
2. In `test/round61-ui-verification.mjs` L184–187:
   ```js
   const equip = page.locator("section", { has: page.getByRole("heading", { name: "Equip on agents" }) });
   await equip.waitFor();
   const boxes = equip.getByRole("checkbox");
   assert.ok(await boxes.count() >= 2, "Both saved agents are offered");
   ```
3. Playwright's `locator.count()` does **not** auto-wait. When `skills.agents` finishes slower than the initial section mount (for example under parallel browser load), `equip.waitFor()` resolves early and `boxes.count()` returns `0`, causing a transient assertion failure.

---

## 2. Repeated Isolated Synthetic Browser Runs (`node test/site-gemini-skills-readiness.mjs`)

| Group | `skills.agents` Delay | Wait Strategy | Elapsed (ms) | Checkboxes at Assertion | Equipped Count | Page Errors | Result |
|---|---:|---|---:|---:|---:|---:|---|
| Repro | `0ms` | Un-waited (`count()`) | `303` | `2` | `0` *(not checked)* | `0` | `PASS` (beat race) |
| Repro | `150ms` | Un-waited (`count()`) | `386` | **`0`** | `0` | `0` | **`FAIL` (reproduced)** |
| Repro | `300ms` | Un-waited (`count()`) | `406` | **`0`** | `0` | `0` | **`FAIL` (reproduced)** |
| Regression | `0ms` | `boxes.nth(1).waitFor({ state: "visible" })` | `755` | `2` | `2` | `0` | `PASS` |
| Regression | `0ms` | `boxes.nth(1).waitFor({ state: "visible" })` | `739` | `2` | `2` | `0` | `PASS` |
| Regression | `150ms` | `boxes.nth(1).waitFor({ state: "visible" })` | `745` | `2` | `2` | `0` | `PASS` |
| Regression | `300ms` | `boxes.nth(1).waitFor({ state: "visible" })` | `1162` | `2` | `2` | `0` | `PASS` |
| Regression | `300ms` | `boxes.nth(1).waitFor({ state: "visible" })` | `935` | `2` | `2` | `0` | `PASS` |

---

## 3. Recommended Shared-Test Fix (For Integration Owner)

In `test/round61-ui-verification.mjs` before line 187, wait explicitly for the second checkbox (`await boxes.nth(1).waitFor({ state: "visible" });`) before calling `assert.ok(await boxes.count() >= 2, ...)`. No application UI change is required for the test timing issue itself.
