# agent-team-library · P01, P02, P03

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/03-studio/index.json, src/contracts.ts와 ui, src/domain의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
직무·팀 템플릿과 빈 양식에서 에이전트·팀을 생성하고 저장·복제·수정·버전 복원·공유·가져오기·내보내기를 지원한다.

## 인수 기준
서로 다른 PM 두 개를 저장한다. 공유·복제본에서 과거 원문, 기억, 토큰과 실행 권한이 사라진다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
