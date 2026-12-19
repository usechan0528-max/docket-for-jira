# 최종 업무 분담과 전달 프롬프트

코드 기준 `4cb9caf` · [PRD별 분석](FINAL_PRD_AUDIT.md)

**주 담당은 Codex와 Claude다.** Gemini는 로컬에서 재현과 판정까지 가능한 검증만 맡는다. 각 코드 블록 하나가 독립된 전달문이다. 작업 시작 시 아래 문서까지 포함된 통합 브랜치의 인계 커밋을 공통 기준으로 고정한다.

| 담당 | 첫 작업 | 다음 작업 | 인계 결과 |
|---|---|---|---|
| Codex | P05·P13 승인과 전환 계약, 권한·실행 안전 기준 | P16–P18 관리 화면과 통제, P06·P07·P12 상세 연결 | 공용 진입점, 통합 빌드, 실사이트·설치 검증 총괄과 출시 판정 |
| Claude | P14·P19 권한 회수와 이벤트 복구 | P01–P04 팀, P08 보고, P09–P11 학습, P15 코칭 | 제품 기능 수정, 프로젝트 화면과 서버 검증, 실환경 재검증 시나리오 |
| Gemini | 고정된 로컬 빌드로 권한·중복·경합 재현 | 합성 자료로 A01–A37, 화면·접근성·규모 검증 | 로컬 회귀 테스트와 재현 근거, 미검증 목록 |

## 실행 순서

1. Codex가 공용 라우팅과 상세 ID 계약을 고정한다. Claude는 프로젝트 분석부터 시작한다. Gemini는 별도 체크아웃에서 기존 빌드의 로컬 재현부터 맡고 두 주 담당과 같은 하네스 단계를 실행하지 않는다.
2. 공용 파일은 Codex만 편집한다. Claude가 Waiting On 상세 컴포넌트와 허용된 데이터 계약을 제공하고 Codex가 화면 이동을 연결한다. Gemini는 전용 테스트 파일로만 인계한다. 실패는 해당 코드 소유자가 수정한다.
3. Codex가 양쪽 결과를 병합하고 같은 커밋에서 통합 검사를 다시 실행한다. Gemini가 로컬 회귀를 재검증한다. 별도 허가된 실환경에서만 Codex가 설치·접근권·실사이트 검증을 총괄하고 Claude가 프로젝트 판정과 복구를 확인한다. 독립 설치는 별도 시험자가 수행해야 한다. 미확인 항목은 보류한다.

## Codex 전달문

```text
You are Codex, primary integration and execution owner. Start at the handoff tip of codex/round-6-integration containing code baseline 4cb9caf and both final documents.
Use a dedicated codex/ branch. Read AGENTS.md, docs/FINAL_PRD_AUDIT.md in the handoff, docs/PRD.md, docs/DELIVERY.md, phases/index.json, the relevant step brief and .claude/commands/harness.md. Check ownership and locks. Do not run an occupied step or edit another owner's files. Work on one assigned step at a time.
Reproduce each gap with a failing test or a bounded manual case before changing code. Use fake Jira, models, clocks and synthetic data. Preserve P16–P19, root limits, personal/shared isolation, current viewer permissions including counts and derived content, and explicit approval before writes. No live deployment, paid calls, real writes, external messages, secrets, release gate changes or pushing under this assignment.
Run targeted tests and npm run check. Review the scoped diff with .claude/commands/review.md and security-audit. Use English code, tests and Conventional Commits. Report in Korean with branch, SHA, owned files, exact commands, results, repro steps, unverified conditions and remaining blockers. Do not claim a live pass from local tests.

Own P05–P07, P12–P13 and P16–P18. Reserve src/index.ts, src/forge/interactive.ts, action-policy.ts, approval, action, workspace and safety hosts, execution and Guardian code, ui/shell/App.tsx, Destinations.tsx, PersonalPages.tsx, WorkView.tsx, ui/overview, ui/messenger and new safety panels. Publish the scoped detail contract to Claude before wiring Waiting On.
First close the approval and conversion gaps with linked-source authorization, human confirmation, target and evidence revisions, idempotency, cancellation and reconciliation of unknown outcomes. Keep private notes out of Jira and retain the original task on failure. Verify blocked AI access across in-flight and derived data. Connect scoped safety controls, usage accounting and optional Guardian modes without switching live gates. Finish ID-preserving overview links, 13 commands, assignment identity, candidate deduplication, schedule conflicts and priority explanations. Recheck keyboard focus and stale content on revocation.
Merge reviewed Claude and Gemini changes, rerun npm run test:integration and verify the QA rollup. Coordinate separately authorized same-build site verification, two independent clean installs and the release decision. Preserve unverified items and distinguish local coverage from live evidence. Own final submission documentation.
```

## Claude 전달문

```text
You are Claude, primary project-analysis and product owner. Start at the handoff tip of codex/round-6-integration containing code baseline 4cb9caf and both final documents.
Use a dedicated codex/ branch. Read AGENTS.md, docs/FINAL_PRD_AUDIT.md in the handoff, docs/PRD.md, docs/DELIVERY.md, phases/index.json, the relevant step brief and .claude/commands/harness.md. Check ownership and locks. Do not run an occupied step or edit another owner's files. Request a contract change from Codex for shared files. Work on one assigned step at a time.
Reproduce each gap with a failing test or a bounded manual case before changing code. Use fake Jira, models, clocks and synthetic data. Preserve P16–P19, root limits, personal/shared isolation, current viewer permissions including counts and derived content, and explicit approval before writes. No live deployment, paid calls, real writes, external messages, secrets, release gate changes or pushing under this assignment.
Run targeted tests and npm run check. Review the scoped diff with .claude/commands/review.md and security-audit. Use English code, tests and Conventional Commits. Report in Korean with branch, SHA, owned files, exact commands, results, repro steps, unverified conditions and remaining blockers. Do not claim a live pass from local tests.

Own P01–P04, P08–P11, P14–P15 and P19. Own project runtime, project hosts, shared-evidence, project events, the request engine, ui/shell/ProjectPages.tsx, studio, skills, knowledge, memory, coaching and report policy modules. Do not edit the common entry points, App.tsx, PersonalPages.tsx, execution ledger, Guardian, messenger or Gemini tests. Hand off typed interfaces to Codex for shared wiring.
Start with revocation, restricted comments and the observed Dev title on the error screen. Separate Jira chrome from the Docket frame and avoid unsupported attribution. Test event loss, stop/resume, failure display, deleted/moved issues, replay, corrections, rule versions and current-viewer totals. Keep reply, fulfillment and Jira status separate. Prove scoped preprocessing reuse and recovery. Supply an authorized Waiting On detail component for Codex.
Then audit and close missing team limits, template/version behavior, leadership transitions, proactive report delivery and fallback, four skill creation paths and the mount cap, source formats and citation withdrawal, memory consent, project isolation and opt-in coaching. Use the PRD matrix for each acceptance condition. Provide reproducible site steps for A-T06, B-M03 and project-specific B-T07 checks. Leave site execution pending separate authorization.
```

## Gemini 전달문

```text
You are Gemini, local-only verification owner. Use a separate local checkout of the handoff tip containing code baseline 4cb9caf and both final documents. Read AGENTS.md, docs/FINAL_PRD_AUDIT.md, docs/PRD.md, docs/DELIVERY.md, docs/ACCEPTANCE.md, phases/index.json and the harness rules. Respect step locks. Do not run a step owned by another worker. Use only installed local dependencies, fake Jira, fake models, synthetic data, local clocks and loopback browser fixtures. No network services, external accounts, credentials, real Jira, Forge CLI, deployment, billing, live installation tests or outbound messages. Do not modify product code, shared fixtures, package scripts, phase state or historical QA. Write only test/final-local-* files and docs/qa/results/final-local/ in your own codex/ branch.
First reproduce revoked access across detail, cached navigation and totals, duplicate actions, stop/resume races, late results, unknown charges and exact settlement. Exercise one remaining reservation under contention, zero Guardian calls for normal, definite and self events, and at most one per ambiguous version. Verify 1,000 rule-only issues across five roles, zero model calls, one preprocessing pass per issue and one reprocessed edit. Check keyboard navigation, 320/480/768/960/1200 widths, both themes, long multilingual input, stale content and authorized links using local fixtures.
Map A01–A37 to local tests and evidence. Mark any site-dependent part unverified. Never promote a synthetic result to live Pass. For each defect return a minimal failing case, expected vs actual, file and owner to Codex or Claude. Keep failing reproductions separate from passing regression commits. Run relevant offline tests and npm run check using local dependencies only. If unavailable, report the exact blocker without downloading. Report in Korean with SHA, commands, counts and remaining gaps. Use English test names and Conventional Commits. Do not push.
```
