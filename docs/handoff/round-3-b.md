# 3차 Track B · Jira 분석·승인·안전 제어

[공통 합류 순서](../TRACKS.md) · [2차 통합 기록](round-2-integration.md)

아래 블록을 해당 워크트리에서 새 세션에 전달한다.

```text
Complete Docket for Jira Round 3 Track B in C:/Users/dldyd/.codex/worktrees/round-3-b/JIRA on codex/round-3-b.
Verify the branch and record the starting SHA with git merge-base HEAD codex/round-2-integration. Do not reset existing work.
Read AGENTS.md, docs/TRACKS.md (Round 3), docs/PRD.md, docs/DELIVERY.md, docs/ACCEPTANCE.md, phases/index.json, docs/handoff/round-2-integration.md and docs/handoff/track-b-round-2.md. Reuse existing implementations and start with missing connections.

Own phases 02 and 04 and their feature modules. Send shared shell, resolver, manifest and package requests to A.
1. Exercise project discovery, issue and comment visibility, stale evidence, event replay, policy changes, Waiting On, completion checks and PM–QA–PM release reviews. Provide C with the permission-filtered task and evidence interface.
2. Lead M01–M10 and T01–T08 on the same read-only build in both authorized environments with A. Record environment, revision, identities by role, expected and observed results, including zero writes and zero Guardian calls. Keep 02/4 blocked until both pass.
3. Complete My Tasks, approval evidence checks, decision handling, Jira actions and conversion with fake providers first. Revalidate caller, source, target, draft version, explicit confirmation, budget, pause and idempotency immediately before any dispatch. Exercise partial failure and safe retry.
4. Only after the read-only gate and authorization, validate Guardian, Safety Center and approved writes in test environments. Skip Guardian for clear denials and normal automatic cases. After A regression, document the Rovo decision and run B01, T10 and A38 if adopted; request A regression again.

Apply P16–P19 to all AI and tool calls. Keep Guardian and real Jira writes off until both read-only sites pass. Use fake Jira and model providers in automated tests. Never commit credentials, private evidence or customer data.
Work independently within scope, one owner per phase. Record external blockers and continue unaffected work. Write tests first. Run npm ci if needed, targeted tests, npm run check and npm run test:integration. Review the changed scope against .claude/commands/review.md and security-audit. Commit passing work with Conventional Commits.
Report in Korean. Update docs/handoff/round-3-b-results.md with base SHA, commits, test counts, mock versus live evidence, remaining gates and requests for other tracks. Update only owned phase records. Do not merge other tracks, push, deploy to production or submit without separate instructions.
```
