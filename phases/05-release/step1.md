# site-validation · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/05-release/index.json을 읽는다. PRODUCT_PLAN.md §5와 통합 검증 기록의 관련 계약과 선행 산출물을 확인한다.

## 작업
허가된 테스트 사이트·합성 계정에서만 설치·권한·지연·비용·중단 복구·삭제 정책을 확인한다. 자동 테스트와 분리한다. 접근이나 실행 승인이 없으면 blocked로 기록하고 실제 검증을 완료 처리하지 않는다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A07, A24, A26, A27, A28, A29, A30, A31, A33, A36, A37 중 이 단계의 책임을 확인한다. 검증 증빙과 미실행 사유를 구분한다. 실제 계정과 유료 호출을 자동 테스트에 넣지 않는다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
