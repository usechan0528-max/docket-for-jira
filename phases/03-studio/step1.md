# deployments · P01, P02, P03, P12

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/03-studio/index.json, src/contracts.ts와 src/forge, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
개인 팀과 공용 팀의 소유권, 여러 팀의 다중 프로젝트 배치, 버전 적용 및 해제를 구현한다.

## 인수 기준
두 팀을 두 프로젝트에 교차 배치한다. 새 프로젝트 자동 추가가 없고 한쪽 권한 회수 후 해당 정보만 사라진다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
