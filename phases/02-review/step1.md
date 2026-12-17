# project-runtime · P02, P14, P16, P19

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/02-review/index.json, src/contracts.ts와 src/forge, src/domain의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
공유 판정과 활동을 같은 버전으로 저장한다. 최초 전수 탐색·이벤트·누락 대조·호출 한도·중지와 재개를 구현한다.

## 인수 기준
예약과 이벤트가 겹쳐도 같은 버전은 한 번 처리하고 앱의 쓰기가 재귀 실행을 만들지 않는다.
A19, A22, A27–A31에서 중복 확정, 늦은 쓰기, 삭제된 자료 노출이 없다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
