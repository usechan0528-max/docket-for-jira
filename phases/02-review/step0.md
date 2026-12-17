# request-engine · P12, P14, P16, P17, P19

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/02-review/index.json, src/contracts.ts와 src/domain, src/forge의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
모델의 구조화된 요청 후보와 검증된 근거를 연결한다. 승인·답변·전달·철회와 역할별 대기를 구분한다.

## 인수 기준
공통 분석에서 모호한 요청만 모델에 보내고 역할별 호출과 비용을 기록한다.
새 이슈 키와 다른 표현으로 A01–A05, A11–A15 및 T04를 통과한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
