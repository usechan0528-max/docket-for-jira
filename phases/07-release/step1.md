# full-regression · P01, P02, P03, P04, P05, P06, P07, P08, P09, P10, P11, P12, P13, P14, P15

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/07-release/index.json, src/contracts.ts와 test, docs/DELIVERY.md의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
전체 요구사항별 회귀 결과와 첫 통합 시험을 분리 기록한다. 실제 테스트 사이트의 설치·계정·성능·비용·삭제·권한 증빙을 대조한다.

## 인수 기준
검증한 빌드와 항목별 결과를 남긴다. 누락·무단 노출·실행·중복 쓰기·잘못된 승인이 남으면 전체 통과로 표시하지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
