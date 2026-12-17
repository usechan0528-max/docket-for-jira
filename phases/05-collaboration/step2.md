# proactive-reports · P04, P08, P16, P17

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/05-collaboration/index.json, src/contracts.ts와 src/forge, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
에이전트별 사건·중요도·시점·직접·리더·채널·기록 전용 경로와 대체 경로를 설정한다.

## 인수 기준
한도 소진과 반복 이벤트에서 보고 폭주와 추가 유료 호출이 없다.
중복, 조용한 시간대, 긴급 예외, 일괄 보고, 재알림, 보류와 비활성 리더를 가짜 시계로 검증한다. 권한 없는 수신자에게 전송하지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
