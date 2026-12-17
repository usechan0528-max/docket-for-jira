# private-tasks · P13, P18, P19

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/04-workspace/index.json, src/contracts.ts와 src/domain, ui의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
개인 업무 생성과 수정, 기본 AI 팀·팀 선택·에이전트 선택·AI 차단, 이후 접근 회수를 구현한다.

## 인수 기준
AI 차단 후 Guardian 입력과 공통 분석 캐시에도 접근할 수 없다.
기본 팀이 없으면 AI 접근이 없다. 접근 철회 후 진행 작업, 검색, 보고, 기억과 파생 정보에서 차단된다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
