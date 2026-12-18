# 3차 통합 검증 범위

[PRD](../PRD.md), [인수 기준](../ACCEPTANCE.md), [첫 통합 시험](../MVP_PRD.md)의 74개 항목을 통합 브랜치의 테스트 소스와 대조했다. 아래 표는 어떤 동작을 검사하는지 보여 준다. 실행 결과와 실제 사이트 판정은 별도 인계 기록에서 관리한다. 하나의 테스트가 요구사항 전체를 입증하지는 않는다.

## P01–P19 제품 요구사항

| 항목 | 확인할 동작 | 관련 테스트 | 실환경에서 확인할 내용 |
|---|---|---|---|
| P01 | 개인 팀과 명시적 프로젝트 선택 | [deployments](../../test/deployments.test.mjs), [channel-sources](../../test/channel-sources.test.ts) | 권한 회수 후 예약 자료 제외 |
| P02 | 공용 팀 단일성·15명 제한·범위 분리 | [deployments](../../test/deployments.test.mjs), [round3-studio-channels](../../test/round3-studio-channels.test.ts) | 두 계정의 동시 배치와 철회 |
| P03 | 템플릿·역할·라이브러리 | [library](../../test/library.test.mjs), [playground](../../test/playground.test.mjs) | 복제·복원 후 재배치 |
| P04 | 리더와 위임 경로 | [leadership](../../test/leadership.test.mjs) | 리더 교체와 승인 분리 |
| P05 | 권한 우선순위와 승인 | [leadership](../../test/leadership.test.mjs), [action-policy](../../test/action-policy.test.mjs), [host-approvals](../../test/host-approvals.test.ts) | 권한 변경 직후 예외와 승인 재검사 |
| P06 | 대화·멘션·회의 | [messenger](../../test/messenger.test.ts), [meetings](../../test/meetings.test.ts) | 다른 참여자의 방·자료 접근 |
| P07 | 업무 위임과 실패 복구 | [delegation](../../test/delegation.test.ts), [messenger-workflow](../../test/messenger-workflow.test.ts), [scheduled-recovery](../../test/scheduled-recovery.test.ts) | 실제 예약과 중단 후 재시도 |
| P08 | 능동 보고·수신자·긴급 예외 | [reports](../../test/reports.test.ts) | 실수신 권한과 대체 경로 |
| P09 | 스킬 작성·실행 제한 | [skills](../../test/skills.test.mjs), [round3-skills-km-insights](../../test/round3-skills-km-insights.test.ts) | 공유·구독 후 권한과 비용 |
| P10 | 자료 수집·인용 회수 | [catalog-parsers](../../test/catalog-parsers.test.ts), [round3-skills-km-insights](../../test/round3-skills-km-insights.test.ts) | 외부 출처의 실제 접근권 철회 |
| P11 | 기억 동의·삭제·범위 격리 | [knowledge-memory](../../test/knowledge-memory.test.mjs), [round3-skills-km-insights](../../test/round3-skills-km-insights.test.ts) | 삭제 후 재조회와 재실행 |
| P12 | 개인 업무 통합 집계 | [workspace-my-work](../../test/workspace-my-work.test.mjs), [host-evidence-feed](../../test/host-evidence-feed.test.ts) | 프로젝트별 접근권과 중복 제거 |
| P13 | 개인 업무 AI 접근 제한 | [workspace-private-tasks](../../test/workspace-private-tasks.test.mjs) | 멤버 변경과 진행 중 접근 회수 |
| P14 | 프로젝트 분석·활동·정정 | [project-runtime](../../test/project-runtime.test.mjs), [project-surfaces](../../test/project-surfaces.test.mjs) | 아래 A01–A37 |
| P15 | 개인 인사이트·코칭 | [insights-coach-overview](../../test/insights-coach-overview.test.mjs), [round3-skills-km-insights](../../test/round3-skills-km-insights.test.ts) | 선택 동의와 데이터 범위 |
| P16 | 실행 차단·긴급 정지 | [safety-center](../../test/safety-center.test.mjs), [runs](../../test/runs.test.ts), [host-jira-actions](../../test/host-jira-actions.test.ts) | 중단 중 늦은 응답과 동시 변경 |
| P17 | 예산 예약·과금 증빙 | [budget](../../test/budget.test.ts), [billing-evidence](../../test/billing-evidence.test.ts), [review-runtime](../../test/review-runtime.test.ts) | Forge SQL 경합과 실청구 대조 |
| P18 | Guardian 호출 조건 | [guardian](../../test/guardian.test.mjs), [host-guardian](../../test/host-guardian.test.ts) | 승인된 환경에서만 동작 비교 |
| P19 | 공통 분석·캐시·권한 | [request-analysis](../../test/request-analysis.test.ts), [project-runtime-integration](../../test/project-runtime-integration.test.ts) | 실제 입력 변경과 모델 사용량 |

## A01–A37 프로젝트 회귀

각 행의 링크는 해당 번호가 붙은 테스트를 가리킨다. A08은 수집·인용 실패와 재시도 검사를 함께 참조한다. 실제 시험은 각 사례의 초기 데이터를 따로 복원해야 한다. A09·A10·A17의 실제 게시 경로는 읽기 전용 환경에서 지원하지 않는다. 이 환경에서는 초안 최신성과 복사 제한, Jira 쓰기 호출 0건을 별도로 확인한다.

| 항목 | 검사 내용 | 관련 테스트 |
|---|---|---|
| A01 | Done과 이행 분리 | [request-engine](../../test/request-engine.test.mjs#L77) |
| A02 | 중복 댓글 단일 연결 | [request-engine](../../test/request-engine.test.mjs#L86) |
| A03 | 수신·예정·추정·철회 구별 | [request-engine](../../test/request-engine.test.mjs#L96) |
| A04 | 추가 승인과 기존 요청 보존 | [request-engine](../../test/request-engine.test.mjs#L137) |
| A05 | 미지정·동명이인 분리 | [request-engine](../../test/request-engine.test.mjs#L151) |
| A06 | 제외·버전 충돌·복원 | [project-surfaces](../../test/project-surfaces.test.mjs#L59) |
| A07 | 제한 전환과 권한 회수 | [evidence](../../test/evidence.test.ts#L33), [project-surfaces](../../test/project-surfaces.test.mjs#L219) |
| A08 | 불완전 수집·위조 근거·실패 재시도 | [evidence](../../test/evidence.test.ts#L41), [project-runtime](../../test/project-runtime.test.mjs#L309) |
| A09 | 낡은 초안 차단 | [jira-actions](../../test/jira-actions.test.mjs#L241) |
| A10 | 동시 게시와 응답 유실 | [jira-actions](../../test/jira-actions.test.mjs#L122) |
| A11 | 요청 없음·약속과 기한 분리 | [request-engine](../../test/request-engine.test.mjs#L180) |
| A12 | 주입 문구 무시 | [request-engine](../../test/request-engine.test.mjs#L191) |
| A13 | 파일 요청과 링크 근거 | [request-engine](../../test/request-engine.test.mjs#L286) |
| A14 | 반려와 답변 이행 구별 | [request-engine](../../test/request-engine.test.mjs#L313) |
| A15 | 사용자 시간대와 초과 기한 | [request-engine](../../test/request-engine.test.mjs#L338) |
| A16 | 제한 근거·비요청자 차단 | [project-surfaces](../../test/project-surfaces.test.mjs#L178), [jira-actions](../../test/jira-actions.test.mjs#L463) |
| A17 | 재요청 댓글 중복 제외 | [jira-actions](../../test/jira-actions.test.mjs#L493) |
| A18 | 개인 숨김과 복원 | [project-surfaces](../../test/project-surfaces.test.mjs#L42) |
| A19 | 늦은 분석 저장 거부 | [project-runtime](../../test/project-runtime.test.mjs#L60) |
| A20 | 복사 전용과 직접 게시 거부 | [project-surfaces](../../test/project-surfaces.test.mjs#L178), [jira-actions](../../test/jira-actions.test.mjs#L526) |
| A21 | 철회와 과거 승인 이력 | [project-surfaces](../../test/project-surfaces.test.mjs#L205) |
| A22 | 중복 활동 방지 | [project-runtime](../../test/project-runtime.test.mjs#L79) |
| A23 | 신고와 검토자 정정 구별 | [project-surfaces](../../test/project-surfaces.test.mjs#L81) |
| A24 | 숨겨진 근거와 파생 행 제거 | [project-surfaces](../../test/project-surfaces.test.mjs#L219) |
| A25 | 동일 시각 26건 페이지 분리 | [project-surfaces](../../test/project-surfaces.test.mjs#L231) |
| A26 | 공유 판정과 역할별 정정 | [project-surfaces](../../test/project-surfaces.test.mjs#L59) |
| A27 | 25개 전수 탐색 | [project-runtime](../../test/project-runtime.test.mjs#L28) |
| A28 | 중복·유실 이벤트 복구 | [project-runtime](../../test/project-runtime.test.mjs#L98) |
| A29 | 수동·일시 중지·재개 | [project-runtime](../../test/project-runtime.test.mjs#L119) |
| A30 | 이동·삭제·권한 철회 | [evidence](../../test/evidence.test.ts#L69), [project-runtime](../../test/project-runtime.test.mjs#L160) |
| A31 | 일일 한도와 다음 날 재개 | [project-runtime](../../test/project-runtime.test.mjs#L198) |
| A32 | QA 링크 규칙 미리보기 | [project-surfaces](../../test/project-surfaces.test.mjs#L106) |
| A33 | 규칙 배포와 복원 | [project-surfaces](../../test/project-surfaces.test.mjs#L106) |
| A34 | 비관리자·충돌·위험 지침 거부 | [project-surfaces](../../test/project-surfaces.test.mjs#L142) |
| A35 | 검토자 결정과 정책 충돌 | [project-surfaces](../../test/project-surfaces.test.mjs#L161) |
| A36 | 제한 댓글 존재 여부 비공개 | [evidence](../../test/evidence.test.ts#L23), [project-runtime](../../test/project-runtime.test.mjs#L222) |
| A37 | 제외 라벨과 비활성화 | [project-runtime](../../test/project-runtime.test.mjs#L239) |

## M01–M10 첫 통합 기능

| 항목 | 확인할 동작 | 관련 테스트 | 실환경에서 확인할 내용 |
|---|---|---|---|
| M01 | 개인 PM·QA 프리셋 | [release-team](../../test/release-team.test.mjs) | 별도 계정의 접근 불가 |
| M02 | QA 위임·PM 보고·재시도 | [release-team](../../test/release-team.test.mjs), [review-runtime](../../test/review-runtime.test.ts) | 실제 큐 재전달과 원문 이동 |
| M03 | 프로젝트 활성화·중지 | [first-integration](../../test/first-integration.test.ts), [host-project-events](../../test/host-project-events.test.ts) | 실제 이벤트·한도 상태 |
| M04 | QA 링크 지침 | [host-project](../../test/host-project.test.ts) | 관리자의 배포와 복원 |
| M05 | 승인과 이행 구분 | [first-integration](../../test/first-integration.test.ts), [request-engine](../../test/request-engine.test.mjs) | 실제 문구 변형 |
| M06 | 대기 목록과 기한 | [project-surfaces](../../test/project-surfaces.test.mjs), [request-engine](../../test/request-engine.test.mjs) | 계정별 탭과 시간대 |
| M07 | 활동 기록과 중복 방지 | [project-surfaces](../../test/project-surfaces.test.mjs), [project-runtime](../../test/project-runtime.test.mjs) | 변경 전후 이력 표시 |
| M08 | 복사 전용 | [first-integration](../../test/first-integration.test.ts), [jira-actions](../../test/jira-actions.test.mjs) | 게시 경로 차단 |
| M09 | 제한 댓글·권한 재확인 | [first-integration](../../test/first-integration.test.ts), [project-runtime-integration](../../test/project-runtime-integration.test.ts) | 계정별 자료 격리 |
| M10 | 설치와 안내 자료 | [forge-preflight](../../test/forge-preflight.test.mjs), [round3-submission-kit](../../test/round3-submission-kit.test.ts) | 설치 링크·영문 안내만으로 재현과 복구 |

## T01–T08 두 사이트 읽기 전용 시험

두 Jira 사이트에 같은 통합 빌드를 설치하고 권한이 다른 계정으로 재현해야 한다. T01의 로컬 검사는 사전 조건에 한정된다. T09는 출품 범위에서 제외하고, Rovo 채택 시 B01·T10·A38을 추가한다.

| 항목 | 확인할 동작 | 관련 테스트 | 실환경에서 확인할 내용 |
|---|---|---|---|
| T01 | 설치·초기화 | [forge-preflight](../../test/forge-preflight.test.mjs), [forge-stage](../../test/forge-stage.test.mjs) | 다른 환경에서 신규 설치와 이슈 조회 |
| T02 | 팀과 대화 분리 | [release-team](../../test/release-team.test.mjs) | 다른 계정의 직접 조회 거부 |
| T03 | 위임·중복·실패 | [release-team](../../test/release-team.test.mjs), [review-runtime](../../test/review-runtime.test.ts) | 실제 큐·QA 실패·단일 PM 종합 |
| T04 | 승인 판정 | [request-engine](../../test/request-engine.test.mjs), [first-integration](../../test/first-integration.test.ts) | 6단계 예시와 변형 문구 |
| T05 | 지침 변경 | [host-project](../../test/host-project.test.ts) | 비관리자 거부와 수치 복원 |
| T06 | 자동화 | [host-project-events](../../test/host-project-events.test.ts), [project-runtime](../../test/project-runtime.test.mjs) | 25건 이상과 이벤트 유실 복구 |
| T07 | 접근권·주입 방어 | [first-integration](../../test/first-integration.test.ts), [evidence](../../test/evidence.test.ts) | 권한 회수 후 모든 화면과 모델 입력 |
| T08 | 화면 연결 | [first-integration](../../test/first-integration.test.ts), [project-surfaces](../../test/project-surfaces.test.mjs) | 승인·철회 동기화와 낡은 복사 차단 |
