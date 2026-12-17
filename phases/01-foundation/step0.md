# forge-surfaces · P01, P02, P14

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/01-foundation/index.json, src/contracts.ts와 manifest.yml, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
Forge 앱의 Global Page, Project Page, Issue Panel과 공통 탐색을 연결한다. 앱 등록·사이트 설치와 모델 접근 가능 여부를 먼저 확인할 수 있는 진단 절차를 작성한다.

## 인수 기준
세 경로의 설치·프로젝트·계정·이슈 문맥을 분리한다. 권한과 설정이 없을 때 데이터가 보이지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
