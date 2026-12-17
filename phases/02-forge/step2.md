# shared-store · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/02-forge/index.json을 읽는다. src/forge 및 src/domain의 관련 계약과 선행 산출물을 확인한다.

## 작업
공유 요청과 정정·신고·버전 저장을 구현한다. 개인 설정은 분리한다. 결과 변경과 활동을 함께 확정하고 중복·역순·부분 실패를 검증한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A06, A18, A19, A21, A22, A23, A26 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
