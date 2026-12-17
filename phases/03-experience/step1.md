# project-page · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/03-experience/index.json을 읽는다. ui 프로젝트 페이지와 src/domain의 관련 계약과 선행 산출물을 확인한다.

## 작업
내 대기·내 응답·팀 대기·검토함, 처리 범위와 실패·보류를 표시한다. 자동 갱신, 권한 변경, 개인 숨김·복원을 검증한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A04, A05, A07, A15, A18, A19, A26, A27, A29, A36 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
