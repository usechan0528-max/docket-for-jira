# completion-check · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/03-experience/index.json을 읽는다. ui 이슈 패널과 src/forge의 관련 계약과 선행 산출물을 확인한다.

## 작업
현재 공유 판정, 근거, 최신성, 진행 상태와 우선 분석을 표현한다. 신고와 검토자 정정의 동작을 분리한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A01, A03, A06, A07, A08, A11, A23, A35 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
