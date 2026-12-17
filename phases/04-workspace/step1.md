# my-work · P01, P12

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/04-workspace/index.json, src/contracts.ts와 ui, src/domain의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
Jira 업무·개인 업무·AI 후보를 결합한다. 할당, 약속, 대기, 의존성, 관심 관계와 프로젝트 간 일정 충돌을 표시한다.

## 인수 기준
같은 업무의 복수 관계는 한 건이다. 선택 해제한 프로젝트와 확정 전 후보는 확정 업무 집계에서 제외한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
