# jira-evidence · P02, P14

## 준비
AGENTS.md, docs/PRD.md, docs/DELIVERY.md, phases/01-foundation/index.json, src/contracts.ts와 src/forge, src/contracts.ts의 관련 코드 및 테스트를 확인한다. M·T·B 번호는 docs/MVP_PRD.md, A 번호는 docs/ACCEPTANCE.md에서 찾는다. 선행 산출물이 없는 새 모듈은 계약부터 작성한다.

## 작업
Jira 설명·댓글을 페이지 단위로 수집하고 작성자·시각·공개 범위·근거 위치·변경 버전을 보존한다.

## 인수 기준
제한 댓글 제외, 원문 ID 검증, 페이지 실패, 이슈 이동과 접근권 회수를 A07·A08·A30·A36으로 검증한다.

먼저 실패하는 테스트 또는 재현 절차를 작성한다. 자동 테스트에는 가짜 Jira·모델·시계를 사용하고 npm run check를 실행한다. 실제 설치·외부 호출은 별도 검증으로 구분한다. 검증 결과와 미확인 항목을 단계 요약에 기록한다.
