# analysis

AGENTS.md, docs/PRD.md, docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md §3의 단계별 인수 기준, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, src/contracts.ts 및 현재 단계의 index.json을 읽는다.

모델 출력 스키마와 근거 검증, 사용자별 저장 및 수동 정정 유지를 구현한다. A06, A08, A12, A18–A19를 검증한다.

먼저 실패하는 회귀 테스트를 작성한다. 네트워크와 모델을 가짜 구현으로 대체한다. npm run check를 통과하고 새 테스트와 미검증 사항을 단계 요약에 기록한다. 실제 계정이 필요한 작업은 별도 명시한다.
