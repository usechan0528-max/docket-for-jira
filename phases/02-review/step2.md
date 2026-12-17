# project-surfaces · P02, P14

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/02-review/index.json, src/contracts.ts와 ui, src/forge의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
Waiting On, Completion Check, Activity와 관리자 설정을 연결한다. 지침 미리보기·배포·복원, 신고와 검토자 정정을 적용한다.

## 인수 기준
T05–T08 및 A21–A26에서 역할별 수치와 근거가 일치한다. 지침 미리보기는 운영 결과를 바꾸지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
