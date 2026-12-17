# fulfillment · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/01-domain/index.json을 읽는다. src/contracts.ts와 src/domain의 관련 계약과 선행 산출물을 확인한다.

## 작업
공유 요청 ID와 유형·근거·상태·버전 계약을 정의한다. 지목된 사람의 명시적 승인, 자료 전달, 답변과 약속·철회를 구별한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A01, A02, A03, A05, A11, A13, A14 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
