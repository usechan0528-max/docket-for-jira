# delivery · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/03-experience/index.json을 읽는다. ui와 src/forge의 관련 계약과 선행 산출물을 확인한다.

## 작업
최신 대기 건만 초안·복사를 허용한다. 게시 전 권한과 버전을 재검사하며 중복 방지를 보장하지 못하면 복사 전용으로 제한한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A09, A10, A12, A16, A17, A20 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
