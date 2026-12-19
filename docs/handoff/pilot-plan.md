# 개발 사이트 검증 라운드 업무 분담

검증된 제품 기준은 `9b378dc31a40b7bf04c13068633a84749c82f27e`다. 세 작업 브랜치는 이 인계 문서만 추가한 동일 커밋에서 시작한다. [직전 통합 결과](finish-integration.md)와 [출시 기준](../DELIVERY.md)을 함께 사용한다.

## 병렬 준비

| 담당 | 브랜치 | 순서와 전용 범위 | 인계 결과 |
| --- | --- | --- | --- |
| Codex | `codex/pilot-codex` | 02-review/first-integration 준비 → 04-workspace/jira-actions → 02-review/guardian. 진입점·승인·Jira 변경·실행 원장·Guardian·사전 검사 전담 | 개발 빌드 점검, 가짜 쓰기 및 Observe 시험, 차단·복구 조건. `docs/handoff/pilot-codex.md` |
| Claude | `codex/pilot-claude` | 02-review/project-runtime → 05-collaboration/proactive-reports → 06-learning/knowledge. 프로젝트 읽기·근거, 보고 런타임과 Studio 출처 전담 | 제한 댓글 회귀, 보고 수신 권한, 원격 출처의 접근 실패 처리. `docs/handoff/pilot-claude.md` |
| Gemini | `codex/pilot-gemini` | 07-release/ui-verification → full-regression의 독립 검증 자료 준비. 새 테스트와 별도 QA 폴더만 사용 | M01–M10·T01–T08 증빙표, 독립 회귀, 두 번째 환경 재현 절차. `docs/qa/results/pilot-local/` |

각 담당자는 별도 체크아웃과 의존성·빌드 출력을 사용한다. 같은 단계는 동시에 실행하지 않는다. 공용 설정, 매니페스트, 단계 상태, 기존 증빙과 제출 자료는 유지한다. 개발 사이트 접근·배포·외부 전송·유료 호출·실제 Jira 변경은 이번 병렬 준비에 포함하지 않는다.

## 합류와 실사이트 순서

1. 각자 기준과 최종 SHA, 변경 파일, 검증 명령과 결과, 미실시 항목을 제출한다. Codex만 공통 진입점과 승인 이벤트 생산자를 변경한다. Claude는 수신자와 근거 재검사 계약을 먼저 제공한다. 소유자 또는 접근권이 불명확한 이벤트는 보류한다.
2. 세 작업 종료 후 Codex가 별도 통합 브랜치에서 병합한다. `npm run test:integration`, `node scripts/activation-preflight.mjs`와 독립 테스트를 재실행하고 검증할 빌드 SHA를 고정한다. Gemini는 같은 빌드의 증빙을 검수한다.
3. 별도 승인을 받은 뒤 Codex 한 명만 지정 개발 사이트·합성 프로젝트에서 읽기 전용 빌드를 조작한다. 관리자·일반 사용자·권한 회수 계정의 M01–M10과 T01–T08을 구분한다. Jira 쓰기와 Guardian 호출은 0건이어야 한다. 실제 증빙이 없으면 미실시다.
4. 읽기 전용 검증을 통과한 후 Jira 댓글 1건 시험과 Guardian Observe 비교를 서로 독립적으로 승인받아 실행한다. 한 번에 한 기능만 변경한다. 권한·중복 방지·정산·긴급 정지 실패 시 중단하고 읽기 전용 빌드로 복귀한다. 불명확한 외부 결과는 자동 재시도하지 않는다.

## 작업자 시작 지시문

### Codex

Work on codex/pilot-codex. Read AGENTS.md, the docket-phase skill, the assigned briefs and both integration handoffs. Verify locks, baseline and isolated dependencies. Start with failing tests for offline release boundaries. Prepare a single-project, user-confirmed comment rehearsal using fake Jira, including revoked grants, stale revisions, double submission and lost responses. Separately rehearse Guardian Off versus Observe using fake reviewers, root budgets, isolation, delayed responses and stopped workers. Own shared entry points and approval producers. Do not enable gates. Use test/pilot-codex-* and report remaining site-only checks.

### Claude

Work on codex/pilot-claude. Read AGENTS.md, this plan, finish-claude.md and finish-integration.md. Verify locks and use isolated dependencies. Start with failing tests for title-only issue revisions after restricted comment changes. Recheck recipients and evidence on delayed reports, including workflow-only references. Provide a typed report interface for Codex without changing approval producers, entry points, execution or Guardian. Keep background references unavailable unless owner-specific authorization is established. Use test/pilot-claude-* and report unresolved contracts.

### Gemini

Work on codex/pilot-gemini. Read AGENTS.md, this plan and finish-integration.md. Verify locks and use isolated dependencies. Own only new test/pilot-gemini-* files and docs/qa/results/pilot-local/. Independently verify the Waiting On landmark across five widths, permission withdrawal, duplicate prevention, emergency stop and Guardian call counts with synthetic fixtures. Prepare a sanitized evidence matrix by build, site alias, role and case. Separate simulated results from unexecuted site cases. Leave T09 unexecuted. Do not change product code or prior evidence.

### Shared execution rules

Follow AGENTS.md and the assigned step brief. Run one unoccupied step at a time. Use fake adapters only. No deployment, live site access, paid calls, external messages, secrets, pushes or worker merges. Run focused checks and npm run check. Commit only owned files using English Conventional Commits. Report in Korean.
