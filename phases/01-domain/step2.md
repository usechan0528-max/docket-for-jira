# policy-rules · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/01-domain/index.json을 읽는다. src/domain의 관련 계약과 선행 산출물을 확인한다.

## 작업
프로젝트 지침과 추적 대상의 순수 규칙을 정의한다. 기본값, 적용 우선순위, 미리보기 차이, 금지 조건, 근거와 정정 충돌을 검증한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A12, A32, A34, A35, A37 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
