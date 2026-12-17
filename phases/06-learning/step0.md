# skills · P03, P09

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/06-learning/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
직접 작성, 대화 생성, 완료 절차 저장, 반복 패턴 제안에서 변수와 권한을 시험하고 승인 후 저장한다. 다중 장착, 구독·복제·공유를 연결한다.

## 인수 기준
원본 변경이 구독본에 무단 적용되지 않는다. 복제본은 독립적이며 설치만으로 권한이 생기지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
