# app-shell · v0.2

## 준비
AGENTS.md, docs/PRD.md, docs/TEAM_AGENT.md, docs/FUNCTIONAL_SPEC.md, docs/ARCHITECTURE.md, docs/ADR.md, docs/UI_GUIDE.md, phases/02-forge/index.json을 읽는다. src/contracts.ts와 manifest.yml 생성 위치의 관련 계약과 선행 산출물을 확인한다.

## 작업
이슈 패널과 프로젝트 페이지, 이벤트·예약 작업 진입점 및 최소 권한을 설계하고 앱 구성을 검증한다. 실제 앱 ID는 등록 후 연결하고 설정 부재 시 쓰기를 닫는다.

## 검증
[인수 기준](../../docs/ACCEPTANCE.md) A07, A12 중 이 단계의 책임을 확인한다. 먼저 실패하는 테스트를 작성한다. 실제 Jira와 모델은 가짜 구현으로 대체한다. npm run check를 실행하고 결과·미검증 범위를 단계 요약에 남긴다. 공유 접근권이나 사용자 확인 절차를 우회하지 않는다.
