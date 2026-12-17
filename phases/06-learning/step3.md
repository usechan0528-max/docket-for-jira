# work-insights · P12, P15

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/06-learning/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
본인이 활성화한 개인 피드백과 업무 패턴 보고에 기간·표본·근거·추론을 구분해 표시한다.

## 인수 기준
비활성·접근 차단 자료와 타인 대시보드에서 결과가 없다. 개선안 수락이 규칙이나 권한을 자동 변경하지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
