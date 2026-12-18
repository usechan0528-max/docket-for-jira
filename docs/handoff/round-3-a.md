# 3차 Track A · Forge·실행 엔진·통합

[공통 합류 순서](../TRACKS.md) · [2차 통합 기록](round-2-integration.md)

아래 블록을 해당 워크트리에서 새 세션에 전달한다.

```text
Complete Docket for Jira Round 3 Track A in C:/Users/dldyd/.codex/worktrees/round-3-a/JIRA on codex/round-3-a.
Verify the branch and record the starting SHA with git merge-base HEAD codex/round-2-integration. Do not reset existing work.
Read AGENTS.md, docs/TRACKS.md (Round 3), docs/PRD.md, docs/DELIVERY.md, docs/ACCEPTANCE.md, phases/index.json, docs/handoff/round-2-integration.md and docs/handoff/track-a.md. Reuse existing implementations and start with missing connections.

Own phases 01 and 05, shared contracts, manifest, dependencies, root resolvers, shared shell and top-level phase state. Leave B/C feature modules to their owners.
1. Verify CLI identity, app registration, authorized test environments and the four entry points. Never overwrite a registered ID or deploy to production. Check installation and upgrade, SQL migration, concurrent writes, queue retries, scheduling and permission revocation. Give B a reproducible read-only build and C the deployment/channel interface.
2. Connect the approved model adapter, pricing and billing evidence to the unified ledger. Test root budgets, reservation races, stop/resume, delayed responses, duplicate settlement and denied authority. Do not incur charges without authorization.
3. Bind Messenger commands, scheduling, delegation, meetings and proactive reports to verified grants, recipients and approved runtime ports. Exercise partial deployment/channel failures and recovery. Preserve private/shared isolation.
4. Collect B/C contract requests. After authorized integration and C UI verification, run P01–P19 and A01–A37 on the same build and record per-case outcomes. Repeat affected checks if B adopts Rovo.

Apply P16–P19 to all AI and tool calls. Keep Guardian and real Jira writes off until both read-only sites pass. Use fake Jira and model providers in automated tests. Never commit credentials, private evidence or customer data.
Work independently within scope, one owner per phase. Record external blockers and continue unaffected work. Write tests first. Run npm ci if needed, targeted tests, npm run check and npm run test:integration. Review the changed scope against .claude/commands/review.md and security-audit. Commit passing work with Conventional Commits.
Report in Korean. Update docs/handoff/round-3-a-results.md with base SHA, commits, test counts, mock versus live evidence, remaining gates and requests for other tracks. Update only owned phase records. Do not merge other tracks, push, deploy to production or submit without separate instructions.
```
