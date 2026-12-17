# rovo · P05, P14, P16, P17, P19

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/07-release/index.json, src/contracts.ts와 manifest.yml, src/forge의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
본선 기능 검증 후 선택하는 보너스 단계다. 미채택 시 사유를 기록하고 Rovo 연동 없이 전체 회귀를 진행한다. 채택 시 Best Agents 도전을 위해 실제 Rovo 에이전트에서 동일한 권한 검사를 거치는 읽기 전용 조회를 연결한다.

## 인수 기준
Rovo 진입점도 앱 실행 통제와 공통 분석을 거친다. 측정 불가능한 비용은 별도 표시한다.
채택한 경우 B01·T10·A38을 검증한다. 실제 모듈과 권한별 시연이 없으면 특별상 요건 충족으로 표시하지 않는다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
