# Site-Local Independent Verification Package (`codex/site-gemini`)

> **Baseline Commit**: `4132158cc69b0465f4b154488be0b79616b31145`
> **Phase**: `07-release/ui-verification`
> **Owner**: Gemini (Independent Verification & Evidence Tooling)
> **Isolation**: Isolated `npm ci --offline` dependencies and local `dist/` + `ui/dist/` build output. Zero live site access, Forge CLI, paid model calls, external requests, or changes to shared tests/application code.

---

## Deliverables

- [skills-checkbox-timing.md](./skills-checkbox-timing.md) — Root-cause reproduction and repeated isolated browser verification of the Round 6.1 Skills checkbox timing flake (`test/round61-ui-verification.mjs` L183–187)
- [skills-checkbox-timing.json](./skills-checkbox-timing.json) — Raw measurements from `node test/site-gemini-skills-readiness.mjs`
- [evidence-template.json](./evidence-template.json) — Sanitized `M01`–`M10` / `T01`–`T08` evidence matrix template (`T09` = `UNEXECUTED_EXCLUDED`)

## New Verification Files

| File | Purpose | Result |
|---|---|---|
| `test/site-gemini-skills-readiness.mjs` | Repeated isolated synthetic browser repro & readiness-gated regression for Skills `"Equip on agents"` checkboxes | **PASS** (un-waited failed at `150ms` & `300ms`; readiness-gated `5/5` pass) |
| `test/site-gemini-evidence-validator.mjs` | Sanitized build, installation alias, role & evidence validator for `M01`–`M10`, `T01`–`T08` (`T09` excluded, `PARTIAL_EVIDENCE` kept distinct from `PASS`) | **PASS** (CLI exit 0 on template) |
| `test/site-gemini-evidence-validator.test.mjs` | Focused Node unit tests for the evidence validator | **PASS** (`7/7`) |
