# jira-reader · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/02-forge/index.json을 읽는다. src/forge 및 공유 계약의 관련 계약과 선행 산출물을 확인한다.

## 작업
설치·프로젝트 경계와 서버 역할 검사를 구현한다. 이슈·댓글 페이지를 누락 없이 읽고 공유 입력 선별과 사용자별 열람 검사를 분리한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A07, A08, A16, A30, A36 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
