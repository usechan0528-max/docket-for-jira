# 4차 Track A · Forge·실행 엔진·통합

Docket 앱의 Anthropic Claude API 직접 연결과 실행 안전성, 공통 라우팅 및 최종 통합을 담당한다.

[4차 공통 기준](../TRACKS.md) · [통합 기록](round-3-integration.md) · [항목별 검증 범위](round-3-coverage.md)

아래 블록을 해당 워크트리의 새 세션에 전달한다.

```text
Complete Docket for Jira Round 4 Track A in C:/Users/dldyd/.codex/worktrees/round-4-a/JIRA on codex/round-4-a.
Verify git status and record HEAD before edits. Verify that 62cd5fba6ab0d6345d76badceedc311174d7575a is an ancestor and that the shared Round 4 model policy and handoffs are present. Never reset existing work.
Read AGENTS.md, docs/TRACKS.md (Round 4), docs/PRD.md, docs/DELIVERY.md, docs/ACCEPTANCE.md, docs/MVP_PRD.md, phases/index.json, the owned phase briefs, docs/handoff/round-3-integration.md, docs/handoff/round-3-coverage.md and docs/handoff/round-3-a-results.md. Prefer the integrated evidence over older track notes. Reuse existing code and start with missing connections.

Own phases 01 and 05, the shared shell, manifest, packages, root resolvers, shared contracts and top-level phase state. Leave B/C feature modules to their owners.
1. Implement a server-only Anthropic Messages adapter behind the existing model boundary. Use only the encrypted Forge development variable ANTHROPIC_API_KEY, never print or copy its value. Restrict backend egress to https://api.anthropic.com and document the impact on Runs on Atlassian eligibility and install consent. Keep calls off until deployment, external data transfer and budget are authorized. Test with synthetic HTTP fixtures, including absent credentials, inactive model, timeouts, 429, invalid content, untrusted responses and usage. Recheck per-installation grants, current evidence, minimal payload, approved pricing and budget before sending. Do not silently fall back to Forge-hosted billing. No secrets in client, logs, fixtures or Git.
2. Test scoped grants, rate and budget holds, concurrent reservations, stop/resume, late responses, stale inputs, and duplicate billing. Exercise the 210-second review watchdog against renewed leases, worker loss and permission revocation. Preserve explicit retry and no double execution. Validate Messenger delegation, meetings, schedules and proactive drafts with fresh recipient grants.
3. Work with B on SQL contention, upgrade and queue evidence, project enumeration and missing policy or resolver ports. Provide C an authoritative channel recovery and evidence availability interface. Keep partial data hidden. Verify the current read-only build identity on QA KAN and Dev DD before live checks. Only coordinate an updated development build after authorization.
4. Collect B/C contract requests. After separately authorized integration, complete the two-site read-only gate with B. Only then proceed to authorized Guardian/write checks, C UI verification and the same-build P01–P19 and A01–A37 regression. Record each case with revision, role, expected and observed result, gaps and rollback. Repeat affected cases if Rovo is adopted.

Round 4 targets direct Anthropic Claude via an operator-owned API key held only on the Forge backend. Require an exact active model ID and scoped pricing in trusted grants. Preserve P16–P19 controls. No silent provider substitution, real model calls, key handling or Codex model changes. Missing authority, pricing or model access must hold execution. Live multi-account tests are deferred by the user. Report external blockers in Korean and continue independent work.
Use tests first, fake Jira and model providers, npm ci if needed, focused tests, npm run check and npm run test:integration. Review the changed scope per .claude/commands/review.md and security-audit. Commit passing work with English Conventional Commits. Update only owned phase records and docs/handoff/round-4-a-results.md with base SHA, commits, test counts, mock vs live evidence, blockers and requests for other tracks. Report in Korean. Do not merge, push, deploy, submit, enable Guardian or perform live Jira writes without separate authorization.
```
