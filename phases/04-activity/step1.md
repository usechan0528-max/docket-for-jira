# activity-view · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/04-activity/index.json을 읽는다. ui 프로젝트 페이지와 활동 조회 계약의 관련 계약과 선행 산출물을 확인한다.

## 작업
변경 목록·필터·상세·원문 이동을 제공하고 기존 신고 및 정정 경로를 연결한다. 권한 상실 시 열린 상세까지 닫는다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A21, A22, A23, A24, A25, A26 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
