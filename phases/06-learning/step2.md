# memory · P11, P13

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/06-learning/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
명시적 기억과 승인 기반 제안에 프로젝트 한정·에이전트 공통 선택 및 조회·수정·삭제를 연결한다.

## 인수 기준
미승인 제안은 장기 기억에 반영되지 않는다. 다른 프로젝트에서 원문과 개인 정보를 복원할 수 없다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
