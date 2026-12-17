# submission · P02, P14

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/07-release/index.json, src/contracts.ts와 docs/CODEGEIST.md, README.md의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
실제 설치본 기준으로 프로젝트 문서 영문화, 예제와 설정, AI 도구 사용, 기존 자산 및 새 기여, App ID, 영상과 제출 폼을 대조한다.

## 인수 기준
심사자 환경에서 재현한 기능만 소개한다. 미검증·비활성 기능을 제외하고 외부 제출은 별도 승인을 받는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
