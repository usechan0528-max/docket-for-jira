# delivery

AGENTS.md, docs/PRD.md, docs/FUNCTIONAL_SPEC.md, docs/ACCEPTANCE.md §3의 단계별 인수 기준, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, src/contracts.ts 및 현재 단계의 index.json을 읽는다.

초안 확인 후에만 게시한다. 원문 변경, 중복 클릭, 결과 불명 시 차단을 테스트한다. A09, A10, A12, A16–A17, A20를 검증한다.

먼저 실패하는 회귀 테스트를 작성한다. 네트워크와 모델을 가짜 구현으로 대체한다. npm run check를 통과하고 새 테스트와 미검증 사항을 단계 요약에 기록한다. 실제 계정이 필요한 작업은 별도 명시한다.
