# access-boundaries · P01, P02, P05, P13

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/01-foundation/index.json, src/contracts.ts와 src/contracts.ts, src/domain의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
설치·프로젝트·소유자·팀·개별 업무별 권한 판정과 접근 회수 계약을 구현한다.

## 인수 기준
개인 업무를 리더나 프로젝트 관리자가 우회 조회하지 못한다. 개인 팀과 프로젝트 팀 사이에 직접 위임·공유가 거절된다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
