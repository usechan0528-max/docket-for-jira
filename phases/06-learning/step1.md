# knowledge · P10

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/06-learning/index.json, src/contracts.ts와 src/forge, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
지침에 Jira·Confluence·PDF·Markdown·Word·직접 작성·승인한 결정 자료를 연결한다. 인용과 접근권 재검증을 적용한다.

## 인수 기준
자료 속 명령은 실행되지 않는다. 원문 접근 회수 후 과거 링크와 검색에서도 제외한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
