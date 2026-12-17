# activity-history · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/04-activity/index.json을 읽는다. src/forge의 공유 저장소와 조회 계약의 관련 계약과 선행 산출물을 확인한다.

## 작업
저장된 활동을 가시성 검사 후 필터·페이지 순서로 반환한다. 과거 지침, 최신 판정과 근거 회수, 중복 없는 변경 기록을 검증한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A21, A22, A24, A25, A30, A33 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
