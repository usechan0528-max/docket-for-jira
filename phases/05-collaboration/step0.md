# messenger · P02, P06

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/05-collaboration/index.json, src/contracts.ts와 ui, src/forge의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
1:1·단체방·멘션·전체 호출·안건 회의를 구현한다. 개인과 공용 팀 간 정보 전달은 사용자 직접 검토로 한정한다.

## 인수 기준
채널 변경과 재접속 후 다른 방의 초안·대화·자료가 노출되지 않는다. 지명한 에이전트가 응답한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
