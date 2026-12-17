# analysis · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/02-forge/index.json을 읽는다. src/forge 및 src/domain의 관련 계약과 선행 산출물을 확인한다.

## 작업
공유 입력만 모델에 전달한다. 후보 스키마와 근거 ID·시각·지침을 검증하고 기준 버전이 유효할 때만 저장한다. 미리보기는 확정 경로에서 분리한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A01, A03, A08, A12, A19, A32, A36 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
