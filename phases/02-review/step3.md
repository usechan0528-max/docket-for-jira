# release-team · P01, P03, P04, P06, P07, P16, P17, P19

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/02-review/index.json, src/contracts.ts와 ui, src/domain의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
Global Page에 개인 PM·QA 프리셋, 팀방과 업무 위임을 연결한다. QA 결과를 PM이 근거와 함께 종합한다.

## 인수 기준
Guardian 없이 PM과 QA가 최초 업무 예산을 공유하고 공통 근거를 재사용한다.
M01–M10의 첫 흐름을 점검한다. QA 중단 시 PM이 완료를 꾸며내지 않는다. 실제 사이트와 가짜 데이터 검증을 구분한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
