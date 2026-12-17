# project-automation · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/02-forge/index.json을 읽는다. src/forge와 manifest.yml의 관련 계약과 선행 산출물을 확인한다.

## 작업
전체 페이지 초기 탐색, 변경 이벤트 병합, 누락 대조와 삭제·이동 처리를 연결한다. 모드·중지·재개·한도·재시도와 작업 선점을 가짜 시계로 검증한다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A27, A28, A29, A30, A31, A36, A37 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
