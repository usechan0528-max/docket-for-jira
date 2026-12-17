# delegation · P04, P07, P16, P17

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/05-collaboration/index.json, src/contracts.ts와 src/domain, src/forge의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
대화에서 기한·완료 조건·반복·담당·보고 대상이 있는 작업을 만들고 역할별 위임, 취합, 취소 및 재시도를 구현한다.

## 인수 기준
병렬 하위 업무·회의·재시도가 최초 업무 한도와 기한을 초기화하지 않는다.
대시보드와 채팅의 업무 ID가 같다. 순환 위임과 중복 실행은 차단하고 실패·불일치 의견을 보고한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
