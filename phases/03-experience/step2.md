# agent-settings · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/03-experience/index.json을 읽는다. ui 프로젝트 페이지와 src/forge의 관련 계약과 선행 산출물을 확인한다.

## 작업
활성화, 자동·수동 모드, 일시 중지·재개, 한도, 범위, 검토자와 지침 편집·미리보기·배포·복원 화면을 구현한다. 권한별 제어를 점검한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A29, A31, A32, A33, A34, A35, A37 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
