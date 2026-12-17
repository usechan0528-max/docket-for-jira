# waiting-on

AGENTS.md, PRODUCT_PLAN.md §4–5, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, src/contracts.ts 및 현재 단계의 index.json을 읽는다.

src/domain에서 조회자 기준 방향, 응답자별 대기·검토 분리와 기한 정렬을 구현한다. A04, A05, A11을 검증한다.

먼저 실패하는 회귀 테스트를 작성한다. 네트워크와 모델을 가짜 구현으로 대체한다. npm run check를 통과하고 새 테스트와 미검증 사항을 단계 요약에 기록한다. 실제 계정이 필요한 작업은 별도 명시한다.
