# 4차 Track B · Jira 분석·승인·안전 제어

두 사이트의 읽기 전용 인수 시험과 분석·승인·쓰기 전 검증을 담당한다.

[4차 공통 기준](../TRACKS.md) · [통합 기록](round-3-integration.md) · [항목별 검증 범위](round-3-coverage.md)

아래 블록을 해당 워크트리의 새 세션에 전달한다.

```text
Complete Docket for Jira Round 4 Track B in C:/Users/dldyd/.codex/worktrees/round-4-b/JIRA on codex/round-4-b.
Verify git status and record HEAD before edits. Verify that 62cd5fba6ab0d6345d76badceedc311174d7575a is an ancestor and that the shared Round 4 model policy and handoffs are present. Never reset existing work.
Read AGENTS.md, docs/TRACKS.md (Round 4), docs/PRD.md, docs/DELIVERY.md, docs/ACCEPTANCE.md, docs/MVP_PRD.md, phases/index.json, the owned phase briefs, docs/handoff/round-3-integration.md, docs/handoff/round-3-coverage.md and docs/handoff/round-3-b-results.md. Prefer the integrated evidence over older track notes. Reuse existing code and start with missing connections.

Own phases 02 and 04 and the Jira review, approvals, personal work and safety feature modules. Request changes to shared resolvers, packages, shell and manifest from A.
1. Use the Round 3 coverage table to close M01–M10 and T01–T08 gaps. Test new inputs, the six-step review example, 25+ issue discovery and missed events, label exclusions, pause/resume, restricted comments, access loss, withdrawal and rule rollback. Keep Jira state, replies and fulfilment separate. Use synthetic fixtures. Do not create accounts, invite users or change permissions. Defer live second-user cases and cover them with fakes.
2. Verify the PM–QA–PM evidence chain, expired leases, partial failures, copy-only follow-ups and single retry after worker interruption with A. Test C's preset and evidence consumers against current permissions, incomplete listings and stale approvals. Recheck aggregate counts and source identifiers after revocation. Never inject personal evidence into shared analysis.
3. Complete private task conversion, approval decision and evidence checks, Safety Center and action policy wiring within owned modules using fake providers. Test expiry, permission changes, explicit confirmation, stale drafts, matching preview and dispatch limits, duplicate and uncertain writes, and stop fencing. Keep live writes and Guardian disabled. Never call Guardian on clear denials or routine allowed work.
4. Maintain a two-site case matrix with build, role, inputs, expected and observed outcomes, and zero writes/Guardian evidence. Coordinate with A to use one authorized build. Keep 02/4 blocked until all required cases pass. Only after the read-only gate and separate approval test Guardian and writes. Record the Rovo decision after A regression and run B01, T10 and A38 if adopted.

Round 4 targets direct Anthropic Claude via an operator-owned API key held only on the Forge backend. Require an exact active model ID and scoped pricing in trusted grants. Preserve P16–P19 controls. No silent provider substitution, real model calls, key handling or Codex model changes. Missing authority, pricing or model access must hold execution. Live multi-account tests are deferred by the user. Report external blockers in Korean and continue independent work.
Use tests first, fake Jira and model providers, npm ci if needed, focused tests, npm run check and npm run test:integration. Review the changed scope per .claude/commands/review.md and security-audit. Commit passing work with English Conventional Commits. Update only owned phase records and docs/handoff/round-4-b-results.md with base SHA, commits, test counts, mock vs live evidence, blockers and requests for other tracks. Report in Korean. Do not merge, push, deploy, submit, enable Guardian or perform live Jira writes without separate authorization.
```
