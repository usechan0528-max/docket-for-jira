# action-policy · P05, P07

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/04-workspace/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
자동·승인 필요·금지, 지침 충돌별 예외 처리와 Approval Inbox를 구현한다. 실행 직전 대상·본문·권한·버전을 검사한다.

## 인수 기준
일회성 예외는 재사용할 수 없다. Strict 및 실제 권한은 우회할 수 없고 오래된 승인은 취소된다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
